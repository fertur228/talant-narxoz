-- Membership belongs to an account, provenance and approval belong to the employer.
-- An orphaned self-registration remains a self-registration after its last member leaves.
alter table public.tn_employers drop constraint tn_employers_check,
  add constraint tn_employers_origin_check check (num_nonnulls(representative_id,partner_created_by)<=1);

create table public.tn_company_members (
  account_id uuid primary key references public.tn_accounts(id) on delete cascade,
  employer_id uuid not null references public.tn_employers(id) on delete cascade,
  added_at timestamptz not null default now()
);
create index tn_company_members_employer on public.tn_company_members(employer_id);
insert into public.tn_company_members(account_id,employer_id,added_at)
select representative_id,id,created_at from public.tn_employers where representative_id is not null;

create table public.tn_company_invites (
  id uuid primary key default gen_random_uuid(),
  employer_id uuid not null references public.tn_employers(id) on delete cascade,
  email text not null check(email=lower(btrim(email)) and char_length(email) between 3 and 254),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '30 days',
  unique(employer_id,email)
);
create index tn_company_invites_recipient on public.tn_company_invites(email,expires_at);
alter table public.tn_company_members enable row level security;
alter table public.tn_company_invites enable row level security;
revoke all on public.tn_company_members,public.tn_company_invites from public,anon,authenticated,service_role;

create function public.tn_add_initial_representative() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.representative_id is not null then
    insert into public.tn_company_members(account_id,employer_id) values(new.representative_id,new.id);
  end if;
  return new;
end $$;
create trigger tn_add_initial_representative after insert on public.tn_employers
for each row execute function public.tn_add_initial_representative();

-- Mutations hold one transaction lock per account during attachment, editing or revocation.
create function public.tn_lock_company_member(p_user uuid) returns uuid
language plpgsql volatile security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,71));
  return (select employer_id from public.tn_company_members where account_id=p_user);
end $$;
revoke all on function public.tn_add_initial_representative(),public.tn_lock_company_member(uuid)
  from public,anon,authenticated,service_role;

create function public.tn_company_team(p_employer uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.tn_role() is distinct from 'university' then raise exception 'Доступно сотруднику университета.' using errcode='42501'; end if;
  if not exists(select from public.tn_employers where id=p_employer) then raise exception 'Компания не найдена.'; end if;
  return jsonb_build_object('members',coalesce((
    select jsonb_agg(jsonb_build_object('id',m.account_id,'email',u.email,'primary',m.account_id is not distinct from e.representative_id) order by lower(u.email),m.account_id)
    from public.tn_company_members m join public.tn_employers e on e.id=m.employer_id join auth.users u on u.id=m.account_id
    where m.employer_id=p_employer),'[]'::jsonb),
    'invites',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'email',i.email,'created_at',i.created_at,'expires_at',i.expires_at) order by i.email)
    from public.tn_company_invites i where i.employer_id=p_employer and i.expires_at>now()),'[]'::jsonb));
end $$;

create function public.tn_invite_representative(p_employer uuid,p_email text) returns uuid
language plpgsql security definer set search_path='' as $$
declare address text:=lower(btrim(coalesce(p_email,''))); invite_id uuid;
begin
  if public.tn_role() is distinct from 'university' then raise exception 'Доступно сотруднику университета.' using errcode='42501'; end if;
  if length(address)>254 or address !~ '^[^@[:space:][:cntrl:]]+@[[:alnum:]-]+([.][[:alnum:]-]+)+$' then
    raise exception 'Введите полный рабочий адрес электронной почты.' using errcode='22023',detail='email';
  end if;
  if not exists(select from public.tn_employers where id=p_employer) then raise exception 'Компания не найдена.'; end if;
  if exists(select from public.tn_company_members m join auth.users u on u.id=m.account_id
      where m.employer_id=p_employer and lower(u.email)=address) then
    raise exception 'Этот представитель уже в компании.' using errcode='22023',detail='email';
  end if;
  -- Looking up existing Auth users outside this employer would disclose accounts from other apps.
  insert into public.tn_company_invites as old (employer_id,email) values(p_employer,address)
  on conflict(employer_id,email) do update set
    id=case when old.expires_at<=now() then excluded.id else old.id end,
    created_at=case when old.expires_at<=now() then excluded.created_at else old.created_at end,
    expires_at=case when old.expires_at<=now() then excluded.expires_at else old.expires_at end
  returning id into invite_id;
  return invite_id;
end $$;

create function public.tn_cancel_company_invite(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.tn_role() is distinct from 'university' then raise exception 'Доступно сотруднику университета.' using errcode='42501'; end if;
  delete from public.tn_company_invites where id=p_id;
end $$;

create function public.tn_remove_representative(p_employer uuid,p_user uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.tn_role() is distinct from 'university' then raise exception 'Доступно сотруднику университета.' using errcode='42501'; end if;
  perform public.tn_lock_company_member(p_user);
  delete from public.tn_company_members where account_id=p_user and employer_id=p_employer;
  if found then
    update public.tn_employers set representative_id=null where id=p_employer and representative_id=p_user;
    delete from public.tn_company_invites where employer_id=p_employer and email=(select lower(email) from auth.users where id=p_user);
  end if;
end $$;

create function public.tn_my_company_invites() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if public.tn_role() is distinct from 'company' then raise exception 'Войдите в подтверждённый аккаунт компании.' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'employer_id',e.id,'employer',e.name,'expires_at',i.expires_at) order by e.name,i.id)
    from public.tn_company_invites i join public.tn_employers e on e.id=i.employer_id
    where i.email=(select lower(email) from auth.users where id=auth.uid()) and i.expires_at>now()),'[]'::jsonb);
end $$;

create function public.tn_accept_company_invite(p_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); current_employer uuid; target uuid;
begin
  if public.tn_role() is distinct from 'company' then raise exception 'Войдите в подтверждённый аккаунт компании.' using errcode='42501'; end if;
  current_employer:=public.tn_lock_company_member(u);
  select employer_id into target from public.tn_company_invites
    where id=p_id and email=(select lower(email) from auth.users where id=u) and expires_at>clock_timestamp() for update;
  if target is null then raise exception 'Приглашение недоступно. Обновите список приглашений.' using errcode='42501'; end if;
  if current_employer is not null and current_employer<>target then
    raise exception 'Вы уже представляете другую компанию. Попросите университет снять прежнюю привязку.' using errcode='22023';
  end if;
  insert into public.tn_company_members(account_id,employer_id) values(u,target) on conflict(account_id) do nothing;
  delete from public.tn_company_invites where id=p_id;
  return target;
end $$;

revoke all on function public.tn_company_team(uuid), public.tn_invite_representative(uuid,text),public.tn_cancel_company_invite(uuid),
  public.tn_remove_representative(uuid,uuid),public.tn_my_company_invites(),public.tn_accept_company_invite(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.tn_company_team(uuid), public.tn_invite_representative(uuid,text),public.tn_cancel_company_invite(uuid),
  public.tn_remove_representative(uuid,uuid),public.tn_my_company_invites(),public.tn_accept_company_invite(uuid) to authenticated;

-- Shared company profile, media and job authorization.

create or replace function public.tn_approved_company(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.tn_employers e join public.tn_company_members m on m.employer_id=e.id join public.tn_verified_accounts a on a.id=m.account_id
        where a.id=p_user and (auth.uid() is null or auth.uid()=p_user)
          and a.role='company' and e.approval='approved'
    )
$$;

create or replace function public.tn_company_file_allowed(p_file uuid,p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.tn_employers e where e.logo_id=p_file and (
            exists (select 1 from public.tn_verified_accounts a where a.id=p_user
                and (a.role='university' or (a.role='company' and exists(select from public.tn_company_members m where m.employer_id=e.id and m.account_id=a.id))))
            or exists (select 1 from public.tn_vacancy_records v where v.employer_id=e.id and v.live)
        )
    )
$$;

create or replace function public.tn_file_access(p_file uuid,p_user uuid,p_token text)
returns setof public.tn_files language sql stable security definer set search_path = '' as $$
    select f.* from public.tn_files f where f.id=p_file and f.retired_at is null and (
        (nullif(p_token,'') is null and f.owner_id=p_user
         and exists (select 1 from public.tn_verified_accounts a where a.id=p_user)
         and (f.kind<>'logo' or not exists(select from public.tn_employers e where e.logo_id=f.id)))
        or (f.kind in ('avatar','portfolio') and public.tn_student_file_allowed(f.id,p_token,p_user))
        or (f.kind='logo' and public.tn_company_file_allowed(f.id,p_user))
    )
$$;

-- Uploaded files use an owner-only metadata policy. Once attached to an employer,
-- private logo metadata follows the same authorization as the file gateway.
create function public.tn_my_logo_metadata(p_file uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from public.tn_files f where f.id=p_file and f.kind='logo' and f.owner_id=auth.uid()
    and (not exists(select from public.tn_employers e where e.logo_id=p_file) or public.tn_company_file_allowed(p_file,auth.uid())))
$$;
revoke all on function public.tn_my_logo_metadata(uuid) from public,anon,authenticated,service_role;
grant execute on function public.tn_my_logo_metadata(uuid) to authenticated;
alter policy tn_files_own on public.tn_files using (owner_id=auth.uid() and public.tn_role() is not null
    and retired_at is null and (kind<>'logo' or public.tn_my_logo_metadata(id)));

create or replace function public.tn_companies(p_mode text default 'list',p_status text default '',p_search text default '',
                                   p_page integer default 1,p_employer uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; r text := public.tn_role();
begin
  if not coalesce((p_mode='mine' and r='company') or (p_mode='list' and r='university'),false) then
    raise exception 'Нет доступа к профилям компаний.' using errcode='42501';
  end if;
  with filtered as (
    select e.id,e.name,e.description,e.website,e.contact,e.logo_id,e.approval,(e.partner_created_by is not null) as partner
    from public.tn_employers e where (p_mode='list' or exists(select from public.tn_company_members m where m.employer_id=e.id and m.account_id=auth.uid()))
      and (p_employer is null or e.id=p_employer) and (coalesce(p_status,'')='' or
        (p_status='partner' and e.partner_created_by is not null) or (e.partner_created_by is null and e.approval=p_status))
      and strpos(lower(e.name),lower(left(coalesce(p_search,''),150)))>0
  ), page as (select * from filtered order by name,id limit 40 offset ((greatest(1,least(p_page,100000))-1)*40))
  select jsonb_build_object('total',(select count(*) from filtered),'items',coalesce((select jsonb_agg(to_jsonb(page) order by name,id) from page),'[]'::jsonb)) into result;
  return result;
end $$;

create or replace function public.tn_employer_options(p_query text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  term text := lower(public.tn_clean_label(p_query));
  exact_count integer; options jsonb;
begin
  if public.tn_role() is distinct from 'university' then
    raise exception 'Искать работодателей могут только сотрудники университета.' using errcode='42501';
  end if;
  select count(*) into exact_count from public.tn_employers where term<>'' and lower(public.tn_clean_label(name))=term;
  select coalesce(jsonb_agg(to_jsonb(page) order by page.exact desc, page.name, page.id), '[]'::jsonb) into options
  from (
    select id, name, website, description, logo_id, approval, partner_created_by is not null as partner,
           term<>'' and lower(public.tn_clean_label(name))=term as exact
    from public.tn_employers
    where term='' or strpos(lower(public.tn_clean_label(name)),term)>0
    -- Always include every namesake so even the last one can be selected.
    -- Partial and empty queries fill only the remaining places in the usual list.
    order by exact desc, name, id limit greatest(40,exact_count)
  ) page;
  return jsonb_build_object('rows',options,'exact_count',exact_count,'complete',true);
end $$;

create or replace function public.tn_review_employer(p_id uuid,p_approval text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.tn_role() is distinct from 'university' then raise exception 'Решение принимает университет.' using errcode='42501'; end if;
  if p_approval is null or p_approval not in ('approved','rejected') then raise exception 'Выберите решение по заявке.'; end if;
  update public.tn_employers set approval=p_approval where id=p_id and partner_created_by is null;
  if not found then raise exception 'Заявка не найдена.'; end if;
end $$;

create or replace function public.tn_save_employer(p_id uuid,p_data jsonb,p_partner boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  u uuid := auth.uid(); r text := public.tn_role(); v_id uuid := coalesce(p_id,gen_random_uuid());
  n text := btrim(coalesce(p_data->>'name','')); d text := btrim(coalesce(p_data->>'description',''));
  c text := btrim(coalesce(p_data->>'contact','')); w text := btrim(coalesce(p_data->>'website',''));
  logo uuid := nullif(p_data->>'logo_id','')::uuid; existing public.tn_employers%rowtype; member_employer uuid;
begin
  if not coalesce((p_partner and r='university') or (not p_partner and r='company'),false) then
    raise exception 'Недостаточно прав для сохранения профиля.' using errcode='42501';
  end if;
  if length(n) not between 1 and 150 then raise exception 'Укажите название компании длиной до 150 символов.' using detail='name'; end if;
  if length(d) not between 1 and 2000 then raise exception 'Опишите компанию, до 2000 символов.' using detail='description'; end if;
  if length(c) not between 1 and 250 then raise exception 'Укажите контакт представителя, до 250 символов.' using detail='contact'; end if;
  if w<>'' and (w !~* '^https?://[^/@[:space:]]+([/?#][^[:space:]]*)?$' or length(w)>500) then
    raise exception 'Введите полный адрес сайта с https:// или http://.' using detail='website';
  end if;
  if r='company' then
    member_employer:=public.tn_lock_company_member(u);
    select * into existing from public.tn_employers where id=member_employer for update;
    if p_id is not null and (
      (existing.id is not null and p_id<>existing.id)
      or (existing.id is null and exists(select from public.tn_employers where id=p_id))
    ) then raise exception 'У вас больше нет доступа к этому профилю компании.' using errcode='42501'; end if;
  end if;
  if logo is not null and logo is distinct from existing.logo_id and not exists(select 1 from public.tn_files f where f.id=logo and f.owner_id=u and not exists(select from public.tn_employers e where e.logo_id=f.id and e.id<>v_id) and f.kind='logo' and f.retired_at is null and f.mime_type in ('image/jpeg','image/png','image/webp') for share) then
    raise exception 'Выберите загруженное вами изображение.' using detail='logo';
  end if;
  if p_partner then
    insert into public.tn_employers(id,partner_created_by,name,description,contact,website,logo_id,approval)
      values(v_id,u,n,d,c,w,logo,'approved') on conflict(id) do nothing;
    if not exists(select 1 from public.tn_employers where id=v_id and partner_created_by=u) then raise exception 'Нет доступа к этой компании.' using errcode='42501'; end if;
  elsif existing.id is null then
    insert into public.tn_employers(id,representative_id,name,description,contact,website,logo_id)
      values(v_id,u,n,d,c,w,logo);
  else
    update public.tn_employers set name=n,description=d,contact=c,website=w,logo_id=logo,
      approval=case when approval='rejected' then 'pending' else approval end where id=existing.id returning id into v_id;
  end if;
  return v_id;
end $$;

-- Job authorship stays historical. Check company ownership against current membership.
create function public.tn_job_editable(p_role text,p_user uuid,p_member_employer uuid,p_author uuid,p_job_employer uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce(case p_role when 'university' then p_author=p_user
    when 'company' then p_member_employer=p_job_employer and exists(select from public.tn_accounts a where a.id=p_author and a.role='company')
    else false end,false)
$$;
revoke all on function public.tn_job_editable(text,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.tn_jobs(p_scope text default 'board',p_id uuid default null,p_query text default '',
  p_kind text default '',p_employment text default '',p_format text default '',p_skill text default '',
  p_sort text default 'new',p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare u uuid:=auth.uid(); r text:=public.tn_role(); my_employer_id uuid; result jsonb;
begin
  if p_scope is null or p_scope not in ('board','manage','detail') then raise exception 'Неизвестный раздел.'; end if;
  if p_scope='detail' and p_id is null then raise exception 'Укажите вакансию.'; end if;
  if p_scope='manage' and (r is null or r not in ('university','company')) then raise exception 'Нет доступа к управлению вакансиями.' using errcode='42501'; end if;
  if r='company' then select employer_id into my_employer_id from public.tn_company_members where account_id=u; end if;
  with filtered as (
    select v.* from public.tn_vacancy_records v
    where (p_id is null or v.id=p_id) and case p_scope when 'board' then v.live
      when 'manage' then (r='university' or (r='company' and v.employer_id=my_employer_id))
      else (v.live or r='university' or (r='company' and v.employer_id=my_employer_id)) end
      and (coalesce(p_kind,'')='' or v.kind=p_kind) and (coalesce(p_employment,'')='' or v.employment=p_employment)
      and (coalesce(p_format,'')='' or v.work_format=p_format)
      and (coalesce(p_query,'')='' or strpos(lower(v.title||' '||v.employer),lower(left(p_query,150)))>0 or
        exists(select 1 from public.tn_vacancy_skills vs join public.tn_skills s on s.id=vs.skill_id where vs.vacancy_id=v.id and public.tn_skill_matches(s,left(p_query,150))))
      and (coalesce(p_skill,'')='' or exists(select 1 from public.tn_vacancy_skills vs join public.tn_skills s on s.id=vs.skill_id
        where vs.vacancy_id=v.id and public.tn_skill_matches(s,left(p_skill,150))))
  ), page as (
    select f.*,row_number() over(order by
      case when p_scope='manage' then f.created_at end desc,
      case when p_sort='deadline' then f.deadline end asc,
      case when p_sort='old' then f.published_at end asc,
      f.published_at desc nulls last,f.id) as ord from filtered f order by ord limit 12 offset ((greatest(1,least(p_page,100000))-1)*12)
  )
  select jsonb_build_object('total',(select count(*) from filtered),'items',coalesce((
    select jsonb_agg((to_jsonb(page)-'author_id'-'ord') ||
      case when p_scope='detail' then (
        select jsonb_build_object('intro', v.intro, 'company_about', v.company_about,
                                  'conditions', v.conditions, 'application_notes', v.application_notes)
        from public.tn_vacancies v where v.id=page.id
      ) else '{}'::jsonb end || jsonb_build_object(
      'can_edit',public.tn_job_editable(r,u,my_employer_id,page.author_id,page.employer_id),
      'skills',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',coalesce(s.name_ru,s.name)) order by coalesce(s.name_ru,s.name),s.id)
        from public.tn_vacancy_skills vs join public.tn_skills s on s.id=vs.skill_id where vs.vacancy_id=page.id),'[]'::jsonb)
    ) order by ord) from page),'[]'::jsonb)) into result;
  return result;
end $$;

create or replace function public.tn_persist_job(p_id uuid,p_data jsonb,p_skills uuid[],p_create boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  u uuid:=auth.uid(); r text:=public.tn_role(); v_id uuid:=coalesce(p_id,gen_random_uuid());
  old public.tn_vacancies%rowtype; emp uuid; n text:=btrim(coalesce(p_data->>'new_employer',''));
  title_ text:=btrim(coalesce(p_data->>'title','')); tasks_ text:=btrim(coalesce(p_data->>'tasks',''));
  req text:=btrim(coalesce(p_data->>'requirements','')); kind_ text:=coalesce(p_data->>'kind','');
  emp_type text:=coalesce(p_data->>'employment',''); fmt text:=coalesce(p_data->>'work_format','');
  city_ text:=btrim(coalesce(p_data->>'city','')); salary_ text:=btrim(coalesce(p_data->>'salary',''));
  ch text:=coalesce(p_data->>'channel',''); dest text:=btrim(coalesce(p_data->>'destination',''));
  dt date; ids uuid[];
begin
  if r is null or r not in ('company','university') then raise exception 'Создавать вакансии могут компании и сотрудники университета.' using errcode='42501'; end if;
  if r='company' then emp:=public.tn_lock_company_member(u); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_id::text,17));
  select * into old from public.tn_vacancies where id=v_id for update;
  if old.id is not null and not public.tn_job_editable(r,u,emp,old.author_id,old.employer_id) then raise exception 'Можно редактировать только свои вакансии.' using errcode='42501'; end if;
  if old.id is null and not coalesce(p_create,false) then raise exception 'Вакансия не найдена.'; end if;
  if old.id is not null and p_create then return old.id; end if;
  if length(title_) not between 1 and 180 then raise exception 'Укажите должность, до 180 символов.' using detail='title'; end if;
  if length(tasks_) not between 1 and 6000 then raise exception 'Опишите задачи, до 6000 символов.' using detail='tasks'; end if;
  if length(req) not between 1 and 6000 then raise exception 'Укажите требования, до 6000 символов.' using detail='requirements'; end if;
  if kind_ not in ('job','internship') then raise exception 'Выберите тип предложения.' using detail='kind'; end if;
  if emp_type not in ('full','part') then raise exception 'Выберите занятость.' using detail='employment'; end if;
  if fmt not in ('office','hybrid','remote') then raise exception 'Выберите формат работы.' using detail='work_format'; end if;
  if length(city_)>100 or (fmt<>'remote' and city_='') then raise exception 'Укажите город, до 100 символов.' using detail='city'; end if;
  if length(salary_)>100 then raise exception 'Укажите зарплату, до 100 символов.' using detail='salary'; end if;
  if ch not in ('form','email','telegram') then raise exception 'Выберите способ отклика.' using detail='channel'; end if;
  if length(dest) not between 1 and 500 or dest~'[[:cntrl:]]' then raise exception 'Проверьте адрес для отклика.' using detail='destination'; end if;
  if ch='telegram' then
    if dest !~ '^(\@|https://t[.]me/)[A-Za-z][A-Za-z0-9_]{3,31}/?$' then raise exception 'Введите @имя или ссылку https://t.me/имя.' using detail='destination'; end if;
    dest:='https://t.me/'||regexp_replace(dest,'^(@|https://t[.]me/)|/$','','g');
  elsif ch='email' and dest !~ '^[[:alnum:]._%+-]+@[[:alnum:]-]+([.][[:alnum:]-]+)+$' then
    raise exception 'Введите электронную почту работодателя.' using detail='destination';
  elsif ch='form' and dest !~* '^https?://[^/@[:space:]]+([/?#][^[:space:]]*)?$' then
    raise exception 'Введите полный адрес формы с https:// или http://.' using detail='destination';
  end if;
  begin dt:=(p_data->>'deadline')::date; exception when datetime_field_overflow or invalid_datetime_format then dt:=null; end;
  if dt is null or not isfinite(dt) then raise exception 'Введите дату окончания публикации.' using detail='deadline'; end if;
  if r='company' then
    if emp is null then raise exception 'Сначала заполните профиль компании или примите приглашение.' using errcode='42501'; end if;
    if nullif(p_data->>'employer_id','') is not null and (p_data->>'employer_id')<>emp::text then
      raise exception 'Компания изменилась. Обновите страницу перед сохранением.' using errcode='42501';
    end if;
  else
    emp:=nullif(p_data->>'employer_id','')::uuid;
    if (emp is null) = (n='') then raise exception 'Выберите компанию или укажите название нового партнёра.' using detail='employer_id'; end if;
    if emp is null then
      if length(n)>150 then raise exception 'Сократите название партнёра до 150 символов.' using detail='new_employer'; end if;
      insert into public.tn_employers(partner_created_by,name,approval) values(u,n,'approved') returning id into emp;
    elsif not exists(select 1 from public.tn_employers where id=emp) then raise exception 'Компания не найдена.' using detail='employer_id'; end if;
  end if;
  ids:=public.tn_resolve_skills(coalesce(p_skills,'{}'::uuid[]));
  insert into public.tn_vacancies(id,employer_id,author_id,title,tasks,requirements,kind,employment,work_format,city,salary,channel,destination,deadline,
                                  intro,company_about,conditions,application_notes)
    values(v_id,emp,u,title_,tasks_,req,kind_,emp_type,fmt,city_,salary_,ch,dest,dt,
      public.tn_job_section(p_data,'intro',old.intro,1200),
      public.tn_job_section(p_data,'company_about',old.company_about,2000),
      public.tn_job_section(p_data,'conditions',old.conditions,4000),
      public.tn_job_section(p_data,'application_notes',old.application_notes,2000))
    on conflict(id) do update set employer_id=excluded.employer_id,title=excluded.title,tasks=excluded.tasks,requirements=excluded.requirements,
      kind=excluded.kind,employment=excluded.employment,work_format=excluded.work_format,city=excluded.city,salary=excluded.salary,
      channel=excluded.channel,destination=excluded.destination,deadline=excluded.deadline,
      intro=excluded.intro,company_about=excluded.company_about,conditions=excluded.conditions,application_notes=excluded.application_notes;
  delete from public.tn_vacancy_skills where vacancy_id=v_id;
  insert into public.tn_vacancy_skills(vacancy_id,skill_id) select v_id,unnest(ids);
  return v_id;
end $$;

create or replace function public.tn_job_action(p_id uuid,p_action text,p_deadline date default null,p_original_deadline date default null) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); r text:=public.tn_role(); employer uuid; v public.tn_vacancies%rowtype; today date:=(now() at time zone 'Asia/Almaty')::date;
begin
  if r is null or r not in ('university','company') then raise exception 'Нет доступа к вакансии.' using errcode='42501'; end if;
  if r='company' then employer:=public.tn_lock_company_member(u); end if;
  select * into v from public.tn_vacancies where id=p_id for update;
  if v.id is null then raise exception 'Вакансия не найдена.'; end if;
  if p_action in ('hide','restore') and r='university' then
    update public.tn_vacancies set hidden=(p_action='hide') where id=p_id;
  elsif not public.tn_job_editable(r,u,employer,v.author_id,v.employer_id) then raise exception 'У вас нет прав на изменение этой вакансии.' using errcode='42501';
  elsif p_action='publish' then
    if v.hidden then raise exception 'Вакансию скрыл университет. Обратитесь к сотруднику университета.' using errcode='42501'; end if;
    if r='company' and not public.tn_approved_company(u) then raise exception 'Дождитесь одобрения профиля компании.' using errcode='42501'; end if;
    if v.deadline<today then raise exception 'Сначала продлите срок публикации.'; end if;
    update public.tn_vacancies set state='published',published_at=now() where id=p_id and state<>'published';
  elsif p_action='close' then update public.tn_vacancies set state='closed' where id=p_id;
  elsif p_action='extend' then
    if p_deadline=v.deadline and p_original_deadline<v.deadline and p_deadline>=today then return; end if;
    if p_deadline is null or not isfinite(p_deadline) or p_deadline<=v.deadline or p_deadline<today then
      raise exception 'Укажите дату позднее прежнего срока и не раньше сегодняшней.' using detail='deadline'; end if;
    update public.tn_vacancies set deadline=p_deadline where id=p_id;
  else raise exception 'Это действие недоступно.' using errcode='42501'; end if;
end $$;
