-- Requires an isolated database with migrations in closed-pilot mode.
-- Uses actual auth.users updates and keeps the same session subject throughout.
\set ON_ERROR_STOP 1
begin;
do $$ begin
    if exists(select 1 from pg_trigger where tgrelid='auth.users'::regclass and tgname='tn_register_account' and tgenabled <> 'D') then
        raise exception 'Run against a disposable Talant closed-pilot database. Do not disable shared authentication triggers.';
    end if;
end $$;
create function pg_temp.expect(v boolean,label text) returns void language plpgsql as $$
begin if v is not true then raise exception 'Failed: %', label; end if; end $$;
create function pg_temp.denied(stmt text) returns void language plpgsql as $$
begin
    begin execute stmt; exception when others then return; end;
    raise exception 'Expected rejection: %', stmt;
end $$;
select gen_random_uuid() as student,gen_random_uuid() as staff,gen_random_uuid() as company,
    gen_random_uuid() as file,gen_random_uuid() as pending_upload,gen_random_uuid() as entry \gset
insert into auth.users(id,email,email_confirmed_at) values
    (:'student',:'student'||'@example.org',now()),(:'staff',:'staff'||'@external.example',now()),(:'company',:'company'||'@external.example',now());
insert into public.tn_accounts(id,role) values(:'staff','university');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'company',true);
select pg_temp.expect(public.tn_join('company')='company','company admission from outside narxoz.kz');
select set_config('request.jwt.claim.sub',:'student',true);
select pg_temp.expect(public.tn_role() is null,'sharing an auth identity does not grant membership');
select pg_temp.denied('select public.tn_join(''student'')');
select pg_temp.denied('select public.tn_join(''university'')');
reset role;
update auth.users set email=:'student'||'@NaRxOz.Kz' where id=:'student';
set local role authenticated;
select pg_temp.expect(public.tn_role() is null,'correct domain grants nothing until Talant join');
select pg_temp.expect(public.tn_join('student')='student','confirmed institutional email accepted case insensitively');
select public.tn_save_student(jsonb_build_object('handle',public.tn_my_handle(),'full_name','Проверка домена '||:'student','faculty','ШЦТ','course','1'),'{}');
reset role;
insert into public.tn_files(id,owner_id,kind,display_name,mime_type,size_bytes) values
    (:'file',:'student','portfolio','verification.pdf','application/pdf',12),
    (:'pending_upload',:'student','avatar','profile.png','image/png',12);
set local role authenticated;
select public.tn_save_entry(:'entry','project',jsonb_build_object('title','Проект','status','active','file_id',:'file'),'{}');
select public.tn_student_sharing(true) as token \gset
select set_config('request.jwt.claims',jsonb_build_object('sub',:'student','email',:'student'||'@narxoz.kz','role','authenticated')::text,true);
select pg_temp.expect(public.tn_role()='student','student active initially');
reset role;
update auth.users set email=:'student'||'@alumni.narxoz.kz' where id=:'student';
set local role authenticated;
select pg_temp.expect(public.tn_role() is null,'old valid token cannot outlive a change to a subdomain');
select pg_temp.expect(public.tn_student_profile() is null,'private role/read lost immediately');
select pg_temp.expect(public.tn_my_handle() is null,'private handle access lost');
select pg_temp.expect(public.tn_my_entry(:'entry') is null,'entry editing data hidden');
select pg_temp.expect(not exists(select 1 from public.tn_files where owner_id=:'student'),'private file metadata protected by RLS');
select pg_temp.denied('select public.tn_set_handle(''changed_handle'')');
select pg_temp.denied('select public.tn_student_sharing(true)');
select pg_temp.denied('select public.tn_join(''student'')');
select pg_temp.denied('select public.tn_join(''company'')');
select pg_temp.denied('select * from public.tn_verified_accounts');
reset role;
select pg_temp.expect(not exists(select 1 from public.tn_file_access(:'file',:'student',null)),'private file owner cannot bypass domain');
select pg_temp.expect(not exists(select 1 from public.tn_file_access(:'pending_upload',:'student',null)),'pending unattached upload hidden');
select pg_temp.expect(not exists(select 1 from public.tn_file_access(:'file',null,:'token')),'portfolio file sharing suspended');
select pg_temp.expect(public.tn_student_profile(null,:'token') is null,'public portfolio suspended');
update auth.users set email=:'student'||'@narxoz.kz.example.org' where id=:'student';
select pg_temp.expect(public.tn_role() is null,'lookalike domain rejected');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'staff',true);
select pg_temp.expect(public.tn_role()='university','staff account keeps role on its external domain');
select pg_temp.expect(public.tn_student_profile(:'student') is null,'external address stays outside university directory');
select pg_temp.expect((public.tn_student_catalog('Проверка домена '||:'student')->>'total')::int=0,'ineligible profile excluded from directory totals');
select set_config('request.jwt.claim.sub',:'company',true);
select pg_temp.expect(public.tn_role()='company','company role preserved on external address');
reset role;
update auth.users set email=:'student'||'@narxoz.kz', email_confirmed_at=null where id=:'student';
select set_config('request.jwt.claim.sub',:'student',true);
select pg_temp.expect(public.tn_role() is null,'unconfirmed restored email insufficient');
update auth.users set email_confirmed_at=now() where id=:'student';
select pg_temp.expect(public.tn_role()='student','verified institutional email reactivates original membership');
select pg_temp.expect((public.tn_student_profile()->>'handle') is not null,'saved profile intact');
select pg_temp.expect(exists(select 1 from public.tn_file_access(:'file',:'student',null)),'private file restored');
rollback;
\echo 'Verified domain: join, change under existing session, private/profile/file/catalog readers and restored address passed.'
