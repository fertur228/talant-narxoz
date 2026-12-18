-- Run on the migrated local Talant Supabase; fixtures and trigger changes roll back.
-- docker exec -i supabase_db_talant-pages-local psql -U supabase_admin -d postgres < checks/edge_google_identity.sql
\set ON_ERROR_STOP 1
begin;
create function pg_temp.expect(value boolean,label text) returns void language plpgsql as $$
begin if value is not true then raise exception 'Failed: %', label; end if; end $$;
create function pg_temp.google_claims(email text, domain text, verified boolean default true)
returns jsonb language sql as $$
    select jsonb_build_object('email',email,'email_verified',verified,'custom_claims',jsonb_build_object('hd',domain))
$$;
create function pg_temp.add_identity(uid uuid, claims jsonb, provider text default 'google')
returns void language sql as $$
    insert into auth.identities(user_id, provider_id, provider, identity_data)
    values(uid,uid::text,provider,claims || jsonb_build_object('sub',uid::text))
$$;
create function pg_temp.google_rejected(stmt text) returns void language plpgsql as $$
begin
    begin execute stmt;
    exception when insufficient_privilege then
        if sqlerrm like 'Выберите университетский аккаунт Google Workspace%' then return; end if;
        raise;
    end;
    raise exception 'Google identity accepted without university proof';
end $$;

select gen_random_uuid() as student, gen_random_uuid() as company, gen_random_uuid() as legacy \gset
select :'student'||'@NaRxOz.Kz' as student_email, :'company'||'@external.example' as company_email,
       :'legacy'||'@narxoz.kz' as legacy_email \gset

set local role supabase_auth_admin;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
    (:'student',:'student_email',now(),'{"custom_claims":{"hd":"narxoz.kz"},"email_verified":true,"talant_staff":true}'),
    (:'company',:'company_email',now(),'{}'),
    (:'legacy',:'legacy_email',now(),'{}');
select pg_temp.add_identity(:'student',jsonb_build_object('email',:'student_email'),'email');
select pg_temp.google_rejected(format('select pg_temp.add_identity(%L,%L)',:'student',jsonb_build_object('email',:'student_email','email_verified',true)));
select pg_temp.google_rejected(format('select pg_temp.add_identity(%L,%L)',:'student',pg_temp.google_claims(:'student_email','other.example')));
select pg_temp.google_rejected(format('select pg_temp.add_identity(%L,%L)',:'student',pg_temp.google_claims(:'student_email','narxoz.kz',false)));
select pg_temp.google_rejected(format('select pg_temp.add_identity(%L,%L)',:'student',pg_temp.google_claims('another@narxoz.kz','narxoz.kz')));
select pg_temp.google_rejected(format('select pg_temp.add_identity(%L,%L)',:'student',pg_temp.google_claims(:'company_email',null)));
select pg_temp.google_rejected(format('select pg_temp.add_identity(%L,%L)',:'company',pg_temp.google_claims(:'student_email','narxoz.kz')));
select pg_temp.add_identity(:'student',pg_temp.google_claims(lower(:'student_email'),'NARXOZ.KZ'));
select pg_temp.google_rejected(format('update auth.identities set identity_data=%L where user_id=%L and provider=''google''',
    pg_temp.google_claims(:'student_email',null),:'student'));
select pg_temp.expect((select identity_data #>> '{custom_claims,hd}'='NARXOZ.KZ'
    from auth.identities where user_id=:'student' and provider='google'),'failed fresh login must preserve prior identity');
select pg_temp.add_identity(:'company',pg_temp.google_claims(:'company_email',null));
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub',:'student',true);
select pg_temp.expect(public.tn_role() is null,'external identity does not assign Talant role');
select pg_temp.expect(public.tn_join('student')='student','new confirmed Workspace member can join');
select pg_temp.expect(public.tn_role()='student','returning account keeps student role');
do $$ begin
    begin perform public.tn_join('university'); exception when invalid_parameter_value then return; end;
    raise exception 'unexpected staff self-registration';
end $$;
select set_config('request.jwt.claim.sub',:'company',true);
select pg_temp.expect(public.tn_join('company')='company','external company can join');
select pg_temp.expect(not has_function_privilege('authenticated','public.tn_install_google_identity_guard()','execute'),
    'browser cannot administer the Google identity trigger');
reset role;

-- Simulate cutover from a project which accepted unmanaged institutional accounts.
savepoint before_old_project;
drop trigger tn_google_university_identity on auth.identities;
select pg_temp.add_identity(:'legacy',pg_temp.google_claims(:'legacy_email',null));
do $$ begin
    begin perform public.tn_install_google_identity_guard();
    exception when raise_exception then
        if sqlerrm like 'Обнаружена прежняя привязка Google%' then return; end if;
        raise;
    end;
    raise exception 'installer accepted an existing unmanaged institutional identity';
end $$;
rollback to before_old_project;
select public.tn_install_google_identity_guard();
rollback;
