-- New editors include the fields originally displayed. Keep the four-argument
-- command available to older clients, creation flows and trusted integrations.
create function public.tn_save_job(p_id uuid,p_data jsonb,p_skills uuid[],p_create boolean,p_original jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  user_id uuid := auth.uid(); role_ text := public.tn_role(); employer uuid;
  job public.tn_vacancies%rowtype; skill_ids jsonb;
begin
  if p_create or jsonb_typeof(p_original) is distinct from 'object' then
    raise exception 'Откройте вакансию для редактирования.' using errcode='22023';
  end if;
  if role_='company' then employer:=public.tn_lock_company_member(user_id); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,17));
  select * into job from public.tn_vacancies where id=p_id for update;
  if not found or not public.tn_job_editable(role_,user_id,employer,job.author_id,job.employer_id) then
    raise exception 'Нет доступа к редактированию вакансии.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(skill_id order by skill_id),'[]'::jsonb) into skill_ids
    from public.tn_vacancy_skills where vacancy_id=p_id;
  if not (to_jsonb(job) @> (p_original-'skills')) or skill_ids is distinct from p_original->'skills' then
    raise exception 'Вакансия изменилась после открытия. Ваши правки остались в форме. Сверьте их с актуальной версией в новой вкладке.'
      using errcode='PT409',detail='vacancy_changed';
  end if;
  return public.tn_save_job(p_id,p_data,p_skills,false);
end $$;
revoke all on function public.tn_save_job(uuid,jsonb,uuid[],boolean,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tn_save_job(uuid,jsonb,uuid[],boolean,jsonb) to authenticated;
