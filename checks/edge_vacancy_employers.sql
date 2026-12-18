-- Local migrated Supabase. Every fixture belongs to this transaction.
begin;
do $test$
declare
  staff uuid:=gen_random_uuid(); company uuid:=gen_random_uuid(); student uuid:=gen_random_uuid();
  company_id uuid; partner_id uuid; job_id uuid:=gen_random_uuid(); saved uuid; chosen uuid;
  label text:='Үйлесім '||left(staff::text,8); options jsonb; failed_field text;
  job jsonb:=jsonb_build_object('title','Практикант','tasks','Участвовать в проектах','requirements','Русский',
    'kind','internship','employment','part','work_format','remote','channel','email','destination','qa@example.org','deadline',current_date+30);
begin
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
    (staff,staff||'@example.org',now(),'{"talant_staff":true}','{}'),
    (company,company||'@example.org',now(),'{}','{"talant_app":"talant","talant_role":"company"}'),
    (student,student||'@narxoz.kz',now(),'{}','{"talant_app":"talant","talant_role":"student"}');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',company::text,true);
  company_id:=public.tn_save_employer(null,jsonb_build_object('name',label,'description','О компании','contact','Отдел кадров'));
  begin perform public.tn_employer_options(label);raise exception 'Company directory';exception when insufficient_privilege then null;end;
  begin perform public.tn_persist_job(job_id,job,'{}',true);raise exception 'Exposed private command';exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claim.sub',student::text,true);
  begin perform public.tn_employer_options(label);raise exception 'Student directory';exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claim.sub',staff::text,true);
  options:=public.tn_employer_options(E' \t'||replace(upper(label),' ',chr(160)||'  ')||E'\n ');
  assert options @> '{"exact_count":1,"complete":true}';
  assert options->'rows'->0 @> jsonb_build_object('id',company_id,'exact',true,'partner',false,'approval','pending');
  assert not (options->'rows'->0 ?| array['contact','representative_id','partner_created_by']);
  saved:=public.tn_save_job(job_id,job||jsonb_build_object('new_employer','  '||replace(lower(label),' ','   ')||'  '),'{}',true);
  assert public.tn_jobs('detail',saved)->'items'->0->>'employer_id'=company_id::text;
  reset role;
  assert (select approval='pending' and representative_id=company from public.tn_employers where id=company_id);

  set local role authenticated;
  saved:=public.tn_save_job(null,job||jsonb_build_object('new_employer',label||'   Медиа'),'{}',true);
  partner_id:=(public.tn_jobs('detail',saved)->'items'->0->>'employer_id')::uuid;
  reset role;
  assert (select name=label||' Медиа' and representative_id is null and partner_created_by=staff
          from public.tn_employers where id=partner_id);
  insert into public.tn_employers(partner_created_by,name,approval)
    select staff,'А '||label||' '||i,'approved' from generate_series(1,45) i;
  set local role authenticated;
  options:=public.tn_employer_options(label);
  assert options @> '{"exact_count":1,"complete":true}';
  assert jsonb_array_length(options->'rows')=40 and options->'rows'->0->>'id'=company_id::text;
  reset role;
  -- Existing namesakes can belong to different organizations. Keep every row.
  insert into public.tn_employers(partner_created_by,name,approval)
    select staff,upper(label),'approved' from generate_series(1,40);
  set local role authenticated;
  options:=public.tn_employer_options(label);
  assert options @> '{"exact_count":41,"complete":true}';
  assert jsonb_array_length(options->'rows')=41 and options->'rows'->40->>'exact'='true';
  assert jsonb_array_length(public.tn_employer_options('')->'rows')=40;
  assert jsonb_array_length(public.tn_employer_options(left(label,-1))->'rows')=40;
  begin
    perform public.tn_save_job(null,job||jsonb_build_object('new_employer',label),'{}',true);
    raise exception 'Silently selected one of multiple exact employers';
  exception when invalid_parameter_value then
    get stacked diagnostics failed_field=pg_exception_detail;
    assert failed_field='employer_id';
  end;
  -- A lost create response stays idempotent if a namesake was added meanwhile.
  assert public.tn_save_job(job_id,job||jsonb_build_object('new_employer',label),'{}',true)=job_id;
  assert (public.tn_jobs('detail',job_id)->'items'->0->>'employer_id')::uuid=company_id;
  chosen:=(options->'rows'->40->>'id')::uuid;
  saved:=public.tn_save_job(null,job||jsonb_build_object('employer_id',chosen,'new_employer',label),'{}',true);
  assert (public.tn_jobs('detail',saved)->'items'->0->>'employer_id')::uuid=chosen;
  -- Company callers cannot claim an arbitrary employer regardless of these fields.
  perform set_config('request.jwt.claim.sub',company::text,true);
  begin
    perform public.tn_save_job(null,job||jsonb_build_object('employer_id',partner_id,'new_employer',label),'{}',true);
    raise exception 'Saved a stale job form for a different company';
  exception when insufficient_privilege then null; end;
  saved:=public.tn_save_job(null,job||jsonb_build_object('employer_id',company_id,'new_employer',label),'{}',true);
  assert (public.tn_jobs('detail',saved)->'items'->0->>'employer_id')::uuid=company_id;
  reset role;
  set local role anon;
  begin perform public.tn_employer_options(label);raise exception 'Anonymous directory';exception when insufficient_privilege then null;end;
end $test$;
rollback;
