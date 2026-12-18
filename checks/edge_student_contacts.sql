-- Run with psql as postgres on a disposable local Supabase database.
\set ON_ERROR_STOP 1
begin;
create function pg_temp.expect(actual boolean, label text) returns void language plpgsql as $$
begin if actual is not true then raise exception 'Failed: %', label; end if; end $$;
create function pg_temp.reject_contact(payload jsonb, field text, profile_base jsonb default null)
returns void language plpgsql as $$
declare detail text;
begin
    if profile_base is null then perform public.tn_update_profile_section('contacts',payload);
    else perform public.tn_save_student(profile_base || payload,'{}'); end if;
    raise exception 'Unexpected successful write for %',field;
exception when invalid_parameter_value then
    get stacked diagnostics detail=pg_exception_detail;
    perform pg_temp.expect(detail=field,'field error for ' || field);
end $$;

select gen_random_uuid() as owner, gen_random_uuid() as other \gset
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data)
select account,account||'@narxoz.kz',now(),'{"talant_app":"talant","talant_role":"student"}','{}'
from unnest(array[:'owner'::uuid,:'other'::uuid]) account;
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
select jsonb_build_object('handle',public.tn_my_handle(),'full_name','Студент Нархоза','course',1,'faculty','ШЦТ') as profile_base \gset

select public.tn_save_student(:'profile_base','{}');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"","contact_email":""}', 'legacy profile defaults to no public contacts');
select public.tn_save_student(:'profile_base'::jsonb || '{"phone":"+7 (777) 123-45-67","contact_email":"Jobs+talant@example.org"}', '{}');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"+7 (777) 123-45-67","contact_email":"Jobs+talant@example.org"}', 'full form round trip');
select public.tn_update_profile_section('contacts','{"phone":"+44 1234 567 890","github":"https://github.com/octocat"}');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"+44 1234 567 890","contact_email":"Jobs+talant@example.org","github":"https://github.com/octocat"}','partial edit preserves other contacts');
select public.tn_save_student(:'profile_base','{}');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"+44 1234 567 890","contact_email":"Jobs+talant@example.org"}','legacy full save preserves new fields');
select public.tn_update_profile_section('github','{"github":"https://github.com/octocat"}');
select public.tn_update_profile_section('contacts','{"linkedin":"https://www.linkedin.com/in/talant"}');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"+44 1234 567 890","contact_email":"Jobs+talant@example.org"}','legacy section save preserves new fields');

select pg_temp.reject_contact(jsonb_build_object('phone',value),'phone')
from unnest(array['12345','+1234567890123456','1234567x55','+7+7777777',E'+7700\n5551234','+777'||repeat(' ',40)]) value;
select pg_temp.reject_contact(jsonb_build_object('contact_email',value),'contact_email',:'profile_base'::jsonb)
from unnest(array['x','jobs@bad_domain.org','x y@example.org',E'x@example.org\r\nBcc:y@example.org','x%0a@example.org','x@example.org?cc=other@example.org',repeat('a',65)||'@example.org']) value;
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"+44 1234 567 890","contact_email":"Jobs+talant@example.org"}','failed edits are atomic');
select pg_temp.reject_contact('{"phone":123456789}','phone',:'profile_base'::jsonb);

select public.tn_student_sharing(true) as share_token \gset
select set_config('request.jwt.claim.sub',:'other',true);
select pg_temp.expect(public.tn_student_profile(:'owner') is null,'unrelated student cannot read by id');
set local role anon;
select set_config('request.jwt.claim.sub','',true);
select pg_temp.expect(public.tn_student_profile(:'owner') is null,'anon cannot read by id');
select pg_temp.expect(public.tn_student_profile(null,:'share_token') @> '{"phone":"+44 1234 567 890","contact_email":"Jobs+talant@example.org"}', 'valid shared link shows selected contact details');
select pg_temp.expect(not (public.tn_student_profile(null,:'share_token') ? 'university_email'),'shared portfolio never carries auth email');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
select public.tn_student_sharing(false);
select public.tn_update_profile_section('contacts','{"contact_email":""}');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"+44 1234 567 890","contact_email":""}','inline clear leaves phone intact');
select public.tn_save_student(:'profile_base'::jsonb || '{"phone":""}','{}');
select pg_temp.expect(public.tn_student_profile() @> '{"phone":"","contact_email":""}','explicit clear both');
set local role anon;
select set_config('request.jwt.claim.sub','',true);
select pg_temp.expect(public.tn_student_profile(null,:'share_token') is null,'revoked link returns no profile');
rollback;
