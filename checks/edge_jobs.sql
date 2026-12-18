-- Run with psql -v ON_ERROR_STOP=1 -f checks/edge_jobs.sql against a local migrated Supabase.
-- Auth fixtures, files and vacancies created here are rolled back together.
begin;
do $test$
declare
  staff uuid:=gen_random_uuid(); company uuid:=gen_random_uuid(); other_company uuid:=gen_random_uuid();
  id uuid:=gen_random_uuid(); pending_id uuid:=gen_random_uuid(); logo uuid:=gen_random_uuid(); skill uuid:=gen_random_uuid();
  e uuid; partner uuid:=gen_random_uuid(); partner_job uuid:=gen_random_uuid(); profile jsonb;
  d jsonb:=jsonb_build_object('title','Инженер QA','tasks','Проверять продукт','requirements','Опыт в тестировании','kind','job',
    'employment','full','work_format','office','city','Алматы','salary','150 000 ₸','channel','telegram','destination','@talantqa','deadline',current_date+30);
  sections jsonb:=jsonb_build_object('intro','Работа с авторами','company_about','Команда приложения',
    'conditions',E'Планируется шестидневная неделя.\nДоступны бонусы.','application_notes','Анкета на английском, 10 минут.');
  section_names text[]:=array['intro','company_about','conditions','application_notes'];
  partner_data jsonb; field_name text; field_limit integer; error_field text; result jsonb;
begin
  insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
    values(staff,staff||'@test.invalid',now(),'{"talant_staff":true}','{}'),
    (company,company||'@test.invalid',now(),'{}','{"talant_app":"talant","talant_role":"company"}'),
    (other_company,other_company||'@test.invalid',now(),'{}','{"talant_app":"talant","talant_role":"company"}');
  insert into public.tn_files(id,owner_id,kind,display_name,mime_type,size_bytes) values(logo,company,'logo','company.webp','image/webp',180);
  insert into public.tn_skills(id,name,name_ru,aliases) values(skill,skill::text,'Автотесты',array[skill||'-alias']);
  profile:=jsonb_build_object('name','Партнёр QA','description','Университетская практика','contact','Иван, отдел практики','logo_id',logo);
  perform set_config('request.jwt.claim.sub',company::text,true);
  set local role authenticated;
  e:=public.tn_save_employer(null,profile);
  assert not public.tn_approved_company(company);
  assert (public.tn_companies('mine')->'items'->0->>'approval')='pending';
  perform public.tn_save_job(id,d,array[skill],true);
  perform public.tn_save_job(id,d,array[skill],true);
  assert (public.tn_jobs('detail',id)->'items'->0) @> '{"intro":"","company_about":"","conditions":"","application_notes":""}';
  assert (public.tn_jobs('manage',id)->>'total')::int=1;
  assert (public.tn_jobs('board',id)->>'total')::int=0;
  begin perform public.tn_job_action(id,'publish');raise exception 'Pending company published';exception when insufficient_privilege then null;end;
  begin perform public.tn_review_employer(e,'approved');raise exception 'Self-approved company';exception when insufficient_privilege then null;end;
  begin update public.tn_vacancies set hidden=false where false;raise exception 'Direct vacancy write';exception when insufficient_privilege then null;end;
  begin perform public.tn_company_file_allowed(logo,null);raise exception 'Direct file ACL call';exception when insufficient_privilege then null;end;
  reset role;
  assert not public.tn_company_file_allowed(logo,null);
  perform set_config('request.jwt.claim.sub',staff::text,true);
  set local role authenticated;
  perform public.tn_review_employer(e,'approved');
  perform public.tn_save_employer(partner,profile-'logo_id',true);
  assert (public.tn_companies('list','partner','',1,partner)->>'total')::int=1;
  partner_data:=d||jsonb_build_object('employer_id',partner,'channel','form','destination','https://example.org/apply');
  perform public.tn_save_job(partner_job,partner_data||sections,array[skill],true);
  perform public.tn_save_job(partner_job,partner_data||'{"intro":"Повтор создания"}'::jsonb,array[skill],true);
  result:=public.tn_jobs('detail',partner_job)->'items'->0;
  assert result @> (partner_data||sections) and result->>'employer_description'=profile->>'description';
  assert result->'skills'->0->>'id'=skill::text;
  perform public.tn_save_job(partner_job,partner_data||sections,array[skill],false,
    partner_data||sections||jsonb_build_object('skills',array[skill]));
  begin
    perform public.tn_save_job(partner_job,partner_data||'{"title":"Старая форма"}',array[skill],false,
      partner_data||sections||'{"skills":[]}');
    raise exception 'Stale vacancy editor erased skills';
  exception when sqlstate 'PT409' then null;
  end;
  assert not ((public.tn_jobs('manage',partner_job)->'items'->0) ?| section_names);
  perform public.tn_save_job(partner_job,partner_data,array[skill]);
  assert (public.tn_jobs('detail',partner_job)->'items'->0) @> sections;
  perform public.tn_save_job(partner_job,partner_data||'{"company_about":null,"conditions":"  "}'::jsonb,array[skill]);
  result:=public.tn_jobs('detail',partner_job)->'items'->0;
  assert result @> (sections||'{"company_about":"","conditions":""}'::jsonb);
  assert result->>'employer_description'=profile->>'description';
  for field_name,field_limit in select * from (values ('intro',1200),('company_about',2000),('conditions',4000),('application_notes',2000)) limits(key,n) loop
    perform public.tn_save_job(partner_job,partner_data||jsonb_build_object(field_name,repeat('я',field_limit)),array[skill]);
    begin
      perform public.tn_save_job(partner_job,partner_data||jsonb_build_object(field_name,repeat('я',field_limit+1)),array[skill]);
      raise exception 'Accepted oversized section %', field_name;
    exception when invalid_parameter_value then
      get stacked diagnostics error_field=pg_exception_detail;
      assert error_field=field_name;
    end;
    assert char_length(public.tn_jobs('detail',partner_job)->'items'->0->>field_name)=field_limit;
  end loop;
  begin
    perform public.tn_save_job(partner_job,partner_data||'{"intro":[]}'::jsonb,array[skill]);
    raise exception 'Accepted invalid section type';
  exception when invalid_parameter_value then
    get stacked diagnostics error_field=pg_exception_detail;
    assert error_field='intro';
  end;
  perform public.tn_save_job(partner_job,partner_data||sections,array[skill]);
  reset role;
  perform set_config('request.jwt.claim.sub','',true);set local role anon;
  assert (public.tn_jobs('detail',partner_job)->>'total')::int=0;
  reset role;
  perform set_config('request.jwt.claim.sub',staff::text,true);set local role authenticated;
  perform public.tn_job_action(partner_job,'publish');
  reset role;
  perform set_config('request.jwt.claim.sub',company::text,true);set local role authenticated;
  perform public.tn_job_action(id,'publish');
  assert public.tn_approved_company(company);
  assert (public.tn_jobs('board',id,p_skill=>skill||'-alias')->>'total')::int=1;
  assert (public.tn_jobs('board',id,p_kind=>'internship')->>'total')::int=0;
  reset role;
  assert public.tn_company_file_allowed(logo,null);
  perform set_config('request.jwt.claim.sub','',true);set local role anon;
  result:=public.tn_jobs('detail',id)->'items'->0;
  assert result->>'destination'='https://t.me/talantqa';
  assert not (result ?| array['contact','author_id','representative_id']);
  assert result->'skills'->0->>'name'='Автотесты';
  assert (public.tn_jobs('detail',partner_job)->'items'->0) @> sections;
  assert not ((public.tn_jobs('board',partner_job)->'items'->0) ?| section_names);
  begin perform public.tn_companies('list');raise exception 'Public company contacts';exception when insufficient_privilege then null;end;
  reset role;
  perform set_config('request.jwt.claim.sub',other_company::text,true);set local role authenticated;
  begin perform public.tn_save_job(id,d,'{}',false);raise exception 'Edited foreign job';exception when insufficient_privilege then null;end;
  begin perform public.tn_job_action(id,'close');raise exception 'Closed foreign job';exception when insufficient_privilege then null;end;
  begin perform public.tn_save_employer(null,profile);raise exception 'Used foreign logo';exception when raise_exception then if sqlerrm='Used foreign logo' then raise;end if;end;
  reset role;
  perform set_config('request.jwt.claim.sub',staff::text,true);set local role authenticated;
  perform public.tn_job_action(id,'hide');
  reset role;
  assert not public.tn_company_file_allowed(logo,null);
  perform set_config('request.jwt.claim.sub',company::text,true);set local role authenticated;
  perform public.tn_save_job(id,d||jsonb_build_object('hidden',false,'state','published','channel','email','destination','talant@narxoz.kz'),array[skill]);
  assert (public.tn_jobs('board',id)->>'total')::int=0;
  begin perform public.tn_job_action(id,'restore');raise exception 'Company unhid job';exception when insufficient_privilege then null;end;
  begin perform public.tn_job_action(id,'publish');raise exception 'Company republished hidden job';exception when insufficient_privilege then null;end;
  reset role;
  perform set_config('request.jwt.claim.sub',staff::text,true);set local role authenticated;
  perform public.tn_job_action(id,'restore');
  reset role;
  perform set_config('request.jwt.claim.sub',company::text,true);set local role authenticated;
  assert (public.tn_jobs('board',id)->'items'->0->>'channel')='email';
  perform public.tn_save_job(id,d||jsonb_build_object('deadline',current_date-1),array[skill]);
  assert (public.tn_jobs('board',id)->>'total')::int=0;
  perform public.tn_job_action(id,'extend',current_date+40);
  assert (public.tn_jobs('board',id)->>'total')::int=1;
  perform public.tn_job_action(id,'close');
  assert (public.tn_jobs('board',id)->>'total')::int=0;
  perform public.tn_save_employer(e,profile-'logo_id');
  reset role;
  assert (select retired_at is not null from public.tn_files f where f.id=logo);
end $test$;
rollback;
