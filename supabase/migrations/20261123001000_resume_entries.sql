-- Reuse the normal portfolio writer, while keeping confirmed imports create-only.
-- The request key belongs to one profile and is separate from editable entry IDs.
alter table public.tn_entries add column resume_request_id uuid;
create unique index tn_resume_entry_request on public.tn_entries(student_id, resume_request_id)
    where resume_request_id is not null;

create function public.tn_import_resume_entry(p_entry jsonb, p_request_id uuid) returns jsonb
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
        or p_entry - array['kind','title','description','status','issuer','issued_on','external_url','skills'] <> '{}' then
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

    foreach field in array array['title','description','status','issuer','issued_on','external_url'] loop
        if jsonb_typeof(p_entry->field) not in ('string','null') then
            raise exception 'Проверьте значение поля.' using errcode = '22023', detail = field;
        end if;
    end loop;
    data := jsonb_strip_nulls(p_entry - array['kind','skills']);
    if kind = 'project' then data := data - array['issuer','issued_on'];
    else data := data - array['description','status']; end if;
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
        if nullif(data->>'issued_on', '') is not null then
            if data->>'issued_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
                raise exception 'Укажите дату в формате ГГГГ-ММ-ДД.' using errcode = '22023', detail = 'issued_on';
            end if;
            begin
                perform (data->>'issued_on')::date;
            exception when datetime_field_overflow or invalid_datetime_format then
                raise exception 'Проверьте дату выдачи сертификата.' using errcode = '22023', detail = 'issued_on';
            end;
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
revoke all on function public.tn_import_resume_entry(jsonb,uuid) from public, anon, authenticated;
grant execute on function public.tn_import_resume_entry(jsonb,uuid) to authenticated;
