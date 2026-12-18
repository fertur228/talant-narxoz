-- Public API roles access these records through the projections and commands below.
create table public.tn_employers (
  id uuid primary key default gen_random_uuid(),
  representative_id uuid unique references public.tn_accounts(id),
  partner_created_by uuid references public.tn_accounts(id),
  name text not null check (length(btrim(name)) between 1 and 150),
  description text not null default '' check (length(description) <= 2000),
  contact text not null default '' check (length(contact) <= 250),
  website text not null default '' check (length(website) <= 500),
  logo_id uuid references public.tn_files(id) on delete set null,
  approval text not null default 'pending' check (approval in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  check (num_nonnulls(representative_id,partner_created_by) = 1)
);

create table public.tn_vacancies (
  id uuid primary key default gen_random_uuid(),
  employer_id uuid not null references public.tn_employers(id),
  author_id uuid not null references public.tn_accounts(id),
  title text not null check (length(btrim(title)) between 1 and 180),
  tasks text not null check (length(btrim(tasks)) between 1 and 6000),
  requirements text not null check (length(btrim(requirements)) between 1 and 6000),
  kind text not null check (kind in ('job','internship')),
  employment text not null check (employment in ('full','part')),
  work_format text not null check (work_format in ('office','remote','hybrid')),
  city text not null default '' check (length(city) <= 100),
  salary text not null default '' check (length(salary) <= 100),
  channel text not null check (channel in ('telegram','email','form')),
  destination text not null check (length(destination) between 1 and 500),
  deadline date not null default ((now() at time zone 'Asia/Almaty')::date + 30),
  state text not null default 'draft' check (state in ('draft','published','closed')),
  hidden boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  check (work_format = 'remote' or length(btrim(city)) > 0)
);

create table public.tn_vacancy_skills (
  vacancy_id uuid not null references public.tn_vacancies(id) on delete cascade,
  skill_id uuid not null references public.tn_skills(id),
  primary key (vacancy_id, skill_id)
);
create index tn_vacancy_skills_by_skill on public.tn_vacancy_skills(skill_id,vacancy_id);
create index tn_vacancies_board on public.tn_vacancies(published_at desc,deadline) where state='published' and not hidden;
create index tn_vacancies_employer on public.tn_vacancies(employer_id);
create index tn_vacancies_author on public.tn_vacancies(author_id);
create index tn_employers_logo on public.tn_employers(logo_id) where logo_id is not null;

alter table public.tn_employers enable row level security;
alter table public.tn_vacancies enable row level security;
alter table public.tn_vacancy_skills enable row level security;
revoke all on public.tn_employers, public.tn_vacancies, public.tn_vacancy_skills from public,anon,authenticated;

create function public.tn_approved_company(p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.tn_employers e join public.tn_accounts a on a.id=e.representative_id
                join auth.users u on u.id=a.id and u.email_confirmed_at is not null and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
                where a.id=p_user and (auth.uid() is null or auth.uid()=p_user) and a.role='company' and e.approval='approved');
$$;

-- Internal view: nobody can query it directly through PostgREST.
create view public.tn_vacancy_records as
select v.*,e.name as employer,e.logo_id,e.description as employer_description,e.website as employer_website,
       (v.state='published' and not v.hidden and v.deadline >= (now() at time zone 'Asia/Almaty')::date
        and (e.approval='approved' or a.role='university')) as live
from public.tn_vacancies v join public.tn_employers e on e.id=v.employer_id
join public.tn_accounts a on a.id=v.author_id;
revoke all on public.tn_vacancy_records from public,anon,authenticated;

create function public.tn_company_file_allowed(p_file uuid,p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.tn_employers e where e.logo_id=p_file and
    (exists(select 1 from public.tn_accounts a join auth.users u on u.id=a.id
            where a.id=p_user and u.email_confirmed_at is not null and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
            and (a.role='university' or e.representative_id=a.id))
      or exists(select 1 from public.tn_vacancy_records v where v.employer_id=e.id and v.live)));
$$;

create function public.tn_companies(p_mode text default 'list',p_status text default '',p_search text default '',
                                   p_page integer default 1,p_employer uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; r text := public.tn_role();
begin
  if not coalesce((p_mode='mine' and r='company') or (p_mode='list' and r='university'),false) then
    raise exception 'Нет доступа к профилям компаний.' using errcode='42501';
  end if;
  with filtered as (
    select e.id,e.name,e.description,e.website,e.contact,e.logo_id,e.approval,(e.representative_id is null) as partner
    from public.tn_employers e where (p_mode='list' or e.representative_id=auth.uid())
      and (p_employer is null or e.id=p_employer) and (coalesce(p_status,'')='' or
        (p_status='partner' and e.representative_id is null) or (e.representative_id is not null and e.approval=p_status))
      and strpos(lower(e.name),lower(left(coalesce(p_search,''),150)))>0
  ), page as (select * from filtered order by name,id limit 40 offset ((greatest(1,least(p_page,100000))-1)*40))
  select jsonb_build_object('total',(select count(*) from filtered),'items',coalesce((select jsonb_agg(to_jsonb(page) order by name,id) from page),'[]'::jsonb)) into result;
  return result;
end $$;

create function public.tn_save_employer(p_id uuid,p_data jsonb,p_partner boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  u uuid := auth.uid(); r text := public.tn_role(); v_id uuid := coalesce(p_id,gen_random_uuid());
  n text := btrim(coalesce(p_data->>'name','')); d text := btrim(coalesce(p_data->>'description',''));
  c text := btrim(coalesce(p_data->>'contact','')); w text := btrim(coalesce(p_data->>'website',''));
  logo uuid := nullif(p_data->>'logo_id','')::uuid; existing public.tn_employers%rowtype;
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
  if logo is not null and not exists(select 1 from public.tn_files f where f.id=logo and f.owner_id=u and f.kind='logo' and f.retired_at is null and f.mime_type in ('image/jpeg','image/png','image/webp') for share) then
    raise exception 'Выберите загруженное вами изображение.' using detail='logo';
  end if;
  if p_partner then
    insert into public.tn_employers(id,partner_created_by,name,description,contact,website,logo_id,approval)
      values(v_id,u,n,d,c,w,logo,'approved') on conflict(id) do nothing;
    if not exists(select 1 from public.tn_employers where id=v_id and partner_created_by=u) then raise exception 'Нет доступа к этой компании.' using errcode='42501'; end if;
  else
    select * into existing from public.tn_employers where representative_id=u;
    if existing.id is not null and p_id is not null and p_id<>existing.id then raise exception 'Нет доступа к этой компании.' using errcode='42501'; end if;
    insert into public.tn_employers(id,representative_id,name,description,contact,website,logo_id)
      values(coalesce(existing.id,v_id),u,n,d,c,w,logo)
      on conflict(representative_id) do update set name=excluded.name,description=excluded.description,contact=excluded.contact,
        website=excluded.website,logo_id=excluded.logo_id,
        approval=case when tn_employers.approval='rejected' then 'pending' else tn_employers.approval end
      returning id into v_id;
  end if;
  return v_id;
end $$;

create function public.tn_review_employer(p_id uuid,p_approval text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.tn_role() is distinct from 'university' then raise exception 'Решение принимает университет.' using errcode='42501'; end if;
  if p_approval is null or p_approval not in ('approved','rejected') then raise exception 'Выберите решение по заявке.'; end if;
  update public.tn_employers set approval=p_approval where id=p_id and representative_id is not null;
  if not found then raise exception 'Заявка не найдена.'; end if;
end $$;

create function public.tn_jobs(p_scope text default 'board',p_id uuid default null,p_query text default '',
  p_kind text default '',p_employment text default '',p_format text default '',p_skill text default '',
  p_sort text default 'new',p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare u uuid:=auth.uid(); r text:=public.tn_role(); result jsonb;
begin
  if p_scope is null or p_scope not in ('board','manage','detail') then raise exception 'Неизвестный раздел.'; end if;
  if p_scope='detail' and p_id is null then raise exception 'Укажите вакансию.'; end if;
  if p_scope='manage' and (r is null or r not in ('university','company')) then raise exception 'Нет доступа к управлению вакансиями.' using errcode='42501'; end if;
  with filtered as (
    select v.* from public.tn_vacancy_records v
    where (p_id is null or v.id=p_id) and case p_scope when 'board' then v.live
      when 'manage' then (r='university' or v.author_id=u)
      else (v.live or r='university' or (r='company' and v.author_id=u)) end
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
    select jsonb_agg((to_jsonb(page)-'author_id'-'ord')||jsonb_build_object(
      'can_edit',coalesce(r in ('university','company') and u=page.author_id,false),
      'skills',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',coalesce(s.name_ru,s.name)) order by coalesce(s.name_ru,s.name),s.id)
        from public.tn_vacancy_skills vs join public.tn_skills s on s.id=vs.skill_id where vs.vacancy_id=page.id),'[]'::jsonb)
    ) order by ord) from page),'[]'::jsonb)) into result;
  return result;
end $$;

create function public.tn_save_job(p_id uuid,p_data jsonb,p_skills uuid[],p_create boolean default false) returns uuid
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
  perform pg_advisory_xact_lock(hashtextextended(v_id::text,17));
  select * into old from public.tn_vacancies where id=v_id for update;
  if old.id is not null and old.author_id<>u then raise exception 'Можно редактировать только свои вакансии.' using errcode='42501'; end if;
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
    select id into emp from public.tn_employers where representative_id=u;
    if emp is null then raise exception 'Сначала заполните профиль компании.'; end if;
  else
    emp:=nullif(p_data->>'employer_id','')::uuid;
    if (emp is null) = (n='') then raise exception 'Выберите компанию или укажите название нового партнёра.' using detail='employer_id'; end if;
    if emp is null then
      if length(n)>150 then raise exception 'Сократите название партнёра до 150 символов.' using detail='new_employer'; end if;
      insert into public.tn_employers(partner_created_by,name,approval) values(u,n,'approved') returning id into emp;
    elsif not exists(select 1 from public.tn_employers where id=emp) then raise exception 'Компания не найдена.' using detail='employer_id'; end if;
  end if;
  ids:=public.tn_resolve_skills(coalesce(p_skills,'{}'::uuid[]));
  insert into public.tn_vacancies(id,employer_id,author_id,title,tasks,requirements,kind,employment,work_format,city,salary,channel,destination,deadline)
    values(v_id,emp,u,title_,tasks_,req,kind_,emp_type,fmt,city_,salary_,ch,dest,dt)
    on conflict(id) do update set employer_id=excluded.employer_id,title=excluded.title,tasks=excluded.tasks,requirements=excluded.requirements,
      kind=excluded.kind,employment=excluded.employment,work_format=excluded.work_format,city=excluded.city,salary=excluded.salary,
      channel=excluded.channel,destination=excluded.destination,deadline=excluded.deadline;
  delete from public.tn_vacancy_skills where vacancy_id=v_id;
  insert into public.tn_vacancy_skills(vacancy_id,skill_id) select v_id,unnest(ids);
  return v_id;
end $$;

create function public.tn_job_action(p_id uuid,p_action text,p_deadline date default null,p_original_deadline date default null) returns void
language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); r text:=public.tn_role(); v public.tn_vacancies%rowtype; today date:=(now() at time zone 'Asia/Almaty')::date;
begin
  if r is null or r not in ('university','company') then raise exception 'Нет доступа к вакансии.' using errcode='42501'; end if;
  select * into v from public.tn_vacancies where id=p_id for update;
  if v.id is null then raise exception 'Вакансия не найдена.'; end if;
  if p_action in ('hide','restore') and r='university' then
    update public.tn_vacancies set hidden=(p_action='hide') where id=p_id;
  elsif v.author_id<>u then raise exception 'Доступно только автору вакансии.' using errcode='42501';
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

revoke all on function public.tn_company_file_allowed(uuid,uuid),public.tn_approved_company(uuid),public.tn_companies(text,text,text,integer,uuid),
  public.tn_save_employer(uuid,jsonb,boolean),public.tn_review_employer(uuid,text),public.tn_jobs(text,uuid,text,text,text,text,text,text,integer),
  public.tn_save_job(uuid,jsonb,uuid[],boolean),public.tn_job_action(uuid,text,date,date) from public, anon, authenticated;
grant execute on function public.tn_company_file_allowed(uuid,uuid) to service_role;
grant execute on function public.tn_approved_company(uuid) to authenticated,service_role;
grant execute on function public.tn_companies(text,text,text,integer,uuid),public.tn_save_employer(uuid,jsonb,boolean),public.tn_review_employer(uuid,text),
  public.tn_save_job(uuid,jsonb,uuid[],boolean),public.tn_job_action(uuid,text,date,date) to authenticated;
grant execute on function public.tn_jobs(text,uuid,text,text,text,text,text,text,integer) to anon,authenticated;

create function public.tn_retire_company_logo() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.logo_id is not null and (tg_op='DELETE' or old.logo_id is distinct from new.logo_id) and
     not exists(select 1 from public.tn_employers e where e.logo_id=old.logo_id) then
    perform public.tn_retire_file(old.logo_id);
  end if;
  return null;
end $$;
revoke all on function public.tn_retire_company_logo() from public, anon, authenticated;
create trigger tn_retire_logo after update of logo_id or delete on public.tn_employers for each row execute function public.tn_retire_company_logo();
