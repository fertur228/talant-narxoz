"""Operate Talant objects on an existing hosted Supabase project via its Management API."""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from urllib import error, request
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def api(endpoint, data=None, method=None):
    ref = os.environ["SUPABASE_PROJECT_REF"]
    if not re.fullmatch(r"[a-z0-9]+", ref):
        raise ValueError("Проверьте идентификатор проекта.")
    req = request.Request(
        "https://api.supabase.com/v1/projects/" + ref + endpoint,
        data=json.dumps(data).encode() if data is not None else None,
        method=method,
        headers={
            "Authorization": "Bearer " + os.environ["SUPABASE_ACCESS_TOKEN"],
            "Content-Type": "application/json",
        },
    )
    try:
        with request.urlopen(req, timeout=90) as result:
            raw = result.read()
            return json.loads(raw) if raw else None
    except error.HTTPError as exc:
        # Auth responses may include sensitive provider settings. Print only DB diagnostics for SQL.
        if endpoint == "/database/query":
            diagnostic = json.loads(exc.read()).get("message", "")
            raise RuntimeError(f"Ошибка SQL ({exc.code}): {diagnostic[:420]}") from None
        raise RuntimeError(f"Supabase {method or 'GET'} {endpoint} вернул HTTP {exc.code}.") from None


def query(sql):
    return api("/database/query", {"query": sql})


def migrate(closed_pilot=False):
    # This ledger belongs only to Talant. Other projects sharing this database keep their own history.
    paths = sorted((ROOT / "supabase/migrations").glob("*.sql"))
    found = query("select to_regclass('talant_pages_deploy.migrations') is not null as installed")[0][
        "installed"
    ]
    observed = (
        {r["name"]: r["checksum"] for r in query("select name,checksum from talant_pages_deploy.migrations")}
        if found
        else {}
    )
    pending = []
    for p in paths:
        data = p.read_text()
        digest = hashlib.sha256(data.encode()).hexdigest()
        if p.name in observed:
            if observed[p.name] != digest:
                raise ValueError(
                    "Изменён ранее применённый файл " + p.name + ". Добавьте следующую миграцию."
                )
            continue
        pending.extend(
            [
                data,
                "insert into talant_pages_deploy.migrations values ("
                + literal(p.name)
                + ","
                + literal(digest)
                + ");",
            ]
        )
    if pending:
        query(
            "\n".join(
                [
                    "begin;",
                    "select pg_advisory_xact_lock(28535,3);",
                    "set local talant.closed_pilot = 'on';"
                    if closed_pilot
                    else "set local talant.closed_pilot = 'off';",
                    "create schema if not exists talant_pages_deploy;",
                    "revoke all on schema talant_pages_deploy from public,anon,authenticated;",
                    "create table if not exists talant_pages_deploy.migrations(name text primary key,checksum text not null);",
                    *pending,
                    "notify pgrst,'reload schema';",
                    "commit;",
                ]
            )
        )
    print("Миграций применено:", len(pending) // 2)


def import_esco():
    snapshot = ROOT / "skills/data/esco_en_1.2.0.csv.gz"
    with gzip.open(snapshot, "rt", encoding="utf-8-sig") as stream:
        rows = [
            (row["conceptUri"], " ".join(row["preferredLabel"].split())) for row in csv.DictReader(stream)
        ]
    for start in range(0, len(rows), 750):
        values = ",".join(
            "(" + literal(uri) + "," + literal(label) + ")" for uri, label in rows[start : start + 750]
        )
        query(
            """begin;
select pg_advisory_xact_lock(28535,1);
create temp table tn_esco_batch on commit drop as select v.uri,v.label from (values """
            + values
            + """) v(uri,label)
where not exists(select from public.tn_esco_concepts c where c.uri=v.uri);
insert into public.tn_skills(name) select distinct on(lower(label)) label from tn_esco_batch order by lower(label),uri on conflict(search_name) do nothing;
insert into public.tn_esco_concepts(uri,original_label,skill_id) select b.uri,b.label,s.id from tn_esco_batch b join public.tn_skills s on s.search_name=lower(b.label);
commit;"""
        )
    print("Понятий ESCO в базе:", query("select count(*) as n from public.tn_esco_concepts")[0]["n"])


def pilot_staff(email, execute=query):
    address = (email or "").strip().lower()
    if not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", address):
        raise ValueError("Укажите действительный адрес сотрудника через --email.")
    result = execute(
        """with candidates as materialized (
            select u.id from auth.users u where lower(u.email) = """
        + literal(address)
        + """
              and u.email_confirmed_at is not null and u.deleted_at is null
              and (u.banned_until is null or u.banned_until <= now())
        ), staff as (
            insert into public.tn_accounts (id,role)
                select id,'university' from candidates where (select count(*) from candidates) = 1
            on conflict (id) do nothing returning id
        )
        select exists(select from staff) or (
            (select count(*) from candidates) = 1 and exists (
                select from candidates join public.tn_accounts using (id) where role = 'university'
            )
        ) as ok"""
    )
    if not result[0]["ok"]:
        raise ValueError("Нужна одна действующая подтверждённая учётная запись без другой роли Talant.")
    print("Доступ сотрудника Talant выдан для", address)


def site_origin(origin: str) -> str:
    parsed = urlsplit(origin)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or re.search(r"[\s\\*]", origin)
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("Нужен внешний HTTPS origin.")
    return origin.rstrip("/")


def redirect_patch(current: dict, additions: list[str]) -> dict:
    existing = [s.strip() for s in (current.get("uri_allow_list") or "").split(",") if s.strip()]
    missing = [url for url in additions if url not in existing]
    return {"uri_allow_list": ",".join(existing + missing)} if missing else {}


def redirects(origin):
    origin = site_origin(origin)
    config = api("/config/auth")
    update = redirect_patch(
        config, [f"{origin}/accounts/{route}/" for route in ("callback", "recovery", "oauth/callback")]
    )
    if update:
        api("/config/auth", update, "PATCH")
    print("Разрешены адреса возврата Talant на", origin)


def google_credentials(json_path: str | None) -> tuple[str, str]:
    if json_path:
        try:
            document = json.loads(Path(json_path).expanduser().read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError):
            raise ValueError("Не удалось прочитать JSON клиента Google.") from None
        web = document.get("web") if isinstance(document, dict) else None
        if not isinstance(web, dict):
            raise ValueError("Скачайте JSON клиента типа Web application из Google Auth Platform.")
        callback = "https://" + os.environ["SUPABASE_PROJECT_REF"] + ".supabase.co/auth/v1/callback"
        uris = web.get("redirect_uris")
        if not isinstance(uris, list) or callback not in uris:
            raise ValueError(
                "Добавьте в Authorized redirect URIs адрес " + callback + " и скачайте JSON снова."
            )
        client_id, secret = web.get("client_id"), web.get("client_secret")
    else:
        client_id = os.environ.get("GOOGLE_OAUTH_CLIENT_ID")
        secret = os.environ.get("GOOGLE_OAUTH_CLIENT_SECRET")
    if not isinstance(client_id, str) or not re.fullmatch(
        r"[A-Za-z0-9-]+\.apps\.googleusercontent\.com", client_id
    ):
        raise ValueError("Укажите Client ID веб-клиента Google через JSON или GOOGLE_OAUTH_CLIENT_ID.")
    if not isinstance(secret, str) or not re.fullmatch(r"[^\s]+", secret):
        raise ValueError("Укажите Client secret через JSON или GOOGLE_OAUTH_CLIENT_SECRET.")
    return client_id, secret


def google_oauth(origin: str, json_path: str | None = None, rotate_secret: bool = False) -> None:
    callback = site_origin(origin) + "/accounts/oauth/callback/"
    client_id, secret = google_credentials(json_path)
    guards = query(
        """select count(*) = 2 as ready from pg_catalog.pg_trigger
           where not tgisinternal and tgenabled in ('O','A') and (
             (tgrelid = 'auth.users'::regclass and tgname = 'tn_register_account'
              and tgfoid = to_regprocedure('public.tn_register_account()'))
             or (tgrelid = 'auth.identities'::regclass and tgname = 'tn_google_university_identity'
                 and tgfoid = to_regprocedure('public.tn_check_google_identity()'))
           )"""
    )
    if not guards[0]["ready"]:
        raise ValueError(
            "Для Google OAuth нужны действующие триггеры регистрации и проверки домена Talant. "
            "Проверьте миграции в выделенном проекте."
        )
    current = api("/config/auth")
    update = redirect_patch(current, [callback])
    if not current.get("external_google_enabled") or current.get("external_google_client_id") != client_id:
        update.update(
            external_google_enabled=True, external_google_client_id=client_id, external_google_secret=secret
        )
    elif rotate_secret:
        # A saved client secret can be redacted by the Management API.
        update["external_google_secret"] = secret
    if update:
        api("/config/auth", update, "PATCH")
        current = api("/config/auth")
    if (
        not current.get("external_google_enabled")
        or current.get("external_google_client_id") != client_id
        or redirect_patch(current, [callback])
    ):
        raise RuntimeError("Не удалось подтвердить настройки Google OAuth в Supabase.")
    print("Google OAuth включён. Адрес возврата в Talant:", callback)


def resend():
    key = os.environ.get("RESEND_API_KEY", "")
    sender = os.environ.get("TALANT_FROM_EMAIL", "")
    if not key.startswith("re_") or not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", sender):
        raise ValueError("Задайте RESEND_API_KEY и TALANT_FROM_EMAIL на подтверждённом домене.")
    current = api("/config/auth")
    if current.get("smtp_host") not in (None, "", "smtp.resend.com"):
        raise ValueError("В проекте уже настроен другой SMTP. Проверьте его перед заменой.")
    api(
        "/config/auth",
        {
            "smtp_host": "smtp.resend.com",
            "smtp_port": "465",
            "smtp_user": "resend",
            "smtp_pass": key,
            "smtp_admin_email": sender,
            "smtp_sender_name": "TALANT NARXOZ",
        },
        "PATCH",
    )
    saved = api("/config/auth")
    if saved.get("smtp_host") != "smtp.resend.com" or saved.get("smtp_admin_email") != sender:
        raise RuntimeError("Не удалось подтвердить сохранение настроек.")
    print("SMTP Resend настроен. Отправитель:", sender)


def activate_auth():
    query((ROOT / "deploy/native/activate_auth.sql").read_text())
    print("Обработчик регистрации Talant на auth.users включён.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "command",
        choices=[
            "migrate",
            "import-skills",
            "redirects",
            "google-oauth",
            "resend",
            "pilot-staff",
            "activate-auth",
        ],
    )
    parser.add_argument("--site-url")
    parser.add_argument("--client-json", help="Путь к JSON клиента Google типа Web application")
    parser.add_argument(
        "--rotate-secret", action="store_true", help="Обновить секрет действующего клиента Google"
    )
    parser.add_argument("--email", help="Подтверждённая почта существующего участника закрытого пилота")
    parser.add_argument(
        "--closed-pilot", action="store_true", help="Не устанавливать триггер на общую auth.users"
    )
    args = parser.parse_args()
    try:
        if args.command == "migrate":
            migrate(args.closed_pilot)
        elif args.command == "activate-auth":
            activate_auth()
        elif args.command == "pilot-staff":
            pilot_staff(args.email)
        elif args.command == "redirects":
            redirects(args.site_url or os.environ["TALANT_SITE_URL"])
        elif args.command == "google-oauth":
            if args.closed_pilot:
                raise ValueError("В закрытом пилоте с общей авторизацией включение Google OAuth недоступно.")
            google_oauth(args.site_url or os.environ["TALANT_SITE_URL"], args.client_json, args.rotate_secret)
        else:
            {"migrate": migrate, "import-skills": import_esco, "resend": resend}[args.command]()
    except (ValueError, RuntimeError, KeyError) as problem:
        sys.exit(str(problem))
