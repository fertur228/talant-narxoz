-- Existing students and newly created profiles start with the same reading order.
alter table public.tn_students
    add column section_order text[] not null default
        array['about','projects','certificates','skills','contacts','github','sharing'],
    add constraint tn_students_section_order check (
        array_ndims(section_order) = 1 and array_lower(section_order,1) = 1
        and cardinality(section_order) = 7
        and section_order @> array['about','projects','certificates','skills','contacts','github','sharing']
    );

-- Update only the caller's layout. Saving other profile fields never overwrites it.
create function public.tn_save_section_order(p_order text[]) returns text[]
language plpgsql security definer set search_path = '' as $$
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Менять порядок разделов может только владелец профиля.';
    end if;
    update public.tn_students set section_order=p_order where id=auth.uid();
    if not found then raise exception 'Сначала заполните профиль студента.'; end if;
    return p_order;
exception
    when check_violation or not_null_violation then
        raise exception 'Укажите все семь разделов по одному разу.';
end $$;
revoke all on function public.tn_save_section_order(text[]) from public, anon, authenticated;
grant execute on function public.tn_save_section_order(text[]) to authenticated;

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
        'github',person.github,'section_order',person.section_order,
        'handle',(select handle from public.tn_handles where account_id=person.id),'owner',owner);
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

notify pgrst, 'reload schema';
