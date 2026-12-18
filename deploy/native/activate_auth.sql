-- Install Talant's enrollment handler after retiring the previous app.
-- Existing identities keep their current membership. No email is sent by this operation.
do $cutover$
begin
    if exists (
        select from pg_catalog.pg_trigger
        where tgrelid = 'auth.users'::regclass and not tgisinternal
          and tgname in ('narxoz_signup_guard', 'narxoz_provision')
    ) then
        raise exception 'Сначала завершите вывод прежнего приложения. На auth.users ещё есть его триггеры.';
    end if;
    if exists (
        select from pg_catalog.pg_trigger
        where tgrelid = 'auth.users'::regclass and tgname = 'tn_register_account'
          and tgfoid <> 'public.tn_register_account()'::regprocedure
    ) then
        raise exception 'Имя триггера tn_register_account занято другим обработчиком.';
    end if;
    create or replace trigger tn_register_account
        after insert or update of email, raw_app_meta_data on auth.users
        for each row execute function public.tn_register_account();
    if not exists (
        select from pg_catalog.pg_trigger
        where tgrelid = 'auth.users'::regclass and tgname = 'tn_register_account' and tgenabled in ('O', 'A')
    ) then
        raise exception 'Триггер tn_register_account отключён. Проверьте состояние auth.users.';
    end if;
    perform public.tn_install_google_identity_guard();
end
$cutover$;
