-- Retain the catalog status on existing profiles, including an opt-out from frames.
update public.tn_students
set avatar_frame = case search_status when 'none' then 'working' else search_status end
where avatar_frame <> 'none'
    and avatar_frame <> case search_status when 'none' then 'working' else search_status end;

alter table public.tn_students add constraint tn_frame_matches_search_status check (
    avatar_frame = 'none' or avatar_frame = case search_status when 'none' then 'working' else search_status end
);

create or replace function public.tn_save_student(p_data jsonb, p_skills uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    ids uuid[];
    avatar uuid := nullif(p_data->>'avatar_id','')::uuid;
    original uuid := nullif(p_data->>'avatar_original_id','')::uuid;
    crop jsonb := nullif(p_data->'avatar_crop', 'null'::jsonb);
    previous public.tn_students;
    status text;
    frame text;
begin
    if public.tn_role() is distinct from 'student' then raise exception 'Редактировать профиль может только студент.'; end if;
    -- Updating the owner's handle serializes concurrent profile saves, even the first.
    perform public.tn_set_handle(p_data->>'handle');
    select * into previous from public.tn_students where id=uid for update;
    status := coalesce(p_data->>'search_status', previous.search_status, 'none');
    frame := coalesce(p_data->>'avatar_frame', previous.avatar_frame, 'none');
    if status not in ('job','internship','none') or frame not in ('job','internship','working','none') then
        raise exception 'Выберите допустимые статус поиска и ободок.' using errcode='22023';
    end if;
    if frame <> 'none' then
        -- Without a submitted status, an explicit frame carries its status.
        -- For conflicting legacy submissions the catalog status wins, even on retry.
        if not (p_data ? 'search_status') then
            status := case frame when 'working' then 'none' else frame end;
        else
            frame := case status when 'none' then 'working' else status end;
        end if;
    end if;
    perform public.tn_check_student_file(avatar,'avatar');
    if not (p_data ? 'avatar_original_id') and avatar=previous.avatar_id then
        -- Clients opened before the upgrade can still save unrelated fields.
        original := previous.avatar_original_id;
        crop := previous.avatar_crop;
    end if;
    if original is not null and original=previous.avatar_id and previous.avatar_original_id is null and avatar<>original then
        -- First edit of a legacy uncropped avatar. Reuse the stored bytes without
        -- downloading and uploading them again. The new crop becomes the shareable image.
        perform public.tn_check_student_file(original,'avatar');
        update public.tn_files set kind='avatar_original' where id=original;
    else
        perform public.tn_check_student_file(original,'avatar_original');
    end if;
    ids := public.tn_resolve_skills(coalesce(p_skills,'{}'::uuid[]));
    insert into public.tn_students (id,full_name,course,faculty,specialty,bio,search_status,open_projects,
        avatar_frame,avatar_id,avatar_original_id,avatar_crop,linkedin,telegram,github)
    values(uid,btrim(p_data->>'full_name'),(p_data->>'course')::smallint,p_data->>'faculty',nullif(p_data->>'specialty',''),
        coalesce(p_data->>'bio',''),status,coalesce((p_data->>'open_projects')::boolean,false),
        frame,avatar,original,crop,
        coalesce(p_data->>'linkedin',''),coalesce(p_data->>'telegram',''),coalesce(p_data->>'github',''))
    on conflict (id) do update set full_name=excluded.full_name,course=excluded.course,faculty=excluded.faculty,
        specialty=excluded.specialty,bio=excluded.bio,search_status=excluded.search_status,open_projects=excluded.open_projects,
        avatar_frame=excluded.avatar_frame,avatar_id=excluded.avatar_id,avatar_original_id=excluded.avatar_original_id,
        avatar_crop=excluded.avatar_crop,linkedin=excluded.linkedin,telegram=excluded.telegram,github=excluded.github;
    delete from public.tn_student_skills where student_id=uid and not skill_id=any(ids);
    insert into public.tn_student_skills(student_id,skill_id) select uid,unnest(ids) on conflict do nothing;
end $$;
