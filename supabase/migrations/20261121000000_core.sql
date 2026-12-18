-- Keep Talant authority independent of the email identities and apps sharing this project.
create table public.tn_accounts (
    id uuid primary key references auth.users(id) on delete cascade,
    role text not null check (role in ('student','company','university'))
);

create function public.tn_role() returns text
language sql stable security definer set search_path = '' as $$
    select a.role from public.tn_accounts a join auth.users u on u.id = a.id
    where a.id = (select auth.uid()) and u.email_confirmed_at is not null
      and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
$$;

create function public.tn_register_account() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    app_role text;
begin
    if new.raw_app_meta_data -> 'talant_staff' = 'true'::jsonb then
        -- Only the Auth admin can write raw_app_meta_data. GoTrue may populate this field
        -- in a separate UPDATE inside the same Admin.createUser transaction.
        insert into public.tn_accounts(id,role) values(new.id,'university') on conflict (id) do nothing;
        return new;
    end if;
    if tg_op = 'INSERT' then
        if (new.raw_user_meta_data ->> 'talant_app') is distinct from 'talant' then
            return new;
        end if;
        app_role := new.raw_user_meta_data ->> 'talant_role';
        if app_role is null or app_role not in ('student','company') or nullif(new.email,'') is null then
            raise exception 'Укажите роль студента или компании и адрес электронной почты.' using errcode = '22023';
        end if;
        insert into public.tn_accounts(id,role) values(new.id,app_role);
    else
        select a.role into app_role from public.tn_accounts a where a.id = new.id;
    end if;
    if app_role = 'student' and coalesce(lower(new.email),'') !~ '^[^@[:space:]]+@narxoz[.]kz$' then
        raise exception 'Студенту нужна почта в домене narxoz.kz.' using errcode = '22023';
    end if;
    return new;
end $$;

-- A closed pilot in a shared database can use tn_join for existing confirmed
-- identities without installing any trigger on that project's auth.users.
do $bootstrap$
begin
    if current_setting('talant.closed_pilot', true) is distinct from 'on' then
        create trigger tn_register_account after insert or update of email, raw_app_meta_data on auth.users
            for each row execute function public.tn_register_account();
    end if;
end
$bootstrap$;

alter table public.tn_accounts enable row level security;
revoke all on public.tn_accounts from public, anon, authenticated, service_role;
grant select on public.tn_accounts to authenticated;
grant select on public.tn_accounts to service_role;
create policy tn_account_self on public.tn_accounts for select to authenticated
    using (id = (select auth.uid()) and (select public.tn_role()) is not null);
revoke all on function public.tn_register_account() from public, anon, authenticated, service_role;
revoke all on function public.tn_role() from public;
grant execute on function public.tn_role() to anon, authenticated, service_role;

create function public.tn_clean_label(p_value text) returns text
language sql immutable parallel safe set search_path = '' as $$
    select btrim(regexp_replace(translate(coalesce(p_value,''),chr(160)||chr(8239),'  '),'[[:space:]]+',' ','g'))
$$;

create function public.tn_skill_terms(p_name text, p_ru text, p_aliases text[]) returns text[]
language sql immutable parallel safe set search_path = '' as $$
    select array(select distinct lower(public.tn_clean_label(v)) from unnest(array[p_name,p_ru]||p_aliases) t(v)
                 where public.tn_clean_label(v) <> '')
$$;

create table public.tn_skills (
    id uuid primary key default gen_random_uuid(),
    name text not null check (length(name) between 1 and 255 and name = public.tn_clean_label(name)),
    name_ru text check (length(name_ru) between 1 and 255 and name_ru = public.tn_clean_label(name_ru)),
    aliases text[] not null default '{}',
    search_name text generated always as (lower(name)) stored unique,
    search_terms text[] generated always as (public.tn_skill_terms(name,name_ru,aliases)) stored
);
create index tn_skills_search_terms on public.tn_skills using gin(search_terms);

-- URI provenance survives curation and merges so future imports cannot undo staff work.
create table public.tn_esco_concepts (
    uri text primary key,
    original_label text not null,
    skill_id uuid not null references public.tn_skills(id)
);
create index tn_esco_by_skill on public.tn_esco_concepts(skill_id);
create table public.tn_skill_redirects (
    old_id uuid primary key,
    skill_id uuid not null references public.tn_skills(id)
);

alter table public.tn_skills enable row level security;
alter table public.tn_esco_concepts enable row level security;
alter table public.tn_skill_redirects enable row level security;
revoke all on public.tn_skills, public.tn_esco_concepts, public.tn_skill_redirects from public, anon, authenticated, service_role;
grant select on public.tn_skills to anon, authenticated, service_role;
create policy tn_skills_dictionary on public.tn_skills for select to anon, authenticated using (true);

create function public.tn_skill_matches(s public.tn_skills, query text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
    select strpos(array_to_string(s.search_terms,chr(10)),lower(public.tn_clean_label(query))) > 0
$$;

create function public.tn_search_skills(p_query text, p_limit int default 20, p_offset int default 0)
returns table(id uuid, name text, exact boolean)
language sql stable set search_path = '' as $$
    with input as (select lower(public.tn_clean_label(left(p_query,255))) as term)
    select s.id, coalesce(s.name_ru,s.name), input.term = any(s.search_terms) as exact
    from public.tn_skills s cross join input
    where input.term = '' or strpos(array_to_string(s.search_terms,chr(10)),input.term) > 0
    order by (input.term = any(s.search_terms)) desc, starts_with(s.search_name,input.term) desc,
             s.search_name, s.id
    limit greatest(1,least(coalesce(p_limit,20),100)) offset greatest(0,coalesce(p_offset,0))
$$;

create function public.tn_add_skill(p_name text)
returns table(id uuid,name text)
language plpgsql security definer set search_path = '' as $$
declare label text := public.tn_clean_label(p_name); found_ids uuid[]; result_id uuid;
begin
    if public.tn_role() is null then raise exception 'Войдите в подтверждённый аккаунт.' using errcode='42501'; end if;
    if length(label) not between 1 and 255 then raise exception 'Введите название длиной от 1 до 255 символов.' using errcode='22023'; end if;
    perform pg_advisory_xact_lock(28535,1);
    select s.id into result_id from public.tn_skills s where s.search_name = lower(label);
    if result_id is null then
        select array_agg(s.id) into found_ids from public.tn_skills s where s.search_terms @> array[lower(label)];
        if cardinality(found_ids) > 1 then raise exception 'Так называются несколько навыков. Выберите нужный в списке.' using errcode='22023'; end if;
        result_id := found_ids[1];
    end if;
    if result_id is null then
        insert into public.tn_skills(name) values(label) returning tn_skills.id into result_id;
    end if;
    return query select s.id,coalesce(s.name_ru,s.name) from public.tn_skills s where s.id = result_id;
end $$;

-- Writers resolving submitted IDs serialize against a staff merge. Stale tabs
-- keep working after a merge, and every owner keeps the provenance of their link.
create function public.tn_resolve_skills(p_ids uuid[]) returns uuid[]
language plpgsql security definer set search_path = '' as $$
declare resolved uuid[];
begin
    if cardinality(p_ids) > 100 then raise exception 'Выберите не более 100 навыков.' using errcode='22023'; end if;
    perform pg_advisory_xact_lock_shared(28535,1);
    select coalesce(array_agg(rows.skill_id order by rows.first_seen),'{}'::uuid[]) into resolved from (
        select coalesce(s.id,r.skill_id) as skill_id,min(u.ord) as first_seen
        from unnest(p_ids) with ordinality u(id,ord)
        left join public.tn_skills s on s.id=u.id
        left join public.tn_skill_redirects r on r.old_id=u.id
        group by coalesce(s.id,r.skill_id)
    ) rows;
    if array_position(resolved,null) is not null then raise exception 'Навык больше недоступен. Выберите его снова.' using errcode='22023'; end if;
    return resolved;
end $$;

create function public.tn_edit_skill(p_id uuid, p_name text, p_name_ru text, p_aliases text[])
returns void language plpgsql security definer set search_path = '' as $$
declare label text := public.tn_clean_label(p_name); localized text := nullif(public.tn_clean_label(p_name_ru),''); alternate text[];
begin
    if public.tn_role() is distinct from 'university' then raise exception 'Эта операция доступна университету.' using errcode='42501'; end if;
    perform pg_advisory_xact_lock(28535,1);
    if length(label) not between 1 and 255 or length(localized) > 255
      or length(array_to_string(p_aliases,chr(10))) > 10000
      or exists(select from unnest(p_aliases) a where length(public.tn_clean_label(a)) > 255) then
        raise exception 'Введите название и варианты длиной до 255 символов.' using errcode='22023';
    end if;
    if exists(select from public.tn_skills s where s.search_name=lower(label) and s.id<>p_id) then
        raise exception 'Такое название уже есть. Используйте объединение.' using errcode='22023';
    end if;
    select array(select distinct on (lower(a)) a from
        (select public.tn_clean_label(v) a from unnest(p_aliases) t(v)) labels
        where a <> '' and lower(a)<>lower(label) order by lower(a),a) into alternate;
    update public.tn_skills set name=label,name_ru=localized,aliases=alternate where id=p_id;
    if not found then raise exception 'Запись изменилась. Откройте справочник снова.' using errcode='22023'; end if;
end $$;

create function public.tn_merge_skills(p_source uuid, p_target uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare source public.tn_skills; target public.tn_skills;
begin
    if public.tn_role() is distinct from 'university' then raise exception 'Эта операция доступна университету.' using errcode='42501'; end if;
    perform pg_advisory_xact_lock(28535,1);
    if p_source=p_target then raise exception 'Выберите два разных навыка.' using errcode='22023'; end if;
    select * into source from public.tn_skills where id=p_source for update;
    select * into target from public.tn_skills where id=p_target for update;
    if source.id is null or target.id is null then raise exception 'Запись уже изменилась. Обновите справочник.' using errcode='22023'; end if;

    -- These relations are created in the student/employer migrations. PL/pgSQL
    -- resolves them on the first call after all migrations have been installed.
    insert into public.tn_student_skills(student_id,skill_id,added_at)
        select student_id,p_target,added_at from public.tn_student_skills where skill_id=p_source
        on conflict(student_id,skill_id) do update set added_at=greatest(tn_student_skills.added_at,excluded.added_at);
    insert into public.tn_entry_skills(entry_id,skill_id,added_at)
        select entry_id,p_target,added_at from public.tn_entry_skills where skill_id=p_source
        on conflict(entry_id,skill_id) do update set added_at=greatest(tn_entry_skills.added_at,excluded.added_at);
    insert into public.tn_vacancy_skills(vacancy_id,skill_id)
        select vacancy_id,p_target from public.tn_vacancy_skills where skill_id=p_source on conflict do nothing;
    delete from public.tn_student_skills where skill_id=p_source;
    delete from public.tn_entry_skills where skill_id=p_source;
    delete from public.tn_vacancy_skills where skill_id=p_source;
    update public.tn_esco_concepts set skill_id=p_target where skill_id=p_source;
    update public.tn_skill_redirects set skill_id=p_target where skill_id=p_source;
    insert into public.tn_skill_redirects(old_id,skill_id) values(p_source,p_target);
    update public.tn_skills set aliases=array(
        select distinct on (lower(a)) a
        from unnest(target.aliases||source.aliases||array[source.name,source.name_ru]) labels(a)
        where a is not null and lower(a)<>target.search_name order by lower(a),a
    ) where id=p_target;
    delete from public.tn_skills where id=p_source;
    return p_target;
end $$;

revoke all on function public.tn_clean_label(text),public.tn_skill_terms(text,text,text[]),
    public.tn_skill_matches(public.tn_skills,text),public.tn_search_skills(text,int,int),
    public.tn_add_skill(text),public.tn_resolve_skills(uuid[]),public.tn_edit_skill(uuid,text,text,text[]),
    public.tn_merge_skills(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.tn_clean_label(text),public.tn_skill_matches(public.tn_skills,text),
    public.tn_search_skills(text,int,int) to anon,authenticated,service_role;
grant execute on function public.tn_add_skill(text),public.tn_resolve_skills(uuid[]),
    public.tn_edit_skill(uuid,text,text,text[]),public.tn_merge_skills(uuid,uuid) to authenticated;

-- Existing Supabase identities opt in to Talant explicitly. Reading or changing
-- user-editable metadata on another app's account never creates membership.
create function public.tn_join(p_role text) returns text
language plpgsql security definer set search_path = '' as $$
declare address text; existing text;
begin
    if p_role is null or p_role not in ('student','company') then
        raise exception 'Выберите роль студента или компании.' using errcode='22023';
    end if;
    select u.email into address from auth.users u where u.id = (select auth.uid())
      and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now()) for update;
    if nullif(address,'') is null then raise exception 'Сначала подтвердите адрес почты.' using errcode='42501'; end if;
    if p_role='student' and lower(address) !~ '^[^@[:space:]]+@narxoz[.]kz$' then
        raise exception 'Студенту нужна почта в домене narxoz.kz.' using errcode='22023';
    end if;
    insert into public.tn_accounts(id,role) values(auth.uid(),p_role) on conflict(id) do nothing;
    select a.role into existing from public.tn_accounts a where a.id=auth.uid();
    if existing <> p_role then raise exception 'Для этого аккаунта уже назначена другая роль.' using errcode='42501'; end if;
    return existing;
end $$;
revoke all on function public.tn_join(text) from public, anon, authenticated, service_role;
grant execute on function public.tn_join(text) to authenticated;
