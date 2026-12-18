-- The existing avatar_id continues to identify the image visible in the catalog
-- and shared portfolio. The original is readable only through the owner's grant
-- in tn_file_access, which allows sharing only for avatar, portfolio and logo.
alter table public.tn_files drop constraint tn_files_kind_check,
    add constraint tn_files_kind_check check (kind in ('portfolio','avatar','avatar_original','logo'));

alter table public.tn_students
    add column avatar_original_id uuid unique references public.tn_files(id),
    add column avatar_crop jsonb,
    add constraint tn_avatar_crop check (
        (avatar_original_id is null and avatar_crop is null)
        or (avatar_original_id is not null and avatar_id is not null and avatar_original_id <> avatar_id
            and avatar_crop is not null and jsonb_typeof(avatar_crop)='object'
            and avatar_crop ?& array['x','y','zoom','rotation']
            and avatar_crop - array['x','y','zoom','rotation'] = '{}'::jsonb
            and jsonb_typeof(avatar_crop->'x')='number' and (avatar_crop->'x') between '0'::jsonb and '1'::jsonb
            and jsonb_typeof(avatar_crop->'y')='number' and (avatar_crop->'y') between '0'::jsonb and '1'::jsonb
            and jsonb_typeof(avatar_crop->'zoom')='number' and (avatar_crop->'zoom') between '1'::jsonb and '4'::jsonb
            and avatar_crop->'rotation' in ('0'::jsonb,'90'::jsonb,'180'::jsonb,'270'::jsonb))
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
begin
    if public.tn_role() is distinct from 'student' then raise exception 'Редактировать профиль может только студент.'; end if;
    -- Updating the owner's handle serializes concurrent profile saves, even the first.
    perform public.tn_set_handle(p_data->>'handle');
    select * into previous from public.tn_students where id=uid for update;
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
        coalesce(p_data->>'bio',''),coalesce(p_data->>'search_status','none'),coalesce((p_data->>'open_projects')::boolean,false),
        coalesce(p_data->>'avatar_frame','none'),avatar,original,crop,
        coalesce(p_data->>'linkedin',''),coalesce(p_data->>'telegram',''),coalesce(p_data->>'github',''))
    on conflict (id) do update set full_name=excluded.full_name,course=excluded.course,faculty=excluded.faculty,
        specialty=excluded.specialty,bio=excluded.bio,search_status=excluded.search_status,open_projects=excluded.open_projects,
        avatar_frame=excluded.avatar_frame,avatar_id=excluded.avatar_id,avatar_original_id=excluded.avatar_original_id,
        avatar_crop=excluded.avatar_crop,linkedin=excluded.linkedin,telegram=excluded.telegram,github=excluded.github;
    delete from public.tn_student_skills where student_id=uid and not skill_id=any(ids);
    insert into public.tn_student_skills(student_id,skill_id) select uid,unnest(ids) on conflict do nothing;
end $$;

drop trigger tn_cleanup_student_photo on public.tn_students;
create function public.tn_cleanup_student_photo() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if tg_op='DELETE' then
        perform public.tn_retire_file(old.avatar_id);
        perform public.tn_retire_file(old.avatar_original_id);
    else
        if old.avatar_id is distinct from new.avatar_id and old.avatar_id is distinct from new.avatar_original_id then
            perform public.tn_retire_file(old.avatar_id);
        end if;
        if old.avatar_original_id is distinct from new.avatar_original_id then
            perform public.tn_retire_file(old.avatar_original_id);
        end if;
    end if;
    return null;
end $$;
revoke all on function public.tn_cleanup_student_photo() from public, anon, authenticated;
create trigger tn_cleanup_student_photo after update of avatar_id,avatar_original_id or delete on public.tn_students
    for each row execute function public.tn_cleanup_student_photo();

create or replace function public.tn_media_garbage() returns setof public.tn_files
language plpgsql security definer set search_path='' as $$
begin
  update public.tn_files f set retired_at=now()
  where f.id in (select candidate.id from public.tn_files candidate
    where candidate.retired_at is null and candidate.created_at < now()-interval '1 day'
      and not exists(select from public.tn_students s where s.avatar_id=candidate.id or s.avatar_original_id=candidate.id)
      and not exists(select from public.tn_entries e where e.file_id=candidate.id)
      and not exists(select from public.tn_employers c where c.logo_id=candidate.id)
    order by candidate.created_at limit 8 for update skip locked)
    and f.retired_at is null;
  return query select f.* from public.tn_files f where f.retired_at is not null order by retired_at limit 8;
end
$$;

create or replace function public.tn_student_profile(p_student uuid default null,p_token text default '',p_section text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    person public.tn_students; uid uuid := auth.uid(); owner boolean; payload jsonb;
    section text; cap int; entry_kind text; total int; items jsonb;
begin
    if coalesce(p_section,'') not in ('','projects','certificates','skills') then return null; end if;
    if nullif(p_token,'') is not null then
        select s.* into person from public.tn_students s join public.tn_shares g on g.student_id=s.id where g.token=p_token;
    else
        if public.tn_role() is null or (p_student is not null and p_student<>uid and not public.tn_can_browse_students(uid)) then return null; end if;
        select s.* into person from public.tn_students s where s.id=coalesce(p_student,uid);
    end if;
    if person.id is null or not exists(
        select 1 from public.tn_verified_accounts a where a.id=person.id and a.role='student'
    ) then return null; end if;
    owner := coalesce(person.id=uid and coalesce(p_token,'')='',false);
    -- Only fields explicitly meant for portfolio visitors are eligible for this projection.
    payload := jsonb_build_object('full_name',person.full_name,'course',person.course,'faculty',person.faculty,
        'specialty',person.specialty,'bio',person.bio,'search_status',person.search_status,'open_projects',person.open_projects,
        'avatar_frame',person.avatar_frame,'avatar_id',person.avatar_id,'linkedin',person.linkedin,'telegram',person.telegram,
        'github',person.github,'handle',(select handle from public.tn_handles where account_id=person.id),'owner',owner);
    if owner then
        payload := payload || jsonb_build_object('avatar_original_id',person.avatar_original_id,'avatar_crop',person.avatar_crop,
            'share_token',(select token from public.tn_shares where student_id=uid),
            'manual_skills',coalesce((select jsonb_agg(skill_id order by added_at,skill_id) from public.tn_student_skills where student_id=uid),'[]'::jsonb));
    end if;
    if not owner and nullif(p_token,'') is null and public.tn_role()='university' then
        payload := payload || jsonb_build_object('university_email',(select email from auth.users where id=person.id));
    end if;
    foreach section in array array['projects','certificates','skills'] loop
        if coalesce(p_section,'')<>'' and section<>p_section then continue; end if;
        cap := case when section=p_section then null else 1 end;
        if section='skills' then
            select count(*) into total from public.tn_student_all_skills(person.id);
            select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'name',q.name) order by q.last_added desc,q.name,q.id),'[]'::jsonb)
                into items from (select * from public.tn_student_all_skills(person.id) order by last_added desc,name,id limit cap) q;
        else
            entry_kind := case when section='projects' then 'project' else 'certificate' end;
            select count(*) into total from public.tn_entries where student_id=person.id and kind=entry_kind;
            select coalesce(jsonb_agg(public.tn_entry_data(q.entry) order by q.effective_date desc, q.added_at desc,q.id desc),'[]'::jsonb) into items
            from (select e as entry,case when entry_kind='certificate' then coalesce(e.issued_on,(e.added_at at time zone 'UTC')::date) end effective_date,e.added_at,e.id
                from public.tn_entries e where e.student_id=person.id and e.kind=entry_kind
                order by effective_date desc,e.added_at desc,e.id desc limit cap) q;
        end if;
        payload := payload || jsonb_build_object(section,jsonb_build_object('count',total,'items',items));
    end loop;
    return payload;
end $$;
