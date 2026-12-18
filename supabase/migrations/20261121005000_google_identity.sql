-- GoTrue stores the verified Google identity separately from user-editable profile metadata.
-- A personal Google account can carry a previously verified third-party email indefinitely.
create function public.tn_google_workspace_identity(address text, identity_data jsonb)
returns boolean language sql immutable set search_path = '' as $$
    select coalesce(
        lower(address) ~ '^[^@[:space:]]+@narxoz[.]kz$'
        and lower(identity_data ->> 'email') = lower(address)
        and identity_data -> 'email_verified' = 'true'::jsonb
        and lower(identity_data #>> '{custom_claims,hd}') = 'narxoz.kz', false
    )
$$;

create function public.tn_check_google_identity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare account_email text;
begin
    select u.email into account_email from auth.users u where u.id = new.user_id;
    if (lower(account_email) ~ '^[^@[:space:]]+@narxoz[.]kz$'
        or lower(new.identity_data ->> 'email') ~ '^[^@[:space:]]+@narxoz[.]kz$')
       and not public.tn_google_workspace_identity(account_email, new.identity_data) then
        raise exception 'Выберите университетский аккаунт Google Workspace или войдите по университетской почте.'
            using errcode = '42501';
    end if;
    return new;
end $$;

-- Dedicated GoTrue installation only. A shared closed pilot never changes its global auth hooks.
create function public.tn_install_google_identity_guard() returns void
language plpgsql set search_path = '' as $$
begin
    if not exists (
        select 1 from pg_catalog.pg_trigger where tgrelid='auth.users'::regclass
          and tgname='tn_register_account' and tgfoid='public.tn_register_account()'::regprocedure
          and tgenabled in ('O','A')
    ) then
        raise exception 'Сначала активируйте регистрацию в выделенном проекте Talant.';
    end if;
    if exists (
        select 1 from pg_catalog.pg_trigger where tgrelid='auth.identities'::regclass
          and tgname='tn_google_university_identity' and tgfoid<>'public.tn_check_google_identity()'::regprocedure
    ) then
        raise exception 'Имя триггера проверки Google уже занято другим обработчиком.';
    end if;
    create or replace trigger tn_google_university_identity
      before insert or update of user_id, provider, identity_data on auth.identities
      for each row when (new.provider='google') execute function public.tn_check_google_identity();
    if not exists (
        select 1 from pg_catalog.pg_trigger where tgrelid='auth.identities'::regclass
          and tgname='tn_google_university_identity' and tgenabled in ('O','A')
    ) then
        raise exception 'Проверка Google отключена. Проверьте состояние auth.identities.';
    end if;
    -- CREATE TRIGGER holds the identity-table lock until commit. Existing sessions must
    -- be reconciled by the operator before Google sign-in can be enabled here.
    if exists (
        select 1 from auth.identities i join auth.users u on u.id=i.user_id
        where i.provider='google'
          and (lower(u.email) ~ '^[^@[:space:]]+@narxoz[.]kz$'
               or lower(i.identity_data->>'email') ~ '^[^@[:space:]]+@narxoz[.]kz$')
          and not public.tn_google_workspace_identity(u.email,i.identity_data)
    ) then
        raise exception 'Обнаружена прежняя привязка Google без подтверждения университета.'
            using hint='Подтвердите владельца через университетскую почту, отзовите его старые сеансы и исправьте привязку перед включением Google.';
    end if;
end $$;

revoke all on function public.tn_google_workspace_identity(text,jsonb), public.tn_check_google_identity(),
    public.tn_install_google_identity_guard() from public, anon, authenticated, service_role;

do $$ begin
    if current_setting('talant.closed_pilot',true) is distinct from 'on'
       and exists (select 1 from pg_catalog.pg_trigger where tgrelid='auth.users'::regclass
                   and tgname='tn_register_account') then
        perform public.tn_install_google_identity_guard();
    end if;
end $$;
