-- Membership is stored in Talant, but the confirmed address and account status
-- belong to the shared identity service. Read the current values on each request,
-- including those made with a session issued before the address changed.
create view public.tn_verified_accounts as
select a.id, a.role
from public.tn_accounts a
join auth.users u on u.id = a.id
where u.email_confirmed_at is not null
  and u.deleted_at is null
  and (u.banned_until is null or u.banned_until <= now())
  and (a.role <> 'student' or lower(u.email) ~ '^[^@[:space:]]+@narxoz[.]kz$');

revoke all on public.tn_verified_accounts from public, anon, authenticated, service_role;

create or replace function public.tn_role() returns text
language sql stable security definer set search_path = '' as $$
    select a.role from public.tn_verified_accounts a where a.id = (select auth.uid())
$$;

create or replace function public.tn_approved_company(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.tn_employers e join public.tn_verified_accounts a on a.id=e.representative_id
        where a.id=p_user and (auth.uid() is null or auth.uid()=p_user)
          and a.role='company' and e.approval='approved'
    )
$$;

create or replace function public.tn_can_browse_students(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.tn_verified_accounts a where a.id=p_user
          and (a.role='university' or (a.role='company' and public.tn_approved_company(a.id)))
    )
$$;

create or replace function public.tn_company_file_allowed(p_file uuid,p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.tn_employers e where e.logo_id=p_file and (
            exists (select 1 from public.tn_verified_accounts a where a.id=p_user
                and (a.role='university' or (a.role='company' and e.representative_id=a.id)))
            or exists (select 1 from public.tn_vacancy_records v where v.employer_id=e.id and v.live)
        )
    )
$$;

create or replace function public.tn_student_file_allowed(p_file uuid,p_token text,p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    with owners as (
        select id from public.tn_students where avatar_id=p_file
        union all select student_id from public.tn_entries where file_id=p_file
    )
    select exists (
        select 1 from owners o join public.tn_verified_accounts a on a.id=o.id and a.role='student'
        where case when nullif(p_token,'') is not null then
            exists (select 1 from public.tn_shares g where g.student_id=o.id and g.token=p_token)
        else o.id=p_user or public.tn_can_browse_students(p_user) end
    )
$$;

create or replace function public.tn_file_access(p_file uuid,p_user uuid,p_token text)
returns setof public.tn_files language sql stable security definer set search_path = '' as $$
    select f.* from public.tn_files f where f.id=p_file and f.retired_at is null and (
        (nullif(p_token,'') is null and f.owner_id=p_user
         and exists (select 1 from public.tn_verified_accounts a where a.id=p_user))
        or (f.kind in ('avatar','portfolio') and public.tn_student_file_allowed(f.id,p_token,p_user))
        or (f.kind='logo' and public.tn_company_file_allowed(f.id,p_user))
    )
$$;

-- Enforce eligibility of the portfolio's owner when projecting both an
-- anonymous shared portfolio and a record opened through the staff directory.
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
        payload := payload || jsonb_build_object('share_token',(select token from public.tn_shares where student_id=uid),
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

create or replace function public.tn_student_catalog(p_query text default '',p_skill text default '',p_course integer default null,
    p_status text default '',p_projects boolean default false,p_specialty text default '',p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb; page_num integer := greatest(1,least(p_page,100000));
begin
    if not public.tn_can_browse_students(auth.uid()) then raise exception 'Каталог доступен университету и одобренным компаниям.'; end if;
    with matched as materialized (
        select s.id,s.full_name,s.course,s.faculty,s.specialty,s.avatar_id,s.avatar_frame,s.search_status,s.open_projects,h.handle
        from public.tn_students s join public.tn_handles h on h.account_id=s.id
        join public.tn_verified_accounts a on a.id=s.id and a.role='student'
        where (coalesce(p_query,'')='' or position(lower(trim(p_query)) in lower(s.full_name))>0 or position(lower(trim(leading '@' from trim(p_query))) in h.handle)>0)
        and (p_course is null or s.course=p_course) and (coalesce(p_status,'')='' or s.search_status=p_status)
        and (not p_projects or s.open_projects) and (coalesce(p_specialty,'')='' or s.specialty=p_specialty)
        and (coalesce(p_skill,'')='' or exists(select 1 from public.tn_student_all_skills(s.id) a join public.tn_skills k on k.id=a.id where public.tn_skill_matches(k,p_skill)))
    ), selected as (
        select m.*, (select coalesce(jsonb_agg(name order by last_added desc,name,id),'[]'::jsonb) from
            (select * from public.tn_student_all_skills(m.id) order by last_added desc,name,id limit 3) preview) skills
        from matched m order by lower(m.full_name),m.id limit 20 offset ((page_num-1)*20)
    )
    select jsonb_build_object('total',(select count(*) from matched),'items',coalesce(jsonb_agg(to_jsonb(s) order by lower(s.full_name),s.id),'[]'::jsonb))
    into result from selected s;
    return result;
end $$;
