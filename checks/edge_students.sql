-- Run on a disposable local Supabase database as postgres, after all native migrations.
-- Every fixture is rolled back, including staff and company accounts.
\set ON_ERROR_STOP 1
begin;
create function pg_temp.expect(v boolean,label text) returns void language plpgsql as $$
begin if v is not true then raise exception 'Failed: %', label; end if; end $$;
create function pg_temp.expect_denied(statement text) returns void language plpgsql as $$
begin
    begin execute statement; exception when others then return; end;
    raise exception 'Expected rejected request: %',statement;
end $$;
select gen_random_uuid() as student,gen_random_uuid() as other, gen_random_uuid() as staff,
    gen_random_uuid() as company,gen_random_uuid() as attachment,gen_random_uuid() as entry,
    gen_random_uuid() as certificate,gen_random_uuid() as older, gen_random_uuid() as skill \gset
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values
    (:'student',:'student'||'@narxoz.kz',now(),'{"talant_app":"talant","talant_role":"student"}','{}'),
    (:'other',:'other'||'@narxoz.kz',now(),'{"talant_app":"talant","talant_role":"student"}','{}'),
    (:'company',:'company'||'@example.org',now(),'{"talant_app":"talant","talant_role":"company"}','{}'),
    (:'staff',:'staff'||'@example.org',now(),'{}','{"talant_staff":true}');
insert into public.tn_skills(id,name) values(:'skill','qa-native-'||:'skill');
insert into public.tn_files(id,owner_id,kind,display_name,mime_type,size_bytes)
    values(:'attachment',:'student','portfolio','Портфолио.pdf','application/pdf',1024);
set local role authenticated;
select set_config('request.jwt.claim.sub',:'student',true);
select jsonb_build_object('handle','qa_' || left(replace(:'student','-',''),12),'full_name','Әсел Қанатқызы','faculty','ШЦТ',
    'course',2,'specialty','Digital Engineering','search_status','job','open_projects',true,'avatar_frame','job',
    'linkedin','https://linkedin.com/in/audit','github','https://github.com/octocat','telegram','https://t.me/audit',
    'phone','+7 (777) 123-45-67','contact_email','candidate@example.org','bio','Открыта к проектам') as full_profile \gset
select public.tn_save_student(:'full_profile'::jsonb,array[:'skill'::uuid]);
select pg_temp.expect(public.tn_student_profile() @> :'full_profile'::jsonb and
    public.tn_student_profile()->'manual_skills'=jsonb_build_array(:'skill'), 'saved form fields and manual skills reloaded from database');
-- An older form without the specialty field or a newer form saving only a changed bio.
select public.tn_save_student(:'full_profile'::jsonb - 'specialty',null);
select public.tn_save_student('{"bio":"Изменена только биография"}',null);
select pg_temp.expect(public.tn_student_profile() @> (:'full_profile'::jsonb || '{"bio":"Изменена только биография"}') and
    public.tn_student_profile()->'manual_skills'=jsonb_build_array(:'skill'), 'omitted profile fields and skills survive other saves');
select array['about','projects','certificates','skills','contacts','github','sharing'] as default_order,
       array['github','sharing','skills','about','contacts','certificates','projects'] as custom_order \gset
select pg_temp.expect(public.tn_student_profile()->'section_order'=to_jsonb(:'default_order'::text[]),'default section order');
select pg_temp.expect(public.tn_save_section_order(:'custom_order')=:'custom_order'::text[],'owner saves section order');
select pg_temp.expect(public.tn_save_section_order(:'custom_order')=:'custom_order'::text[],'repeated save is idempotent');
select pg_temp.expect_denied('select public.tn_save_section_order(null)');
select pg_temp.expect_denied('select public.tn_save_section_order(array[''about''])');
select pg_temp.expect_denied(format('select public.tn_save_section_order(array_replace(%L::text[],''github'',''contacts''))',:'custom_order'));
select pg_temp.expect_denied(format('select public.tn_save_section_order(array_replace(%L::text[],''github'',''unknown''))',:'custom_order'));
select pg_temp.expect_denied(format('select public.tn_save_section_order(array_replace(%L::text[],''github'',null))',:'custom_order'));
select pg_temp.expect_denied(format('select public.tn_save_section_order(array[%L::text[]])',:'custom_order'));
select pg_temp.expect(public.tn_student_profile()->'section_order'=to_jsonb(:'custom_order'::text[]),'invalid save preserves order');
select public.tn_save_entry(:'entry','project',jsonb_build_object('title','Проект','description','Описание проекта','status','active','file_id',:'attachment',
    'started_on','2025-12','ended_on','2026-03'),array[:'skill'::uuid]);
select pg_temp.expect(public.tn_my_entry(:'entry') @> jsonb_build_object('title','Проект','description','Описание проекта','status','active',
    'started_on','2025-12-01','ended_on','2026-03-01','file_id',:'attachment') and
    public.tn_my_entry(:'entry')->'skills' @> jsonb_build_array(jsonb_build_object('id',:'skill')), 'project details, dates, skill and attachment');
select public.tn_save_entry(:'certificate','certificate','{"title":"Новый","issuer":"Нархоз","issued_on":"2026-05-23","expires_on":"2026-05","external_url":"https://example.org/proof"}',array[:'skill'::uuid]);
select pg_temp.expect(public.tn_my_entry(:'certificate') @> '{"title":"Новый","issuer":"Нархоз","issued_on":"2026-05-23","expires_on":"2026-05-01","external_url":"https://example.org/proof"}' and
    public.tn_my_entry(:'certificate')->'skills' @> jsonb_build_array(jsonb_build_object('id',:'skill')), 'certificate issuer, dates, skill and external URL');
select public.tn_save_entry(:'older','certificate','{"title":"Старый","issuer":"Нархоз","issued_on":"2025-05-01"}','{}');
-- Editing an unchanged month or submitting from an old client retains the original day and omitted fields.
select public.tn_save_entry(:'certificate','certificate','{"title":"Новый","issuer":"Нархоз","issued_on":"2026-05"}','{}');
select public.tn_save_entry(:'certificate','certificate','{"title":"Новый","issuer":"Нархоз"}','{}');
select pg_temp.expect(public.tn_my_entry(:'certificate') @> '{"issued_on":"2026-05-23","expires_on":"2026-05-01"}','legacy day and omitted fields');
select public.tn_save_entry(:'certificate','certificate','{"title":"Новый","issuer":"Нархоз","expires_on":""}','{}');
select pg_temp.expect(public.tn_my_entry(:'certificate') @> '{"issued_on":"2026-05-23","expires_on":null}', 'explicit clear');
select pg_temp.expect_denied(format('select public.tn_save_entry(%L,''certificate'',%L,''{}'')',:'certificate',
    '{"title":"Новый","issuer":"Нархоз","expires_on":"2026-04"}'));
select pg_temp.expect_denied(format('select public.tn_save_entry(%L,''project'',%L,''{}'')',:'entry',
    '{"title":"Проект","status":"active","ended_on":"2025-11"}'));
select pg_temp.expect_denied(format('select public.tn_save_entry(%L,''project'',%L,''{}'')',:'entry',
    '{"title":"Проект","status":"active","started_on":"2025-13"}'));
select pg_temp.expect(public.tn_student_profile()#>>'{certificates,items,0,title}'='Новый','latest certificate');
select pg_temp.expect(public.tn_student_profile()#>>'{certificates,count}'='2','all certificates counted');
select pg_temp.expect(jsonb_array_length(public.tn_student_profile(null,'','certificates')#>'{certificates,items}')=2,'full certificate collection');
select pg_temp.expect(public.tn_student_profile()#>>'{skills,count}'='1','manual and project skills deduplicated');
select public.tn_update_profile_section('about','{"bio":"Био из карточки"}');
select public.tn_update_profile_section('github','{"github":"https://github.com/octocat"}');
select public.tn_update_profile_section('contacts','{"telegram":"https://t.me/narxoz"}');
select pg_temp.expect(public.tn_student_profile()->>'github'='https://github.com/octocat','partial contacts keep GitHub');
select pg_temp.expect(public.tn_student_profile()->>'bio'='Био из карточки','independent card keeps bio');
select pg_temp.expect(public.tn_student_profile() @> '{"avatar_frame":"job","search_status":"job"}','inline edit preserves the aligned frame');
select public.tn_update_profile_section('skills','{"skills":[]}');
select pg_temp.expect(public.tn_student_profile()#>>'{skills,count}'='1','entry skills survive clearing manual skills');
select public.tn_update_profile_section('skills',jsonb_build_object('skills',array[:'skill']));
select pg_temp.expect_denied($q$select public.tn_update_profile_section('about',jsonb_build_object('bio',repeat('я',301)))$q$);
select pg_temp.expect_denied($q$select public.tn_update_profile_section('about','{"bio":"x","full_name":"y"}')$q$);
select pg_temp.expect_denied($q$select public.tn_update_profile_section('contacts','{"telegram":"https://example.org/lab"}')$q$);
select pg_temp.expect_denied(format('select public.tn_save_entry(%L,''project'',%L::jsonb,''{}'')',gen_random_uuid(),
    jsonb_build_object('title','Два материала','status','active','file_id',:'attachment','external_url','https://example.org')::text));
select public.tn_student_sharing(true) as token \gset
select set_config('request.jwt.claim.sub',:'other',true);
select pg_temp.expect_denied(format('select public.tn_save_section_order(%L)',:'default_order'));
select public.tn_save_student(jsonb_build_object('handle',public.tn_my_handle(),'full_name','Второй студент',
    'faculty','ШЦТ','course','1'),'{}');
select jsonb_build_object('handle',public.tn_my_handle(),'full_name','Второй студент','faculty','ШЦТ','course','1') as profile_base \gset
select public.tn_save_student(:'profile_base'::jsonb || '{"search_status":"internship"}'::jsonb,'{}');
select pg_temp.expect(public.tn_student_profile() @> '{"avatar_frame":"none","search_status":"internship"}','status preserves disabled frame');
select public.tn_save_student(:'profile_base'::jsonb || '{"avatar_frame":"working"}'::jsonb,'{}');
select pg_temp.expect(public.tn_student_profile() @> '{"avatar_frame":"working","search_status":"none"}','frame change updates search status');
select public.tn_save_student(:'profile_base'::jsonb || '{"search_status":"job","avatar_frame":"working"}'::jsonb,'{}');
select pg_temp.expect(public.tn_student_profile() @> '{"avatar_frame":"job","search_status":"job"}','legacy status change updates active frame');
select public.tn_save_student(:'profile_base'::jsonb || '{"search_status":"job","avatar_frame":"working"}'::jsonb,'{}');
select pg_temp.expect(public.tn_student_profile() @> '{"avatar_frame":"job","search_status":"job"}','conflicting legacy submit is idempotent');
select public.tn_save_student(:'profile_base'::jsonb || '{"avatar_frame":"none"}'::jsonb,'{}');
select pg_temp.expect(public.tn_student_profile() @> '{"avatar_frame":"none","search_status":"job"}','disabling frame keeps current status');
select pg_temp.expect_denied(format('select public.tn_save_student(%L::jsonb,''{}'')', :'profile_base'::jsonb || '{"avatar_frame":"unknown","search_status":"job"}'::jsonb));
select pg_temp.expect(public.tn_save_section_order(:'default_order')=:'default_order'::text[],'second student saves own layout');
select pg_temp.expect_denied(format('update public.tn_students set section_order=%L where id=%L',:'default_order',:'student'));
select pg_temp.expect(public.tn_student_profile(:'student') is null,'another student cannot browse');
select pg_temp.expect_denied(format('select public.tn_delete_entry(%L)',:'entry'));
select pg_temp.expect_denied('select public.tn_student_catalog()');
select set_config('request.jwt.claim.sub',:'company',true);
select pg_temp.expect_denied($q$select public.tn_update_profile_section('about','{"bio":"x"}')$q$);
select pg_temp.expect_denied(format('select public.tn_save_section_order(%L)',:'default_order'));
select pg_temp.expect(public.tn_student_profile(:'student') is null,'pending company cannot browse');
select pg_temp.expect_denied('select public.tn_student_catalog()');
reset role;
insert into public.tn_employers(name,approval,representative_id) values('Talant QA','approved',:'company');
set local role authenticated;
select pg_temp.expect(public.tn_student_profile(:'student')->>'full_name'='Әсел Қанатқызы','approved company profile access');
select pg_temp.expect(public.tn_student_profile(:'student')->'section_order'=to_jsonb(:'custom_order'::text[]),'company sees owner order');
select pg_temp.expect(not (public.tn_student_profile(:'student') ? 'share_token'),'share token stays with owner');
select pg_temp.expect(not (public.tn_student_profile(:'student') ? 'university_email'),'company cannot see sign-in mail');
select pg_temp.expect((public.tn_student_catalog('Әсел','qa-native-'||:'skill',2,'job',true,'Digital Engineering')->>'total')::int=1,'combined catalog filters');
select set_config('request.jwt.claim.sub',:'staff',true);
select pg_temp.expect_denied(format('select public.tn_save_section_order(%L)',:'default_order'));
select pg_temp.expect(public.tn_student_profile(:'student')->'section_order'=to_jsonb(:'custom_order'::text[]),'staff sees owner order');
select pg_temp.expect(public.tn_student_profile(:'student')->>'university_email'=:'student'||'@narxoz.kz','staff contact');
select pg_temp.expect_denied(format('select public.tn_delete_entry(%L)',:'entry'));
set local role anon;
select set_config('request.jwt.claim.sub','',true);
select pg_temp.expect(public.tn_student_profile(:'student') is null,'private anonymous access');
select pg_temp.expect(public.tn_student_profile(null,:'token')->>'full_name'='Әсел Қанатқызы','shared portfolio');
select pg_temp.expect(public.tn_student_profile(null,:'token','projects')#>'{projects,items,0}'
    @> '{"started_on":"2025-12-01","ended_on":"2026-03-01"}','project dates in public collection');
select pg_temp.expect(public.tn_student_profile(null,:'token')#>>'{certificates,items,0,issued_on}'='2026-05-23','issue date in public overview');
select pg_temp.expect(public.tn_student_profile(null,:'token')->'section_order'=to_jsonb(:'custom_order'::text[]),'visitor sees owner order');
select pg_temp.expect_denied(format('select public.tn_save_section_order(%L)',:'default_order'));
select pg_temp.expect(not (public.tn_student_profile(null,:'token') ?| array['id','owner_id','university_email','share_token','manual_skills']),'public projection');
select pg_temp.expect_denied('select token from public.tn_shares');
select pg_temp.expect_denied(format('select public.tn_student_file_allowed(%L,%L,null)',:'attachment',:'token'));
reset role;
select pg_temp.expect(public.tn_student_file_allowed(:'attachment',:'token',null),'shared file');
select pg_temp.expect(not public.tn_student_file_allowed(:'attachment','',null),'private file unavailable');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'student',true);
select public.tn_student_sharing(false);
select public.tn_student_sharing(true) as renewed \gset
select pg_temp.expect(:'token' <> :'renewed','rotated share');
reset role;
select pg_temp.expect(not public.tn_student_file_allowed(:'attachment',:'token',null),'file revoked');
select pg_temp.expect(public.tn_student_profile(null,:'token') is null,'profile revoked');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'student',true);
select public.tn_delete_entry(:'entry');
select pg_temp.expect(public.tn_student_profile()#>>'{skills,count}'='1','manual skill survives project deletion');
reset role;
select pg_temp.expect((select retired_at is not null from public.tn_files where id=:'attachment'),'file retired');
-- Legacy photo, first crop, later edits and cleanup all use the same profile RPC.
select gen_random_uuid() as legacy, gen_random_uuid() as crop1, gen_random_uuid() as crop2,
    gen_random_uuid() as replacement, gen_random_uuid() as result, gen_random_uuid() as foreign_source \gset
insert into public.tn_files(id,owner_id,kind,display_name,mime_type,size_bytes,created_at)
    values (:'legacy',:'student','avatar','legacy.jpg','image/jpeg',123,now()-interval '2 days'),
           (:'crop1',:'student','avatar','one.jpg','image/jpeg',100,now()),
           (:'crop2',:'student','avatar','two.jpg','image/jpeg',100,now()),
           (:'replacement',:'student','avatar_original','original.png','image/png',150,now()),
           (:'result',:'student','avatar','result.png','image/png',110,now()),
           (:'foreign_source',:'other','avatar_original','private.png','image/png',100,now());
set local role authenticated;
select set_config('request.jwt.claim.sub',:'student',true);
select jsonb_build_object('handle',public.tn_my_handle(),'full_name','Әсел Қанатқызы','faculty','ШЦТ',
    'course','2','avatar_frame','working','search_status','job') as base \gset
select '{"x":0.75,"y":0.35,"zoom":2.5,"rotation":90}'::jsonb as crop \gset
select public.tn_save_student(:'base'::jsonb || jsonb_build_object('avatar_id',:'legacy'),'{}');
select public.tn_save_student(:'base'::jsonb || jsonb_build_object(
    'avatar_id',:'crop1','avatar_original_id',:'legacy','avatar_crop',:'crop'::jsonb),'{}');
select pg_temp.expect(public.tn_student_profile()->>'avatar_original_id'=:'legacy'
    and public.tn_student_profile()->'avatar_crop'=:'crop'::jsonb,'legacy owner can reopen original and crop');
reset role;
select count(*) from public.tn_media_garbage();
select pg_temp.expect(exists(select from public.tn_file_access(:'legacy',:'student',null)),'old private source survives garbage collection');
select pg_temp.expect(not exists(select from public.tn_file_access(:'legacy',:'staff',null))
    and not exists(select from public.tn_file_access(:'legacy',:'company',null))
    and not exists(select from public.tn_file_access(:'legacy',null,:'renewed'))
    and not exists(select from public.tn_file_access(:'legacy',:'student',:'renewed')),'original is owner-only');
select pg_temp.expect(exists(select from public.tn_file_access(:'crop1',:'staff',null))
    and exists(select from public.tn_file_access(:'crop1',null,:'renewed')),'catalog and shared link see crop');
select pg_temp.expect(not (public.tn_student_profile(null,:'renewed') ?| array['avatar_original_id','avatar_crop'])
    and public.tn_student_profile(null,:'renewed')->>'avatar_id'=:'crop1','share returns only rendered avatar');
set local role authenticated;
select public.tn_save_student(:'base'::jsonb || jsonb_build_object('avatar_id',:'crop1','avatar_frame','internship'),'{}');
select pg_temp.expect(public.tn_student_profile()->>'avatar_original_id'=:'legacy'
    and public.tn_student_profile()->>'search_status'='job','older client frame-only edit preserves source and status');
select pg_temp.expect_denied(format('select public.tn_save_student(%L::jsonb,''{}'')',
    :'base'::jsonb || jsonb_build_object('avatar_id',:'crop2','avatar_original_id',:'foreign_source','avatar_crop',:'crop'::jsonb)));
select pg_temp.expect_denied(format('select public.tn_save_entry(%L,''project'',%L::jsonb,''{}'')',gen_random_uuid(),
    jsonb_build_object('title','Original','status','active','file_id',:'legacy')));
select pg_temp.expect_denied(format('select public.tn_save_student(%L::jsonb,''{}'')',
    :'base'::jsonb || jsonb_build_object('avatar_id',:'legacy')));
select pg_temp.expect_denied(format('select public.tn_save_student(%L::jsonb,''{}'')', :'base'::jsonb || jsonb_build_object(
    'avatar_id',:'crop2','avatar_original_id',:'legacy','avatar_crop',jsonb_set(:'crop'::jsonb,'{zoom}','0'))));
select pg_temp.expect(public.tn_student_profile()->>'avatar_id'=:'crop1','failure preserves current crop');
select public.tn_save_student(:'base'::jsonb || jsonb_build_object('avatar_id',:'crop2','avatar_original_id',:'legacy',
    'avatar_crop', jsonb_set(:'crop'::jsonb,'{zoom}','1')),'{}');
reset role;
select pg_temp.expect((select retired_at is not null from public.tn_files where id=:'crop1')
    and (select retired_at is null from public.tn_files where id=:'legacy'),'recrop retires only old display copy');
set local role authenticated;
select public.tn_save_student(:'base'::jsonb || jsonb_build_object('avatar_id',:'result','avatar_original_id',:'replacement',
    'avatar_crop',:'crop'::jsonb),'{}');
reset role;
select pg_temp.expect((select bool_and(retired_at is not null) from public.tn_files where id in (:'crop2',:'legacy')),
    'replacing photo retires old source and crop');
set local role authenticated;
select public.tn_save_student('{"bio":"Только описание"}',null);
select pg_temp.expect(public.tn_student_profile() @> jsonb_build_object('avatar_id',:'result','avatar_original_id',:'replacement','avatar_crop',:'crop'::jsonb),
    'unrelated edit keeps the cropped image, original and crop coordinates');
select public.tn_save_student('{"avatar_id":null,"specialty":"","bio":"","linkedin":"","telegram":"","github":"","phone":"","contact_email":"","open_projects":false}','{}');
select pg_temp.expect(public.tn_student_profile() @> '{"avatar_id":null,"avatar_original_id":null,"avatar_crop":null,"specialty":null,"bio":"","linkedin":"","telegram":"","github":"","phone":"","contact_email":"","open_projects":false,"manual_skills":[]}',
    'explicit clear for optional fields, avatar and manual skills');
select pg_temp.expect(public.tn_student_profile()->'section_order'=to_jsonb(:'custom_order'::text[]),'editing profile preserves layout');
select public.tn_save_section_order(:'default_order');
select pg_temp.expect(public.tn_student_profile()->'section_order'=to_jsonb(:'default_order'::text[]),'reset to baseline order');
reset role;
select pg_temp.expect((select bool_and(retired_at is not null) from public.tn_files where id in (:'result',:'replacement')),
    'removing photo retires both files');
-- A second tab can change the description after the first one attaches a PDF.
select gen_random_uuid() as draft,gen_random_uuid() as pdf1,gen_random_uuid() as pdf2 \gset
insert into public.tn_files(id,owner_id,kind,display_name,mime_type,size_bytes)
values (:'pdf1',:'student','portfolio','first.pdf','application/pdf',100),
       (:'pdf2',:'student','portfolio','second.pdf','application/pdf',100);
set local role authenticated;
select public.tn_save_entry(:'draft','project','{"title":"Проверка файла","status":"active","started_on":"2025-04"}',array[:'skill'::uuid]);
select public.tn_save_entry(:'draft','project',jsonb_build_object('file_id',:'pdf1','edit_existing',true),null);
select public.tn_save_entry(:'draft','project','{"description":"Правка из второй вкладки","edit_existing":true}',null);
select pg_temp.expect(public.tn_my_entry(:'draft') @> jsonb_build_object('description','Правка из второй вкладки','file_id',:'pdf1',
    'started_on','2025-04-01') and public.tn_my_entry(:'draft')->'skills' @> jsonb_build_array(jsonb_build_object('id',:'skill')),
    'editing description preserves attached file, date and skills');
select public.tn_save_entry(:'draft','project',jsonb_build_object('file_id',:'pdf2'),null);
select pg_temp.expect(public.tn_my_entry(:'draft')->>'file_id'=:'pdf2','replaced media');
select public.tn_save_entry(:'draft','project','{"file_id":null,"started_on":"","external_url":"https://example.org/proof"}','{}');
select pg_temp.expect(public.tn_my_entry(:'draft') @> '{"file_id":null,"started_on":null,"skills":[],"external_url":"https://example.org/proof"}',
    'explicit removal clears file, date and skills');
select public.tn_delete_entry(:'draft');
select pg_temp.expect_denied(format('select public.tn_save_entry(%L,''project'',%L,null)',:'draft',
    '{"title":"Из удалённой вкладки","status":"active","edit_existing":true}'));
reset role;
select pg_temp.expect((select bool_and(retired_at is not null) from public.tn_files where id in (:'pdf1',:'pdf2')),
    'only replaced and removed files retired');
rollback;
\echo 'Students: access, editing, filtering, files, revocation, recency, skills and section order passed.'
