-- Apply edits against the locked entry. A missing file or skill selection preserves it.
create or replace function public.tn_save_entry(p_id uuid,p_kind text,p_data jsonb,p_skills uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    ids uuid[];
    fid uuid;
    saved uuid;
    previous public.tn_entries;
    failed_constraint text;
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Сначала заполните свой профиль студента.';
    end if;
    if jsonb_typeof(p_data) is distinct from 'object' then
        raise exception 'Передайте поля записи.' using errcode='22023';
    end if;
    -- Serialize upserts with duplicate request IDs as well as ordinary updates.
    perform 1 from public.tn_students where id=uid for update;
    if not found then raise exception 'Сначала заполните свой профиль студента.'; end if;
    if p_id is null then raise exception 'Не указан идентификатор записи.'; end if;
    select * into previous from public.tn_entries where id=p_id and student_id=uid and kind=p_kind for update;
    if previous.id is null and p_data @> '{"edit_existing":true}' then
        raise exception 'Запись недоступна. Возможно, она была удалена.' using errcode='P0002';
    end if;
    p_data := coalesce(to_jsonb(previous),'{}'::jsonb) || p_data;
    fid := nullif(p_data->>'file_id','')::uuid;
    perform public.tn_check_student_file(fid,'portfolio');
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
    if p_skills is not null then
        ids := public.tn_resolve_skills(p_skills);
        delete from public.tn_entry_skills where entry_id=p_id and not skill_id=any(ids);
        insert into public.tn_entry_skills(entry_id,skill_id) select p_id,unnest(ids) on conflict do nothing;
    end if;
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
