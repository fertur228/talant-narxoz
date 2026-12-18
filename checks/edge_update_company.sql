-- Existing university publication and multiple employer profiles. No durable changes.
begin;
do $test$
declare
  staff uuid:=gen_random_uuid(); rep uuid:=gen_random_uuid(); student uuid:=gen_random_uuid(); org uuid; sparse uuid;
  staff_logo uuid:=gen_random_uuid(); rep_logo uuid:=gen_random_uuid(); foreign_logo uuid:=gen_random_uuid();
  wrong_kind uuid:=gen_random_uuid(); retired uuid:=gen_random_uuid(); active_job uuid:=gen_random_uuid(); override_job uuid:=gen_random_uuid();
  in_team jsonb; result jsonb; patch jsonb; err_field text;
  job jsonb:=jsonb_build_object('title','Практикант','tasks','Учиться','requirements','Пунктуальность','kind','internship','employment','part',
    'work_format','remote','channel','telegram','destination','@testing','deadline',current_date+30);
begin
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
    (staff,staff||'@example.org',now(),'{"talant_staff":true}','{}'),
    (rep,rep||'@example.org',now(),'{}','{"talant_app":"talant","talant_role":"company"}'),
    (student,student||'@narxoz.kz',now(),'{}','{"talant_app":"talant","talant_role":"student"}');
  insert into public.tn_files(id,owner_id,kind,display_name,mime_type,size_bytes) values
    (staff_logo,staff,'logo','Новый.png','image/png',123),(rep_logo,rep,'logo','Текущий.png','image/png',123),
    (foreign_logo,rep,'logo','Другой.png','image/png',123),(wrong_kind,staff,'portfolio','PDF','application/pdf',123),
    (retired,staff,'logo','Удалён.png','image/png',123);
  update public.tn_files set retired_at=now() where id=retired;
  set local role authenticated;perform set_config('request.jwt.claim.sub',rep::text,true);
  org:=public.tn_save_employer(null,jsonb_build_object('name','Исходное','description','Общее описание','contact','Иван','website','https://before.example.org','logo_id',rep_logo));
  begin perform public.tn_update_company(org,'{"name":"Чужая операция"}');raise exception 'Company used staff endpoint';exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claim.sub',student::text,true);
  begin perform public.tn_update_company(org,'{}');raise exception 'Student used staff endpoint';exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claim.sub',staff::text,true);
  perform public.tn_review_employer(org,'rejected');
  in_team:=public.tn_company_team(org);
  perform public.tn_save_job(active_job,job||jsonb_build_object('employer_id',org),'{}',true);
  perform public.tn_save_job(override_job,job||jsonb_build_object('employer_id',org,'company_about','Описание отдельной вакансии'),'{}',true);
  perform public.tn_job_action(active_job,'publish');
  perform public.tn_update_company(org,jsonb_build_object('name','Новое имя','logo_id',rep_logo,'approval','approved','representative_id',staff));
  result:=public.tn_companies('list','','',1,org)->'items'->0;
  assert result @> jsonb_build_object('name','Новое имя','description','Общее описание','contact','Иван','website','https://before.example.org','logo_id',rep_logo,'approval','rejected','partner',false);
  assert public.tn_company_team(org)=in_team;
  perform public.tn_update_company(org,'{"description":"Обновлённое описание","contact":null,"website":"https://example.org/info?q=42"}');
  result:=public.tn_jobs('detail',active_job)->'items'->0;
  assert result @> '{"employer":"Новое имя","employer_description":"Обновлённое описание","employer_website":"https://example.org/info?q=42","company_about":"","state":"published","live":true}';
  assert (public.tn_jobs('detail',override_job)->'items'->0) @> '{"company_about":"Описание отдельной вакансии","employer_description":"Обновлённое описание"}';
  for patch in select * from (values
     ('{"name":""}'::jsonb),(jsonb_build_object('name',repeat('а',151))),(jsonb_build_object('description',repeat('а',2001))),
     (jsonb_build_object('contact',repeat('а',251))),('{"website":"https://user:pass@example.org"}'),('{"website":"javascript:alert(1)"}'),
     ('{"website":"https://"}'),('{"website":"https://#foo"}'),(jsonb_build_object('website','https://example.org/'||repeat('a',501))),
     (jsonb_build_object('logo_id',foreign_logo)),(jsonb_build_object('logo_id',wrong_kind)),(jsonb_build_object('logo_id',retired)),('{"logo_id":"bad"}')
  ) cases(value) loop
    begin
      perform public.tn_update_company(org,patch);raise exception 'Invalid patch accepted';
    exception when invalid_parameter_value then
      get stacked diagnostics err_field=pg_exception_detail;
      assert err_field=case when patch?'logo_id' then 'logo' else (select jsonb_object_keys(patch)) end;
    end;
  end loop;
  perform public.tn_update_company(org,jsonb_build_object('logo_id',staff_logo));
  assert public.tn_jobs('detail',active_job)->'items'->0->>'logo_id'=staff_logo::text;
  perform public.tn_update_company(org,'{"logo_id":null,"website":""}');
  result:=public.tn_companies('list','','',1,org)->'items'->0;
  assert result @> '{"logo_id":null,"contact":"","website":"","description":"Обновлённое описание","approval":"rejected"}';
  perform public.tn_save_job(null,job||jsonb_build_object('new_employer','Лаборатория '||staff),'{}',true);
  sparse:=(public.tn_employer_options('Лаборатория '||staff)->'rows'->0->>'id')::uuid;
  assert public.tn_update_company(sparse,'{"name":"Лаборатория практики"}')=sparse;
  assert (public.tn_companies('list','','',1,sparse)->'items'->0) @> '{"name":"Лаборатория практики","description":"","contact":"","partner":true,"approval":"approved"}';
  begin perform public.tn_update_company(gen_random_uuid(),'{"name":"Не создавать"}');raise exception 'Unexpected employer created';exception when no_data_found then null;end;
  reset role;
  assert (select author_id=staff and employer_id=org and state='published' from public.tn_vacancies where id=active_job);
  assert (select representative_id=rep and partner_created_by is null from public.tn_employers where id=org);
  assert (select retired_at is not null from public.tn_files where id=rep_logo);
  assert (select retired_at is not null from public.tn_files where id=staff_logo);
  set local role anon;
  begin perform public.tn_update_company(org,'{}');raise exception 'Public staff endpoint';exception when insufficient_privilege then null;end;
end $test$;
rollback;
