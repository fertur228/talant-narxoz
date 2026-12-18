-- Keep original certificate issue days; month-only dates use the first day.
alter table public.tn_entries
    add column started_on date,
    add column ended_on date,
    add column expires_on date,
    add constraint tn_entry_date_kind check (
        (kind = 'project' and expires_on is null) or
        (kind = 'certificate' and started_on is null and ended_on is null)
    ),
    add constraint tn_entry_project_period check (
        date_trunc('month', ended_on::timestamp) >= date_trunc('month', started_on::timestamp)
    ),
    add constraint tn_entry_certificate_period check (
        date_trunc('month', expires_on::timestamp) >= date_trunc('month', issued_on::timestamp)
    );

-- A missing key is an older client. An explicitly empty value clears the field.
-- Selecting the same month keeps a precise date entered by a previous client.
create function public.tn_entry_date(p_data jsonb, p_field text, p_stored date) returns date
language plpgsql stable set search_path = '' as $$
declare
    value text := nullif(btrim(p_data->>p_field), '');
begin
    if not p_data ? p_field then return p_stored; end if;
    if value is null then return null; end if;
    if value ~ '^[0-9]{4}-[0-9]{2}$' then
        if to_char(p_stored::timestamp, 'YYYY-MM') = value then return p_stored; end if;
        value := value || '-01';
    end if;
    if value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'Проверьте месяц и год.' using errcode = '22023', detail = p_field;
    end if;
    return value::date;
exception when datetime_field_overflow or invalid_datetime_format then
    raise exception 'Проверьте месяц и год.' using errcode = '22023', detail = p_field;
end $$;
revoke all on function public.tn_entry_date(jsonb,text,date) from public, anon, authenticated;

create or replace function public.tn_save_entry(p_id uuid,p_kind text,p_data jsonb,p_skills uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    ids uuid[];
    fid uuid := nullif(p_data->>'file_id','')::uuid;
    saved uuid;
    previous public.tn_entries;
    failed_constraint text;
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Сначала заполните свой профиль студента.';
    end if;
    -- Serialize upserts with duplicate request IDs as well as ordinary updates.
    perform 1 from public.tn_students where id=uid for update;
    if not found then raise exception 'Сначала заполните свой профиль студента.'; end if;
    if p_id is null then raise exception 'Не указан идентификатор записи.'; end if;
    select * into previous from public.tn_entries where id=p_id and student_id=uid and kind=p_kind;
    perform public.tn_check_student_file(fid,'portfolio');
    ids := public.tn_resolve_skills(coalesce(p_skills,'{}'::uuid[]));
    insert into public.tn_entries(id,student_id,kind,title,description,status,issuer,started_on,ended_on,issued_on,expires_on,file_id,external_url)
    values(p_id,uid,p_kind,btrim(p_data->>'title'),coalesce(p_data->>'description',''),coalesce(p_data->>'status',''),
        btrim(coalesce(p_data->>'issuer','')),public.tn_entry_date(p_data,'started_on',previous.started_on),
        public.tn_entry_date(p_data,'ended_on',previous.ended_on),public.tn_entry_date(p_data,'issued_on',previous.issued_on),
        public.tn_entry_date(p_data,'expires_on',previous.expires_on),fid,btrim(coalesce(p_data->>'external_url','')))
    on conflict(id) do update set title=excluded.title,description=excluded.description,status=excluded.status,
        issuer=excluded.issuer,started_on=excluded.started_on,ended_on=excluded.ended_on,issued_on=excluded.issued_on,
        expires_on=excluded.expires_on,file_id=excluded.file_id,external_url=excluded.external_url
    where tn_entries.student_id=uid and tn_entries.kind=p_kind returning id into saved;
    if saved is null then raise exception 'Запись недоступна.'; end if;
    delete from public.tn_entry_skills where entry_id=p_id and not skill_id=any(ids);
    insert into public.tn_entry_skills(entry_id,skill_id) select p_id,unnest(ids) on conflict do nothing;
    return saved;
exception when check_violation then
    get stacked diagnostics failed_constraint = CONSTRAINT_NAME;
    case failed_constraint
        when 'tn_entry_project_period' then
            raise exception 'Дата окончания не может быть раньше даты начала.' using errcode = '22023', detail = 'ended_on';
        when 'tn_entry_certificate_period' then
            raise exception 'Срок действия не может истечь раньше даты выдачи.' using errcode = '22023', detail = 'expires_on';
        else raise;
    end case;
end $$;

create or replace function public.tn_entry_data(e public.tn_entries) returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id',e.id,'kind',e.kind,'title',e.title,'description',e.description,'status',e.status,
        'started_on',e.started_on,'ended_on',e.ended_on,'issuer',e.issuer,'issued_on',e.issued_on,'expires_on',e.expires_on,'external_url',e.external_url,'file_id',e.file_id,
        'file_name',(select display_name from public.tn_files where id=e.file_id),
        'mime_type',(select mime_type from public.tn_files where id=e.file_id),
        'skills',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',coalesce(nullif(s.name_ru,''),s.name))
            order by l.added_at desc,s.name,s.id) from public.tn_entry_skills l join public.tn_skills s on s.id=l.skill_id where l.entry_id=e.id),'[]'::jsonb))
$$;

create or replace function public.tn_import_resume_entry(p_entry jsonb, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    own_id uuid := auth.uid();
    kind text := p_entry->>'kind';
    skills jsonb := coalesce(p_entry->'skills', '[]');
    data jsonb;
    prior record;
    field text;
    label text;
    skill_id uuid;
    ids uuid[] := '{}';
    entry_id uuid;
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Войдите в аккаунт студента.' using errcode = '42501';
    end if;
    if p_request_id is null or jsonb_typeof(p_entry) is distinct from 'object'
        or octet_length(p_entry::text) > 131072 or coalesce(kind, '') not in ('project', 'certificate')
        or p_entry - array['kind','title','description','status','issuer','issued_on','expires_on','started_on','ended_on','external_url','skills'] <> '{}' then
        raise exception 'Передайте только поля одного проекта или сертификата.' using errcode = '22023';
    end if;
    perform 1 from public.tn_students where id = own_id for update;
    if not found then
        raise exception 'Сначала заполните основные данные профиля.' using errcode = '22023';
    end if;
    select e.id, e.kind into prior from public.tn_entries e
        where e.student_id = own_id and e.resume_request_id = p_request_id;
    if found then
        if prior.kind <> kind then
            raise exception 'Этот запрос уже использован для другой записи.' using errcode = '22023';
        end if;
        return jsonb_build_object('id', prior.id, 'kind', kind, 'created', false);
    end if;

    foreach field in array array['title','description','status','issuer','issued_on','expires_on','started_on','ended_on','external_url'] loop
        if jsonb_typeof(p_entry->field) not in ('string','null') then
            raise exception 'Проверьте значение поля.' using errcode = '22023', detail = field;
        end if;
    end loop;
    data := jsonb_strip_nulls(p_entry - array['kind','skills']);
    if kind = 'project' then data := data - array['issuer','issued_on','expires_on'];
    else data := data - array['description','status','started_on','ended_on']; end if;
    if length(btrim(coalesce(data->>'title', ''))) not between 1 and 200 then
        raise exception 'Укажите название длиной до 200 символов.' using errcode = '22023', detail = 'title';
    end if;
    if kind = 'project' then
        if coalesce(data->>'status', '') not in ('active', 'done') then
            raise exception 'Укажите статус проекта.' using errcode = '22023', detail = 'status';
        end if;
        if length(data->>'description') > 3000 then
            raise exception 'Сократите описание до 3000 символов.' using errcode = '22023', detail = 'description';
        end if;
    else
        if length(btrim(coalesce(data->>'issuer', ''))) not between 1 and 200 then
            raise exception 'Укажите организацию, выдавшую сертификат, до 200 символов.' using errcode = '22023', detail = 'issuer';
        end if;
    end if;
    if nullif(data->>'external_url','') is not null and (length(data->>'external_url') > 1000
        or data->>'external_url' !~* '^https?://[^/[:space:]@?#]+([/?#][^[:space:]]*)?$'
        or strpos(data->>'external_url', chr(92)) > 0) then
        raise exception 'Введите ссылку с http или https длиной до 1000 символов.' using errcode = '22023', detail = 'external_url';
    end if;

    if jsonb_typeof(skills) <> 'array' then
        raise exception 'Передайте названия выбранных навыков.' using errcode = '22023', detail = 'skills';
    end if;
    if jsonb_array_length(skills) > 100 or exists(select from jsonb_array_elements(skills) v where jsonb_typeof(v) <> 'string') then
        raise exception 'Выберите до 100 навыков по названию.' using errcode = '22023', detail = 'skills';
    end if;
    for label in select jsonb_array_elements_text(skills) loop
        begin
            select s.id into strict skill_id from public.tn_add_skill(label) s;
        exception when invalid_parameter_value then
            raise exception '%', sqlerrm using errcode = '22023', detail = 'skills';
        end;
        ids := array_append(ids, skill_id);
    end loop;
    entry_id := public.tn_save_entry(gen_random_uuid(), kind, data, ids);
    update public.tn_entries set resume_request_id = p_request_id where id = entry_id;
    return jsonb_build_object('id', entry_id, 'kind', kind, 'created', true);
end $$;

notify pgrst, 'reload schema';
