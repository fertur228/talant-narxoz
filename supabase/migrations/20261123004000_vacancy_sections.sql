-- Detail sections belong to each opening, even when several share an employer.
alter table public.tn_vacancies
  add column intro text not null default '' check (char_length(intro) <= 1200),
  add column company_about text not null default '' check (char_length(company_about) <= 2000),
  add column conditions text not null default '' check (char_length(conditions) <= 4000),
  add column application_notes text not null default '' check (char_length(application_notes) <= 2000);

-- Keep an omitted section on edits from clients predating this migration.
-- An explicitly empty or null field clears it.
create function public.tn_job_section(p_data jsonb, p_name text, p_previous text, p_limit integer)
returns text language plpgsql immutable set search_path='' as $$
declare value text;
begin
  if not p_data ? p_name then return coalesce(p_previous, ''); end if;
  if jsonb_typeof(p_data->p_name) not in ('string','null') then
    raise exception 'Введите текст раздела.' using errcode='22023', detail=p_name;
  end if;
  value := btrim(coalesce(p_data->>p_name, ''), E' \t\n\r');
  if char_length(value) > p_limit then
    raise exception 'Сократите текст до % символов.', p_limit using errcode='22023', detail=p_name;
  end if;
  return value;
end $$;

revoke all on function public.tn_job_section(jsonb,text,text,integer) from public,anon,authenticated;

-- tn_vacancy_records retains its existing board projection. Read long vacancy
-- sections only after authorization and pagination, when opening a single role.
create or replace function public.tn_jobs(p_scope text default 'board',p_id uuid default null,p_query text default '',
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
    select jsonb_agg((to_jsonb(page)-'author_id'-'ord') ||
      case when p_scope='detail' then (
        select jsonb_build_object('intro', v.intro, 'company_about', v.company_about,
                                  'conditions', v.conditions, 'application_notes', v.application_notes)
        from public.tn_vacancies v where v.id=page.id
      ) else '{}'::jsonb end || jsonb_build_object(
      'can_edit',coalesce(r in ('university','company') and u=page.author_id,false),
      'skills',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',coalesce(s.name_ru,s.name)) order by coalesce(s.name_ru,s.name),s.id)
        from public.tn_vacancy_skills vs join public.tn_skills s on s.id=vs.skill_id where vs.vacancy_id=page.id),'[]'::jsonb)
    ) order by ord) from page),'[]'::jsonb)) into result;
  return result;
end $$;

create or replace function public.tn_save_job(p_id uuid,p_data jsonb,p_skills uuid[],p_create boolean default false) returns uuid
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
