-- Save changes against the latest locked profile, including older forms that omit newer fields.
create or replace function public.tn_save_student(p_data jsonb, p_skills uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    ids uuid[];
    submitted jsonb := p_data;
    avatar uuid;
    original uuid;
    crop jsonb;
    previous public.tn_students;
    failed_check text;
    status text;
    frame text;
begin
    if public.tn_role() is distinct from 'student' then raise exception 'Редактировать профиль может только студент.'; end if;
    if jsonb_typeof(submitted) is distinct from 'object' then
        raise exception 'Передайте поля профиля.' using errcode='22023';
    end if;
    if (p_data?'phone' and jsonb_typeof(p_data->'phone') is distinct from 'string') then
        raise exception 'Введите номер телефона текстом.' using errcode='22023',detail='phone';
    end if;
    if (p_data?'contact_email' and jsonb_typeof(p_data->'contact_email') is distinct from 'string') then
        raise exception 'Введите адрес почты текстом.' using errcode='22023',detail='contact_email';
    end if;
    -- The handle exists before onboarding. Lock it first even for a partial save,
    -- so concurrent first saves cannot race past a missing profile row.
    perform 1 from public.tn_handles where account_id=uid for update;
    select * into previous from public.tn_students where id=uid for update;
    if submitted ? 'handle' or previous.id is null then
        perform public.tn_set_handle(submitted->>'handle');
    end if;

    -- Only columns explicitly used below can be written through this RPC.
    p_data := coalesce(to_jsonb(previous),'{}'::jsonb) || submitted;
    avatar := nullif(p_data->>'avatar_id','')::uuid;
    if avatar is distinct from previous.avatar_id then
        -- A new (or removed) image cannot inherit the previous image's source/crop.
        original := nullif(submitted->>'avatar_original_id','')::uuid;
        crop := nullif(submitted->'avatar_crop','null'::jsonb);
    else
        original := nullif(p_data->>'avatar_original_id','')::uuid;
        crop := nullif(p_data->'avatar_crop','null'::jsonb);
    end if;
    status := coalesce(p_data->>'search_status', previous.search_status, 'none');
    frame := coalesce(p_data->>'avatar_frame', previous.avatar_frame, 'none');
    if status not in ('job','internship','none') or frame not in ('job','internship','working','none') then
        raise exception 'Выберите допустимые статус поиска и ободок.' using errcode='22023';
    end if;
    if frame <> 'none' then
        -- Without a submitted status, an explicit frame carries its status.
        -- For conflicting legacy submissions the catalog status wins, even on retry.
        if not (submitted ? 'search_status') then
            status := case frame when 'working' then 'none' else frame end;
        else
            frame := case status when 'none' then 'working' else status end;
        end if;
    end if;
    perform public.tn_check_student_file(avatar,'avatar');
    if original is not null and original=previous.avatar_id and previous.avatar_original_id is null and avatar<>original then
        -- First edit of a legacy uncropped avatar. Reuse the stored bytes without
        -- downloading and uploading them again. The new crop becomes the shareable image.
        perform public.tn_check_student_file(original,'avatar');
        update public.tn_files set kind='avatar_original' where id=original;
    else
        perform public.tn_check_student_file(original,'avatar_original');
    end if;
    insert into public.tn_students (id,full_name,course,faculty,specialty,bio,search_status,open_projects,
        avatar_frame,avatar_id,avatar_original_id,avatar_crop,linkedin,telegram,github,phone,contact_email)
    values(uid,btrim(p_data->>'full_name'),(p_data->>'course')::smallint,p_data->>'faculty',nullif(p_data->>'specialty',''),
        coalesce(p_data->>'bio',''),status,coalesce((p_data->>'open_projects')::boolean,false),
        frame,avatar,original,crop,
        coalesce(p_data->>'linkedin',''),coalesce(p_data->>'telegram',''),coalesce(p_data->>'github',''),
        coalesce(btrim(p_data->>'phone'),previous.phone,''),coalesce(btrim(p_data->>'contact_email'),previous.contact_email,''))
    on conflict (id) do update set full_name=excluded.full_name,course=excluded.course,faculty=excluded.faculty,
        specialty=excluded.specialty,bio=excluded.bio,search_status=excluded.search_status,open_projects=excluded.open_projects,
        avatar_frame=excluded.avatar_frame,avatar_id=excluded.avatar_id,avatar_original_id=excluded.avatar_original_id,
        avatar_crop=excluded.avatar_crop,linkedin=excluded.linkedin,telegram=excluded.telegram,github=excluded.github,
        phone=excluded.phone,contact_email=excluded.contact_email;
    if p_skills is not null then
        ids := public.tn_resolve_skills(p_skills);
        delete from public.tn_student_skills where student_id=uid and not skill_id=any(ids);
        insert into public.tn_student_skills(student_id,skill_id) select uid,unnest(ids) on conflict do nothing;
    end if;
exception when check_violation then
    get stacked diagnostics failed_check=constraint_name;
    perform public.tn_report_contact_constraint(failed_check);
    raise;
end $$;
