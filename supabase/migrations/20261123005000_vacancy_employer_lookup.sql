-- Employer names are not unique: campus partners and registered companies can
-- legitimately share one. Only an exact normalized name can select a company.
create index tn_employers_normalized_name on public.tn_employers (lower(public.tn_clean_label(name)));

create function public.tn_employer_options(p_query text) returns jsonb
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
    select id, name, website, description, logo_id, approval, representative_id is null as partner,
           term<>'' and lower(public.tn_clean_label(name))=term as exact
    from public.tn_employers
    where term='' or strpos(lower(public.tn_clean_label(name)),term)>0
    -- Always include every namesake so even the last one can be selected.
    -- Partial and empty queries fill only the remaining places in the usual list.
    order by exact desc, name, id limit greatest(40,exact_count)
  ) page;
  return jsonb_build_object('rows',options,'exact_count',exact_count,'complete',true);
end $$;

-- The existing command continues to enforce its owner, skill, lifecycle and
-- form rules. Its name-only insert runs while holding the normalized name lock.
alter function public.tn_save_job(uuid,jsonb,uuid[],boolean) rename to tn_persist_job;
revoke all on function public.tn_persist_job(uuid,jsonb,uuid[],boolean) from public,anon,authenticated,service_role;

create function public.tn_save_job(p_id uuid,p_data jsonb,p_skills uuid[],p_create boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  job_id uuid := coalesce(p_id,gen_random_uuid());
  name_ text; key_ text; matches uuid[]; owner_ uuid;
begin
  if public.tn_role()='university' then
    if nullif(p_data->>'employer_id','') is not null then
      p_data := p_data-'new_employer';
    else
      name_ := public.tn_clean_label(p_data->>'new_employer');
      p_data := p_data || jsonb_build_object('new_employer',name_);
      if length(name_) between 1 and 150 then
        -- Lock order matches the underlying command. Idempotent retries and
        -- unauthorized edits always take its usual early-exit path.
        perform pg_advisory_xact_lock(hashtextextended(job_id::text,17));
        select author_id into owner_ from public.tn_vacancies where id=job_id;
        if (coalesce(p_create,false) and owner_ is null)
           or (not coalesce(p_create,false) and owner_=auth.uid()) then
          key_ := lower(name_);
          perform pg_advisory_xact_lock(hashtextextended(key_,27));
          select array_agg(candidate.id) into matches from (
            select id from public.tn_employers where lower(public.tn_clean_label(name))=key_ limit 2
          ) candidate;
          if cardinality(matches)>1 then
            raise exception 'Есть несколько работодателей с таким названием. Выберите нужную компанию из списка.'
              using errcode='22023', detail='employer_id';
          elsif cardinality(matches)=1 then
            p_data := (p_data-'new_employer') || jsonb_build_object('employer_id',matches[1]);
          end if;
        end if;
      end if;
    end if;
  end if;
  return public.tn_persist_job(job_id,p_data,p_skills,p_create);
end $$;

revoke all on function public.tn_employer_options(text),public.tn_save_job(uuid,jsonb,uuid[],boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.tn_employer_options(text),public.tn_save_job(uuid,jsonb,uuid[],boolean) to authenticated;
