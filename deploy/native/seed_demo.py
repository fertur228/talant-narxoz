"""Заполнить выделенный локальный Supabase демонстрационными данными без отправки писем."""

import json
import os
import subprocess
import sys
from datetime import datetime, timedelta
from functools import partial
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

import psycopg
from create_staff import NoRedirect
from psycopg.conninfo import conninfo_to_dict

PROJECT = "talant-pages-local"
API = "http://127.0.0.1:57321"
PASSWORD = "Talant-Demo-2026!"
MARKER = "talant-pages-local/demo-v1"
ACCOUNTS = {
    "student": "student@narxoz.kz",
    "company": "company@example.test",
    "university": "staff@narxoz.kz",
}


def local_database():
    hosts = {"localhost", "127.0.0.1", "::1"}
    origins = {API, "http://localhost:57321", "http://[::1]:57321"}
    if os.environ.get("SUPABASE_URL", "").rstrip("/") not in origins:
        raise ValueError("Нужен локальный SUPABASE_URL выделенного проекта на порту 57321.")
    db = conninfo_to_dict(os.environ.get("SUPABASE_DB_URL", ""))
    if (
        db.get("host") not in hosts
        or db.get("port") != "57322"
        or db.get("dbname") != "postgres"
        or db.keys() - {"host", "port", "dbname", "user", "password"}
    ):
        raise ValueError("Нужен прямой локальный SUPABASE_DB_URL базы postgres на порту 57322.")
    for component, port, published in [("db", "5432/tcp", "57322"), ("kong", "8000/tcp", "57321")]:
        template = (
            '{{index .Config.Labels "com.supabase.cli.project"}} {{(index (index .NetworkSettings.Ports "'
            + port
            + '") 0).HostPort}}'
        )
        actual = subprocess.check_output(
            ["docker", "inspect", "--format", template, f"supabase_{component}_{PROJECT}"], text=True
        ).strip()
        if actual != f"{PROJECT} {published}":
            raise ValueError("Запустите проект talant-pages-local командой supabase start.")
    return psycopg.connect(**db, hostaddr="127.0.0.1", connect_timeout=5)


def post(path, key, data, token=None):
    headers = {"apikey": key, "Content-Type": "application/json"}
    if token or not key.startswith(("sb_secret_", "sb_publishable_")):
        headers["Authorization"] = "Bearer " + (token or key)
    req = Request(API + path, json.dumps(data).encode(), headers)
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(req, timeout=12) as res:
            raw = res.read()
            return json.loads(raw) if raw else None
    except HTTPError as error:
        raise ValueError(f"Локальный Supabase вернул HTTP {error.code} для {path}.") from None
    except URLError:
        raise ValueError("Локальный Supabase недоступен.") from None


def call_rpc(token, name, **args):
    return post("/rest/v1/rpc/" + name, os.environ["SUPABASE_PUBLISHABLE_KEY"], args, token)


def demo_accounts(db):
    db.execute("select pg_advisory_xact_lock(28535,8)")
    (enabled,) = db.execute("""
        select exists(select from pg_trigger where tgrelid='auth.users'::regclass
          and tgname='tn_register_account' and tgenabled in ('O','A'))
    """).fetchone()
    if not enabled:
        raise ValueError("Нужна полная локальная установка с активным триггером регистрации.")
    existing = dict(
        db.execute(
            "select lower(email), raw_app_meta_data->>'talant_demo' from auth.users where lower(email)=any(%s)",
            (list(ACCOUNTS.values()),),
        ).fetchall()
    )
    for email, marker in existing.items():
        if marker != MARKER:
            raise ValueError(
                f"Адрес {email} уже занят обычным аккаунтом. Выберите отдельный локальный стенд."
            )
    admin, public = os.environ["SUPABASE_SERVICE_ROLE_KEY"], os.environ["SUPABASE_PUBLISHABLE_KEY"]
    sessions = {}
    for role, email in ACCOUNTS.items():
        if email not in existing:
            post(
                "/auth/v1/admin/users",
                admin,
                {
                    "email": email,
                    "password": PASSWORD,
                    "email_confirm": True,
                    "app_metadata": {"talant_demo": MARKER, "talant_staff": role == "university"},
                    "user_metadata": {"talant_app": "talant", "talant_role": role}
                    if role != "university"
                    else {},
                },
            )
        session = post("/auth/v1/token?grant_type=password", public, {"email": email, "password": PASSWORD})
        rpc = partial(call_rpc, session["access_token"])
        if session["user"]["app_metadata"].get("talant_demo") != MARKER or rpc("tn_role") != role:
            raise ValueError(f"Проверьте назначение роли для демонстрационного аккаунта {email}.")
        sessions[role] = (rpc, UUID(session["user"]["id"]))
    return sessions


def seed(sessions):
    student, sid = sessions["student"]
    company, cid = sessions["company"]
    staff, _ = sessions["university"]
    figma = student("tn_add_skill", p_name="Figma")[0]["id"]
    if student("tn_student_profile") is None:
        student(
            "tn_save_student",
            p_data={
                "handle": student("tn_my_handle"),
                "full_name": "Алина Нурбекова",
                "course": 3,
                "faculty": "ШЦТ",
                "specialty": "Digital Management and Design",
                "search_status": "internship",
                "open_projects": True,
                "bio": "Исследую студенческие сервисы и проектирую интерфейсы.",
                "avatar_frame": "internship",
            },
            p_skills=[figma],
        )
    for kind, fields in [
        (
            "project",
            {
                "title": "Навигатор по студенческим клубам",
                "status": "done",
                "description": "Провела интервью и собрала прототип каталога клубов.",
            },
        ),
        (
            "certificate",
            {"title": "Дизайн интерфейсов", "issuer": "Школа цифровых технологий", "issued_on": "2025-06-12"},
        ),
    ]:
        entry_id = str(uuid5(sid, "talant-demo/" + kind))
        if student("tn_my_entry", p_id=entry_id) is None:
            student("tn_save_entry", p_id=entry_id, p_kind=kind, p_data=fields, p_skills=[figma])

    mine = company("tn_companies", p_mode="mine")["items"]
    employer = (
        mine[0]["id"]
        if mine
        else company(
            "tn_save_employer",
            p_id=None,
            p_data={
                "name": "Qanat Digital",
                "description": "Учебная студия цифровых продуктов.",
                "contact": ACCOUNTS["company"],
            },
        )
    )
    if not mine or mine[0]["approval"] != "approved":
        staff("tn_review_employer", p_id=employer, p_approval="approved")
    job_id = str(uuid5(cid, "talant-demo/internship"))
    today = datetime.now(ZoneInfo("Asia/Almaty")).date()
    deadline = (today + timedelta(days=30)).isoformat()
    jobs = company("tn_jobs", p_scope="manage", p_id=job_id)["items"]
    if not jobs:
        company(
            "tn_save_job",
            p_id=job_id,
            p_create=True,
            p_skills=[figma],
            p_data={
                "title": "Стажёр UX/UI-дизайнер",
                "tasks": "Прототипировать интерфейсы студенческих сервисов.",
                "requirements": "Уверенное владение Figma.",
                "kind": "internship",
                "employment": "part",
                "work_format": "hybrid",
                "city": "Алматы",
                "deadline": deadline,
                "channel": "email",
                "destination": ACCOUNTS["company"],
            },
        )
    elif jobs[0]["deadline"] < today.isoformat():
        company("tn_job_action", p_id=job_id, p_action="extend", p_deadline=deadline)
    if jobs and jobs[0]["hidden"]:
        staff("tn_job_action", p_id=job_id, p_action="restore")
    company("tn_job_action", p_id=job_id, p_action="publish")
    if student("tn_jobs", p_id=job_id)["total"] != 1:
        raise ValueError("Учебная вакансия отсутствует в выдаче студента.")


if __name__ == "__main__":
    try:
        with local_database() as db:
            seed(demo_accounts(db))
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError, psycopg.Error) as error:
        sys.exit(str(error))
    print("Три демонстрационных аккаунта, портфолио и опубликованная стажировка готовы.")
