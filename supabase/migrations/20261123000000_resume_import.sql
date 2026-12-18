-- The PDF stays in the student's browser. These RPCs only serve dictionary
-- labels, the owner's matching state, and the selection explicitly confirmed.
create function public.tn_resume_skill_dictionary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Войдите в аккаунт студента.' using errcode = '42501';
    end if;
    return (
        select coalesce(jsonb_agg(array_remove(array_remove(array[s.name, s.name_ru] || s.aliases, null), '')), '[]')
        from public.tn_skills s
    );
end $$;

create function public.tn_resume_import_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    own_id uuid := auth.uid();
    result jsonb;
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Войдите в аккаунт студента.' using errcode = '42501';
    end if;
    select jsonb_build_object(
        'contacts', jsonb_build_object('linkedin', p.linkedin, 'telegram', p.telegram, 'github', p.github),
        'skills', (select coalesce(jsonb_agg(distinct label), '[]')
            from public.tn_student_all_skills(own_id) linked
            join public.tn_skills s on s.id = linked.id
            cross join lateral unnest(array[s.name, s.name_ru]) label
            where nullif(label, '') is not null)
    ) into result from public.tn_students p where p.id = own_id;
    if result is null then
        raise exception 'Сначала заполните основные данные профиля.' using errcode = '22023';
    end if;
    return result;
end $$;

create function public.tn_import_resume(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    own_id uuid := auth.uid();
    skills jsonb := coalesce(p_data->'skills','[]');
    contacts jsonb := coalesce(p_data->'contacts','{}');
    selection record;
    label text;
    resolved record;
    current_contacts jsonb;
    known_ids uuid[];
    added_skills text[] := '{}';
    skipped_skills text[] := '{}';
    added_contacts text[] := '{}';
    skipped_contacts text[] := '{}';
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Войдите в аккаунт студента.' using errcode = '42501';
    end if;
    if jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text) > 131072
        or jsonb_typeof(skills) <> 'array' or jsonb_typeof(contacts) <> 'object' then
        raise exception 'Проверьте формат выбранных данных.' using errcode = '22023';
    end if;
    if p_data - array['skills','contacts'] <> '{}' or contacts - array['linkedin','telegram','github'] <> '{}' then
        raise exception 'Передайте только поддерживаемые навыки и контакты.' using errcode = '22023';
    end if;
    if jsonb_array_length(skills) > 100 then
        raise exception 'Выберите не более 100 навыков.' using errcode = '22023';
    end if;
    if skills = '[]' and contacts = '{}' then
        raise exception 'Выберите хотя бы один навык или контакт.' using errcode = '22023';
    end if;
    if exists(select from jsonb_array_elements(skills) item where jsonb_typeof(item) <> 'string') then
        raise exception 'Передайте названия выбранных навыков.' using errcode = '22023';
    end if;

    select jsonb_build_object('linkedin', p.linkedin, 'telegram', p.telegram, 'github', p.github)
    into current_contacts from public.tn_students p where p.id = own_id for update;
    if not found then
        raise exception 'Сначала заполните основные данные профиля.' using errcode = '22023';
    end if;
    for selection in select key, value from jsonb_each_text(contacts) loop
        if jsonb_typeof(contacts->selection.key) <> 'string' or length(selection.value) > 500
            or (case selection.key
                when 'github' then selection.value !~* '^https://github[.]com/[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?/?$'
                when 'telegram' then selection.value !~* '^https://t[.]me/[a-z][a-z0-9_]{0,31}/?$'
                when 'linkedin' then selection.value !~* '^https://(www[.])?linkedin[.]com/in/[[:alnum:]_.%~-]+/?$'
            end) then
            raise exception 'Проверьте ссылку на профиль %.', selection.key using errcode = '22023';
        end if;
        if current_contacts->>selection.key = '' then
            added_contacts := array_append(added_contacts, selection.key);
            current_contacts := current_contacts || jsonb_build_object(selection.key,
                case when selection.key = 'github' then rtrim(selection.value, '/') else selection.value end);
        else
            skipped_contacts := array_append(skipped_contacts, selection.key);
        end if;
    end loop;
    if cardinality(added_contacts) > 0 then
        update public.tn_students set linkedin = current_contacts->>'linkedin',
            telegram = current_contacts->>'telegram', github = current_contacts->>'github' where id = own_id;
    end if;

    if jsonb_array_length(skills) > 0 then
        -- tn_add_skill and staff merges share this lock. Resolve aliases and check
        -- provenance against one consistent dictionary, even during a merge.
        perform pg_advisory_xact_lock(28535,1);
        select coalesce(array_agg(s.id),'{}') into known_ids from public.tn_student_all_skills(own_id) s;
        for label in select jsonb_array_elements_text(skills) loop
            select * into strict resolved from public.tn_add_skill(label);
            if resolved.id = any(known_ids) then
                skipped_skills := array_append(skipped_skills, resolved.name);
            else
                insert into public.tn_student_skills(student_id, skill_id) values(own_id, resolved.id);
                known_ids := array_append(known_ids, resolved.id);
                added_skills := array_append(added_skills, resolved.name);
            end if;
        end loop;
        if cardinality(added_skills) > 0 and (select count(*) from public.tn_student_skills where student_id = own_id) > 100 then
            raise exception 'В профиле можно указать до 100 навыков вручную. Выберите меньше навыков.' using errcode = '22023';
        end if;
    end if;
    return jsonb_build_object('added_skills',added_skills,'added_contacts',added_contacts,
        'skipped_skills',skipped_skills,'skipped_contacts',skipped_contacts);
end $$;

revoke all on function public.tn_resume_skill_dictionary(), public.tn_resume_import_state(), public.tn_import_resume(jsonb)
    from public, anon, authenticated;
grant execute on function public.tn_resume_skill_dictionary(), public.tn_resume_import_state(), public.tn_import_resume(jsonb)
    to authenticated;
notify pgrst, 'reload schema';
