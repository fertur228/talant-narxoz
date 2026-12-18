-- Only the narrowly scoped RPCs below expose portfolio data. No client has direct
-- access to private tokens, file records, owners' e-mails, or the stored tables.
create table public.tn_handles (
    account_id uuid primary key references public.tn_accounts(id) on delete cascade,
    handle text not null unique default ('talant_' || left(replace(gen_random_uuid()::text, '-', ''), 16))
        check (handle ~ '^[a-z0-9_]{3,24}$')
);
create function public.tn_create_handle() returns trigger language plpgsql security definer set search_path = '' as $$
begin
    insert into public.tn_handles(account_id) values (new.id);
    return new;
end $$;
create trigger tn_create_handle after insert on public.tn_accounts for each row execute function public.tn_create_handle();
insert into public.tn_handles(account_id) select id from public.tn_accounts on conflict do nothing;

create table public.tn_specialties (name text primary key);
-- Narxoz University, School of Digital Technologies. https://narxoz.edu.kz/education/bachelor
insert into public.tn_specialties(name) values
    ('Статистика и наука о данных'), ('Cybersecurity'), ('Digital Engineering'),
    ('Прикладная математика в цифровой экономике'), ('Digital Management and Design');
create table public.tn_courses (course smallint primary key);
insert into public.tn_courses values (1),(2),(3),(4);
create table public.tn_students (
    id uuid primary key references public.tn_accounts(id) on delete cascade,
    full_name text not null check (length(btrim(full_name)) between 1 and 160),
    course smallint not null references public.tn_courses,
    faculty text not null default 'ШЦТ' check (faculty = 'ШЦТ'),
    specialty text references public.tn_specialties,
    bio text not null default '' check(length(bio) <= 300),
    search_status text not null default 'none' check(search_status in ('job','internship','none')),
    open_projects boolean not null default false,
    avatar_frame text not null default 'none' check(avatar_frame in ('job','internship','working','none')),
    avatar_id uuid unique references public.tn_files(id) on delete set null,
    linkedin text not null default '' check(linkedin = '' or (length(linkedin)<=500 and linkedin ~* '^https?://(www[.])?linkedin[.]com/[^[:space:]]+$')),
    telegram text not null default '' check(telegram = '' or (length(telegram)<=500 and telegram ~* '^https?://(www[.])?t[.]me/[^[:space:]]+$')),
    github text not null default '' check(github = '' or github ~* '^https://github[.]com/[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?$')
);
create index tn_students_name on public.tn_students(lower(full_name),id);
create table public.tn_shares (
    student_id uuid primary key references public.tn_students(id) on delete cascade,
    token text not null unique default replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','')
);
create table public.tn_entries (
    id uuid primary key default gen_random_uuid(),
    student_id uuid not null references public.tn_students(id) on delete cascade,
    kind text not null check (kind in ('project','certificate')),
    title text not null check (length(btrim(title)) between 1 and 200),
    description text not null default '' check(length(description) <= 3000),
    status text not null default '' check(status in ('active','done','')),
    issuer text not null default '' check(length(issuer) <= 200),
    issued_on date,
    file_id uuid unique references public.tn_files(id) on delete set null,
    external_url text not null default '' check(external_url = '' or (length(external_url) <= 1000 and external_url ~* '^https?://[^/[:space:]@?#]+([/?#][^[:space:]]*)?$')),
    added_at timestamptz not null default now(),
    constraint tn_entry_single_media check(file_id is null or external_url = ''),
    constraint tn_entry_fields check((kind='project' and status in ('active','done') and issuer='' and issued_on is null)
        or (kind='certificate' and length(btrim(issuer))>0 and status='' and description=''))
);
create index tn_entries_by_student on public.tn_entries(student_id,kind,added_at desc);
create table public.tn_student_skills (
    student_id uuid not null references public.tn_students(id) on delete cascade,
    skill_id uuid not null references public.tn_skills(id),
    added_at timestamptz not null default now(), primary key(student_id,skill_id)
);
create index tn_student_skills_lookup on public.tn_student_skills(skill_id);
create table public.tn_entry_skills (
    entry_id uuid not null references public.tn_entries(id) on delete cascade,
    skill_id uuid not null references public.tn_skills(id),
    added_at timestamptz not null default now(), primary key(entry_id,skill_id)
);
create index tn_entry_skills_lookup on public.tn_entry_skills(skill_id);

do $$ declare rel text;
begin
    foreach rel in array array['tn_handles','tn_specialties','tn_courses','tn_students','tn_shares','tn_entries','tn_student_skills','tn_entry_skills'] loop
        execute format('alter table public.%I enable row level security',rel);
        execute format('revoke all on table public.%I from public, anon, authenticated',rel);
    end loop;
end $$;
grant select on public.tn_specialties,public.tn_courses to authenticated;
create policy tn_read_specialties on public.tn_specialties for select to authenticated using (true);
create policy tn_read_courses on public.tn_courses for select to authenticated using (true);

create function public.tn_my_handle() returns text language sql stable security definer set search_path = '' as $$
    select handle from public.tn_handles where account_id=auth.uid() and public.tn_role() is not null
$$;
create function public.tn_set_handle(p_handle text) returns text language plpgsql security definer set search_path = '' as $$
declare h text := lower(regexp_replace(trim(p_handle), '^@',''));
begin
    if public.tn_role() is null then raise exception 'Подтвердите почту и войдите в аккаунт.'; end if;
    if h is null or h !~ '^[a-z0-9_]{3,24}$' then
        raise exception 'Никнейм должен содержать от 3 до 24 латинских букв, цифр или знаков подчёркивания.';
    end if;
    update public.tn_handles set handle=h where account_id=auth.uid();
    return h;
exception when unique_violation then raise exception 'Этот никнейм уже занят.';
end $$;

create function public.tn_can_browse_students(p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
    select exists(select 1 from public.tn_accounts a join auth.users u on a.id=u.id where a.id=p_user
        and u.email_confirmed_at is not null and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()) and (a.role='university' or (a.role='company' and public.tn_approved_company(a.id))))
$$;
create function public.tn_student_file_allowed(p_file uuid,p_token text,p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
    with owners as (
        select id from public.tn_students where avatar_id=p_file
        union all select student_id from public.tn_entries where file_id=p_file
    )
    select exists(select 1 from owners o where
        case when nullif(p_token,'') is not null then
            exists(select 1 from public.tn_shares g where g.student_id=o.id and g.token=p_token)
        else (o.id=p_user and exists(select 1 from auth.users u where u.id=p_user and u.email_confirmed_at is not null and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))) or public.tn_can_browse_students(p_user) end)
$$;
create function public.tn_check_student_file(p_id uuid,p_kind text) returns void language plpgsql security definer set search_path = '' as $$
begin
    if p_id is null then return; end if;
    perform 1 from public.tn_files f where f.id=p_id and f.owner_id=auth.uid()
        and f.kind=p_kind and f.retired_at is null for update;
    if not found then raise exception 'Файл не найден. Выберите файл ещё раз.'; end if;
end $$;

create function public.tn_save_student(p_data jsonb, p_skills uuid[]) returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); ids uuid[]; avatar uuid := nullif(p_data->>'avatar_id','')::uuid;
begin
    if public.tn_role() is distinct from 'student' then raise exception 'Редактировать профиль может только студент.'; end if;
    perform public.tn_check_student_file(avatar,'avatar');
    ids := public.tn_resolve_skills(coalesce(p_skills,'{}'::uuid[]));
    perform public.tn_set_handle(p_data->>'handle');
    insert into public.tn_students (id,full_name,course,faculty,specialty,bio,search_status,open_projects,avatar_frame,avatar_id,linkedin,telegram,github)
    values(uid,btrim(p_data->>'full_name'),(p_data->>'course')::smallint,p_data->>'faculty',nullif(p_data->>'specialty',''),
        coalesce(p_data->>'bio',''),coalesce(p_data->>'search_status','none'),coalesce((p_data->>'open_projects')::boolean,false),
        coalesce(p_data->>'avatar_frame','none'),avatar,coalesce(p_data->>'linkedin',''),coalesce(p_data->>'telegram',''),coalesce(p_data->>'github',''))
    on conflict (id) do update set full_name=excluded.full_name,course=excluded.course,faculty=excluded.faculty,
        specialty=excluded.specialty,bio=excluded.bio,search_status=excluded.search_status,open_projects=excluded.open_projects,
        avatar_frame=excluded.avatar_frame,avatar_id=excluded.avatar_id,linkedin=excluded.linkedin,telegram=excluded.telegram,github=excluded.github;
    delete from public.tn_student_skills where student_id=uid and not skill_id=any(ids);
    insert into public.tn_student_skills(student_id,skill_id) select uid,unnest(ids) on conflict do nothing;
end $$;

create function public.tn_save_entry(p_id uuid,p_kind text,p_data jsonb,p_skills uuid[]) returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); ids uuid[]; fid uuid := nullif(p_data->>'file_id','')::uuid; saved uuid;
begin
    if public.tn_role() is distinct from 'student' or not exists(select 1 from public.tn_students where id=uid) then
        raise exception 'Сначала заполните свой профиль студента.'; end if;
    if p_id is null then raise exception 'Не указан идентификатор записи.'; end if;
    perform public.tn_check_student_file(fid,'portfolio');
    ids := public.tn_resolve_skills(coalesce(p_skills,'{}'::uuid[]));
    insert into public.tn_entries(id,student_id,kind,title,description,status,issuer,issued_on,file_id,external_url)
    values(p_id,uid,p_kind,btrim(p_data->>'title'),coalesce(p_data->>'description',''),coalesce(p_data->>'status',''),
        btrim(coalesce(p_data->>'issuer','')),nullif(p_data->>'issued_on','')::date,fid,btrim(coalesce(p_data->>'external_url','')))
    on conflict(id) do update set title=excluded.title,description=excluded.description,status=excluded.status,
        issuer=excluded.issuer,issued_on=excluded.issued_on,file_id=excluded.file_id,external_url=excluded.external_url
    where tn_entries.student_id=uid and tn_entries.kind=p_kind returning id into saved;
    if saved is null then raise exception 'Запись недоступна.'; end if;
    delete from public.tn_entry_skills where entry_id=p_id and not skill_id=any(ids);
    insert into public.tn_entry_skills(entry_id,skill_id) select p_id,unnest(ids) on conflict do nothing;
    return saved;
end $$;

create function public.tn_delete_entry(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
    delete from public.tn_entries where id=p_id and student_id=auth.uid() and public.tn_role()='student';
    if not found then raise exception 'Запись недоступна.'; end if;
end $$;
create function public.tn_student_sharing(p_enabled boolean) returns text language plpgsql security definer set search_path = '' as $$
declare result text;
begin
    perform 1 from public.tn_students where id=auth.uid() and public.tn_role()='student' for update;
    if not found then raise exception 'Сначала заполните свой профиль.'; end if;
    if p_enabled then
        insert into public.tn_shares(student_id) values(auth.uid()) on conflict do nothing;
        select token into result from public.tn_shares where student_id=auth.uid();
    else
        delete from public.tn_shares where student_id=auth.uid();
    end if;
    return result;
end $$;

create function public.tn_cleanup_student_file() returns trigger language plpgsql security definer set search_path = '' as $$
declare previous uuid; replacement uuid;
begin
    previous := (to_jsonb(old)->>tg_argv[0])::uuid;
    if tg_op='UPDATE' then replacement := (to_jsonb(new)->>tg_argv[0])::uuid; end if;
    if previous is not null and previous is distinct from replacement then perform public.tn_retire_file(previous); end if;
    return null;
end $$;
create trigger tn_cleanup_student_photo after update of avatar_id or delete on public.tn_students
    for each row execute function public.tn_cleanup_student_file('avatar_id');
create trigger tn_cleanup_entry_file after update of file_id or delete on public.tn_entries
    for each row execute function public.tn_cleanup_student_file('file_id');

create function public.tn_student_all_skills(p_student uuid)
returns table(id uuid,name text,last_added timestamptz) language sql stable security definer set search_path = '' as $$
    select s.id, coalesce(nullif(s.name_ru,''),s.name), max(links.added_at)
    from (
        select a.skill_id,a.added_at from public.tn_student_skills a where a.student_id=p_student
        union all
        select a.skill_id,a.added_at from public.tn_entry_skills a join public.tn_entries e on e.id=a.entry_id where e.student_id=p_student
    ) links join public.tn_skills s on s.id=links.skill_id group by s.id
$$;
create function public.tn_entry_data(e public.tn_entries) returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id',e.id,'kind',e.kind,'title',e.title,'description',e.description,'status',e.status,
        'issuer',e.issuer,'issued_on',e.issued_on,'external_url',e.external_url,'file_id',e.file_id,
        'file_name',(select display_name from public.tn_files where id=e.file_id),
        'mime_type',(select mime_type from public.tn_files where id=e.file_id),
        'skills',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',coalesce(nullif(s.name_ru,''),s.name))
            order by l.added_at desc,s.name,s.id) from public.tn_entry_skills l join public.tn_skills s on s.id=l.skill_id where l.entry_id=e.id),'[]'::jsonb))
$$;
create function public.tn_student_profile(p_student uuid default null,p_token text default '',p_section text default '')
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
    if person.id is null then return null; end if;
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

create function public.tn_my_entry(p_id uuid) returns jsonb language sql stable security definer set search_path = '' as $$
    select public.tn_entry_data(e) from public.tn_entries e where e.id=p_id and e.student_id=auth.uid() and public.tn_role()='student'
$$;

create function public.tn_student_catalog(p_query text default '',p_skill text default '',p_course integer default null,
    p_status text default '',p_projects boolean default false,p_specialty text default '',p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb; page_num integer := greatest(1,least(p_page,100000));
begin
    if not public.tn_can_browse_students(auth.uid()) then raise exception 'Каталог доступен университету и одобренным компаниям.'; end if;
    with matched as materialized (
        select s.id,s.full_name,s.course,s.faculty,s.specialty,s.avatar_id,s.avatar_frame,s.search_status,s.open_projects,h.handle
        from public.tn_students s join public.tn_handles h on h.account_id=s.id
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

-- Supabase's default grants on new functions include PUBLIC and the browser roles.
-- Private helpers must never be callable through PostgREST, particularly the
-- arbitrary-user ACL helper and helpers accepting a caller-supplied table row.
do $$ declare fn regprocedure;
begin
    for fn in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
        and p.proname=any(array['tn_create_handle','tn_my_handle','tn_set_handle','tn_can_browse_students','tn_student_file_allowed',
          'tn_cleanup_student_file','tn_check_student_file','tn_save_student','tn_save_entry','tn_delete_entry','tn_student_sharing','tn_student_all_skills','tn_entry_data',
          'tn_student_profile','tn_my_entry','tn_student_catalog']) loop
        execute format('revoke all on function %s from public,anon,authenticated',fn);
    end loop;
end $$;
grant execute on function public.tn_student_file_allowed(uuid,text,uuid) to service_role;
grant execute on function public.tn_student_profile(uuid,text,text) to anon,authenticated;
grant execute on function public.tn_my_handle(),public.tn_set_handle(text),public.tn_save_student(jsonb,uuid[]),
    public.tn_save_entry(uuid,text,jsonb,uuid[]),public.tn_delete_entry(uuid),public.tn_student_sharing(boolean),
    public.tn_my_entry(uuid),public.tn_student_catalog(text,text,integer,text,boolean,text,integer) to authenticated;
