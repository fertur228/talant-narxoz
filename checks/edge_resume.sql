-- Run in a migrated local Supabase database with psql -v ON_ERROR_STOP=1.
begin;
create function pg_temp.expect(value boolean, label text) returns void language plpgsql as $$
begin if value is not true then raise exception 'Resume import: %', label; end if; end $$;
create function pg_temp.rejected(statement text, state text) returns void language plpgsql as $$
begin
    begin execute statement; exception when others then
        if sqlstate = state then return; end if;
        raise;
    end;
    raise exception 'Expected rejection: %', statement;
end $$;
select gen_random_uuid() as owner, gen_random_uuid() as other, gen_random_uuid() as company,
    gen_random_uuid() as project, gen_random_uuid() as existing, gen_random_uuid() as manual,
    gen_random_uuid() as translated, 'resume-fresh-'||gen_random_uuid() as fresh \gset
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values
    (:'owner',:'owner'||'@narxoz.kz',now(),'{"talant_app":"talant","talant_role":"student"}','{}'),
    (:'other',:'other'||'@narxoz.kz',now(),'{"talant_app":"talant","talant_role":"student"}','{}'),
    (:'company',:'company'||'@example.org',now(),'{"talant_app":"talant","talant_role":"company"}','{}');
insert into public.tn_students(id,full_name,course,github) values
    (:'owner','Импорт',1,'https://github.com/original'),(:'other','Другой',1,'');
insert into public.tn_skills(id,name,name_ru,aliases) values
    (:'existing','from-entry-'||:'existing',null,'{}'),
    (:'manual','manual-'||:'manual',null,'{}'),
    (:'translated','canonical-'||:'translated','перевод-'||:'translated',array['alias-'||:'translated']);
insert into public.tn_entries(id,student_id,kind,title,status) values (:'project',:'owner','project','Резюме','done');
insert into public.tn_entry_skills(entry_id,skill_id) values (:'project',:'existing');
insert into public.tn_student_skills(student_id,skill_id) values (:'owner',:'manual');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
select pg_temp.expect(public.tn_resume_skill_dictionary() @> jsonb_build_array(jsonb_build_array('canonical-'||:'translated','перевод-'||:'translated','alias-'||:'translated')),'dictionary canonical, localization and aliases');
select jsonb_build_object('skills',array['from-entry-'||:'existing','manual-'||:'manual','alias-'||:'translated',:'fresh'],
    'contacts',jsonb_build_object('github','https://github.com/other','linkedin','https://www.linkedin.com/in/resume/','telegram','https://t.me/resume')) as selection \gset
select public.tn_import_resume(:'selection') as result \gset
select pg_temp.expect(jsonb_array_length(:'result'::jsonb->'added_skills') = 2 and
    jsonb_array_length(:'result'::jsonb->'skipped_skills') = 2 and
    (:'result'::jsonb->'added_contacts') @> '["linkedin","telegram"]' and
    (:'result'::jsonb->'skipped_contacts') = '["github"]','selective additions');
select pg_temp.expect(public.tn_resume_import_state()#>>'{contacts,github}' = 'https://github.com/original'
    and public.tn_resume_import_state()->'skills' @> jsonb_build_array('canonical-'||:'translated','перевод-'||:'translated',:'fresh','from-entry-'||:'existing','manual-'||:'manual'),'non-destructive effective state');
select public.tn_import_resume(:'selection') as repeated \gset
select pg_temp.expect(:'repeated'::jsonb->'added_skills' = '[]' and :'repeated'::jsonb->'added_contacts' = '[]','idempotent retry');
select pg_temp.expect(public.tn_resume_import_state()->'contacts' @> '{"phone":"","contact_email":""}', 'no unselected phone or auth email');
select pg_temp.rejected('select public.tn_import_resume(''{"contacts":{"phone":"123456","contact_email":"first@example.org"}}'')','22023');
select pg_temp.rejected('select public.tn_import_resume(''{"contacts":{"phone":"+7 701 123-45-67","contact_email":"bad-address"}}'')','22023');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"","contact_email":""}','invalid contact bundles are atomic');
select pg_temp.expect(public.tn_import_resume('{"contacts":{"phone":"+7 (701) 123-45-67"}}')->'added_contacts'='["phone"]','selected phone only');
select public.tn_update_profile_section('contacts','{"phone":"+995 555 123456"}');
select public.tn_import_resume('{"contacts":{"phone":"+7 (701) 123-45-67","contact_email":"Jobs+cv@example.org"}}') as imported_contacts \gset
select pg_temp.expect(:'imported_contacts'::jsonb @> '{"added_contacts":["contact_email"],"skipped_contacts":["phone"]}','intervening profile edit wins');
select pg_temp.expect(public.tn_resume_import_state()->'contacts' @> '{"phone":"+995 555 123456","contact_email":"Jobs+cv@example.org"}','resume state reflects storage');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"+995 555 123456","contact_email":"Jobs+cv@example.org"}','profile endpoint reflects storage');
select pg_temp.rejected('select public.tn_import_resume(''{"skills":["x"],"contacts":{"github":"https://wrong.example/user"}}'')','22023');
select pg_temp.rejected('select public.tn_import_resume(''{"skills":["x"],"user_id":"another"}'')','22023');
select pg_temp.rejected('select public.tn_import_resume(''{"contacts":{"github":null}}'')','22023');
select pg_temp.rejected('select public.tn_import_resume(''{"skills":[null]}'')','22023');
select pg_temp.rejected('select public.tn_import_resume(''{}'')','22023');
select pg_temp.rejected(format('select public.tn_import_resume(%L)',jsonb_build_object('skills',array[:'fresh'||'-rollback',''])),'22023');
select set_config('request.jwt.claim.sub',:'other',true);
select pg_temp.expect(public.tn_resume_import_state() = '{"bio":"","skills":[],"contacts":{"linkedin":"","telegram":"","github":"","phone":"","contact_email":""}}','second student isolated');
select set_config('request.jwt.claim.sub',:'company',true);
select pg_temp.rejected('select public.tn_import_resume(''{"skills":["x"]}'')','42501');
select pg_temp.rejected('select public.tn_resume_import_state()','42501');
select pg_temp.rejected('select public.tn_resume_skill_dictionary()','42501');
set local role anon;
select pg_temp.rejected('select public.tn_import_resume(''{"skills":["x"]}'')','42501');
select pg_temp.rejected('select public.tn_resume_import_state()','42501');
reset role;
select pg_temp.expect(not exists(select from public.tn_student_skills where student_id=:'owner' and skill_id=:'existing'),'entry-only provenance preserved');
select pg_temp.expect(not exists(select from public.tn_skills where name=:'fresh'||'-rollback'),'rollback after invalid skill');

select gen_random_uuid() as request_id \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
select jsonb_build_object('kind','project','title','Новое приложение','status','active',
    'description','Мой вклад','started_on','2025-08','ended_on','2026-01','external_url','https://example.org/project',
    'skills',array['alias-'||:'translated','canonical-'||:'translated']) as review \gset
select public.tn_import_resume_entry(:'review',:'request_id') as saved_project \gset
select pg_temp.expect(:'saved_project'::jsonb @> '{"kind":"project","created":true}','created one project');
-- Reload the import after an ordinary portfolio edit. Never revert the edit.
select public.tn_save_entry((:'saved_project'::jsonb->>'id')::uuid,'project',
    '{"title":"Отредактированная запись","status":"done"}',array[:'translated'::uuid]);
select pg_temp.expect(
    public.tn_import_resume_entry(:'review',:'request_id') = (:'saved_project'::jsonb || '{"created":false}'),
    'lost response returns previous receipt');
select pg_temp.rejected(format('select public.tn_import_resume_entry(%L, %L)',
    '{"kind":"certificate","title":"Другой тип","issuer":"Организация"}',:'request_id'),'22023');
select public.tn_import_resume_entry(jsonb_build_object('kind','certificate','title','Сертификат',
    'issuer','Университет','issued_on','2026-02-21','expires_on','2028-03','skills',array['alias-'||:'translated']),gen_random_uuid())
    as saved_cert \gset
select pg_temp.expect(:'saved_cert'::jsonb @> '{"kind":"certificate","created":true}'
    and (:'saved_project'::jsonb->>'id') <> (:'saved_cert'::jsonb->>'id'),'separate certificate');
select pg_temp.rejected('select public.tn_import_resume_entry(''{"kind":"certificate","title":"Проверка"}'',gen_random_uuid())','22023');
select pg_temp.rejected('select public.tn_import_resume_entry(''{"kind":"certificate","title":"Дата","issuer":"Курс","issued_on":"2025-02-31"}'',gen_random_uuid())','22023');
select pg_temp.rejected('select public.tn_import_resume_entry(''{"kind":"project","title":" ","status":"done"}'',gen_random_uuid())','22023');
select pg_temp.rejected('select public.tn_import_resume_entry(''{"kind":"project","title":"Проект","status":"done","external_url":"javascript:void(0)"}'',gen_random_uuid())','22023');
select pg_temp.rejected('select public.tn_import_resume_entry(''{"kind":"project","title":"Проект","status":"active","file_id":"somebody-elses-file"}'',gen_random_uuid())','22023');
select pg_temp.rejected(format('select public.tn_import_resume_entry(%L,gen_random_uuid())',
    :'review'::jsonb || jsonb_build_object('skills',array[:'fresh'||'-entry-rollback',''])),'22023');
select set_config('request.jwt.claim.sub',:'company',true);
select pg_temp.rejected(format('select public.tn_import_resume_entry(%L,%L)',:'review',:'request_id'),'42501');
select set_config('request.jwt.claim.sub',:'other',true);
select public.tn_import_resume_entry(:'review',:'request_id') as other_project \gset
select pg_temp.expect(:'other_project'::jsonb @> '{"created":true}' and
    (:'other_project'::jsonb->>'id') <> (:'saved_project'::jsonb->>'id'),'request keys are owner-scoped');
set local role anon;
select pg_temp.rejected(format('select public.tn_import_resume_entry(%L,%L)',:'review',:'request_id'),'42501');
reset role;
select pg_temp.expect((select title='Отредактированная запись' and status='done' and started_on='2025-08-01' and ended_on='2026-01-01'
    from public.tn_entries where id=(:'saved_project'::jsonb->>'id')::uuid),'retry preserved updated data');
select pg_temp.expect((select issuer='Университет' and issued_on='2026-02-21' and expires_on='2028-03-01'
    from public.tn_entries where id=(:'saved_cert'::jsonb->>'id')::uuid),'reviewed certificate fields');
select pg_temp.expect((select count(*)=1 from public.tn_entry_skills
    where entry_id=(:'saved_cert'::jsonb->>'id')::uuid and skill_id=:'translated'),'linked certificate skill');
select pg_temp.expect(not exists(select from public.tn_skills where name=:'fresh'||'-entry-rollback'),'entry validation rolled back skill');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
select pg_temp.expect(public.tn_import_resume_bio(' Своё описание ', '') = '{"kind":"about","bio":"Своё описание"}', 'initial bio');
select pg_temp.expect(public.tn_import_resume_bio('Своё описание', '') = '{"kind":"about","bio":"Своё описание"}','bio retry');
select pg_temp.rejected('select public.tn_import_resume_bio(''Чужая правка'','''')','PT409');
select pg_temp.expect(public.tn_resume_import_state()->>'bio' = 'Своё описание','conflict kept bio');
select pg_temp.expect(public.tn_import_resume_bio('Новая версия','Своё описание')->>'bio' = 'Новая версия','confirmed replacement');
select pg_temp.rejected('select public.tn_import_resume_bio(repeat(''x'',301),'''')','22023');
select pg_temp.rejected('select public.tn_import_resume_bio(''  '',''Новая версия'')','22023');
select set_config('request.jwt.claim.sub',:'other',true);
select pg_temp.expect(public.tn_resume_import_state()->>'bio' = '', 'other user has own bio');
select set_config('request.jwt.claim.sub',:'company',true);
select pg_temp.rejected('select public.tn_import_resume_bio(''x'','''')','42501');
set local role anon;
select pg_temp.rejected('select public.tn_import_resume_bio(''x'','''')','42501');
reset role;
rollback;
\echo 'Resume: dictionary, confirmed entries, owner isolation, atomic imports, provenance, roles and retries passed.'
