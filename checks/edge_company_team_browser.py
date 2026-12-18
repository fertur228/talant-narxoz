"""Verify company invitations in Chromium against local Pages, GoTrue and PostgreSQL."""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import UUID, uuid4

import psycopg
from dotenv import dotenv_values
from playwright.sync_api import expect, sync_playwright
from psycopg.rows import dict_row
from psycopg.sql import SQL, Literal


class ApiError(RuntimeError):
    def __init__(self, status, result):
        self.status = status
        self.code = result.get("code")
        super().__init__(result.get("message") or result.get("error_description") or "API request failed")


class Fixtures:
    def __init__(self, site, api, public_key, admin_key, query):
        self.site, self.api = site.rstrip("/"), api.rstrip("/")
        self.public_key, self.admin_key, self.query = public_key, admin_key, query
        self.marker = "team-" + uuid4().hex[:12]
        self.password = secrets.token_urlsafe(25)
        self.accounts = {}
        self.employers = set()
        self.local_publications = set()

    def allow_local_publication(self, employer, job):
        assert all(urlsplit(url).hostname in {"127.0.0.1", "localhost", "::1"} for url in (self.site, self.api))
        assert employer in self.employers and self.db(
            "select id from public.tn_vacancies where id={} and employer_id={} and author_id={} and state='draft'",
            job, employer, self.accounts["staff"]["id"])
        self.local_publications.add(job)

    def db(self, template, *args):
        return self.query(SQL(template).format(*(Literal(str(v)) for v in args)).as_string())

    def request(self, path, body=None, *, admin=False, token=None, method="POST"):
        key = self.admin_key if admin else self.public_key
        headers = {"apikey": key}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = "Bearer " + token
        elif admin and not key.startswith("sb_secret_"):
            headers["Authorization"] = "Bearer " + key
        request = Request(self.api + path, method=method, headers=headers,
                          data=json.dumps(body).encode() if body is not None else None)
        try:
            with urlopen(request, timeout=40) as response:
                raw = response.read()
        except HTTPError as error:
            raise ApiError(error.code, json.loads(error.read())) from None
        return json.loads(raw) if raw else None

    def rpc(self, person, name, **params):
        return self.request("/rest/v1/rpc/" + name, params, token=self.accounts[person]["token"])

    def account(self, person, role="company", *, confirmed=True):
        domain = "narxoz.kz" if role == "student" else "example.org"
        email = f"{self.marker}-{person}@{domain}"
        metadata = {"talant_company_team_qa": self.marker}
        if role == "university":
            metadata["talant_staff"] = True
        account = self.request("/auth/v1/admin/users", {
            "email": email, "password": self.password, "email_confirm": confirmed, "app_metadata": metadata,
            "user_metadata": {} if role == "university" else {"talant_app": "talant", "talant_role": role},
        }, admin=True)
        self.accounts[person] = {"id": str(UUID(account["id"])), "email": email}
        if confirmed:
            self.get_token(person)
        return email

    def get_token(self, person):
        row = self.accounts[person]
        result = self.request("/auth/v1/token?grant_type=password", {"email": row["email"], "password": self.password})
        row["token"] = result["access_token"]

    def make_employer(self, person, tag, *, partner):
        value = {"name": "Тестовая компания " + tag + " " + self.marker,
                 "description": "Временная компания для проверки приглашений.", "contact": "test@example.invalid"}
        ident = str(UUID(self.rpc(person, "tn_save_employer", p_id=str(uuid4()), p_data=value, p_partner=partner)))
        self.employers.add(ident)
        return ident, value["name"]

    def invite(self, employer, email):
        return self.rpc("staff", "tn_invite_representative", p_employer=employer, p_email=email)

    def cleanup(self):
        # Exact synthetic account ownership and marker are checked again before cleanup.
        for row in self.accounts.values():
            assert self.db("select id from auth.users where id={} and email={} and raw_app_meta_data->>'talant_company_team_qa'={}",
                           row["id"], row["email"], self.marker)
            # A request can commit even if the browser loses the response containing the employer ID.
            recovered = self.db("select id from public.tn_employers where (partner_created_by={} or representative_id={}) "
                                "and right(name,length({}))={}", row["id"], row["id"], self.marker, self.marker)
            self.employers.update(str(item["id"]) for item in recovered)
        for eid in self.employers:
            rows = self.db("select name from public.tn_employers where id={}", eid)
            assert len(rows) == 1 and self.marker in rows[0]["name"]
            for row in self.db("select id,state,author_id from public.tn_vacancies where employer_id={}", eid):
                assert str(row["author_id"]) in {str(a["id"]) for a in self.accounts.values()}
                assert row["state"] == "draft" or str(row["id"]) in self.local_publications
            self.db("delete from public.tn_vacancies where employer_id={}", eid)
            self.db("delete from public.tn_employers where id={}", eid)
            assert not self.db("select id from public.tn_employers where id={}", eid)
        for row in self.accounts.values():
            # Remove bytes through Storage so catalog records and stored objects stay consistent.
            files = self.db("select name from storage.objects where bucket_id='tn-private' and split_part(name,'/',1)={}", row["id"])
            for item in files:
                folder, filename = item["name"].split("/")
                assert folder == row["id"] and str(UUID(filename)) == filename
                try:
                    self.request("/storage/v1/object/tn-private/" + item["name"], admin=True, method="DELETE")
                except ApiError as error:
                    if error.status != 404:
                        raise
            assert not self.db("select id from storage.objects where bucket_id='tn-private' and split_part(name,'/',1)={}", row["id"])
            self.request("/auth/v1/admin/users/" + row["id"], admin=True, method="DELETE")
            assert not self.db("select id from auth.users where id={}", row["id"])


def must_deny(callback, *, expected=(400, 401, 403, 404, 409)):
    try:
        callback()
    except ApiError as error:
        assert error.status in expected and error.code != "PGRST202", (error.status, error.code, str(error))
    else:
        raise AssertionError("This role or revoked invitation unexpectedly received access.")


def members(fx, employer):
    return fx.rpc("staff", "tn_company_team", p_employer=employer)["members"]


def invite_checks(fx, employer):
    company_a = fx.accounts["representative"]["email"]
    foreign_id, _ = fx.make_employer("outsider", "чужая", partner=False)
    fx.account("student", "student")
    fx.account("unverified", confirmed=False)
    unknown = fx.marker + "-not-registered@example.org"
    for _ in range(2):
        invite = fx.invite(employer, unknown)
    assert not fx.db("select id from auth.users where email={}", unknown)
    pending = fx.rpc("staff", "tn_company_team", p_employer=employer)["invites"]
    assert sum(i["email"] == unknown for i in pending) == 1
    fx.rpc("staff", "tn_cancel_company_invite", p_id=invite)

    # A different real email or a student role cannot accept another person's invite.
    intended = fx.invite(employer, company_a.upper())
    assert intended in [i["id"] for i in fx.rpc("representative", "tn_my_company_invites")]
    assert intended not in [i["id"] for i in fx.rpc("outsider", "tn_my_company_invites")]
    must_deny(lambda: fx.rpc("outsider", "tn_accept_company_invite", p_id=intended))
    must_deny(lambda: fx.rpc("student", "tn_accept_company_invite", p_id=intended))
    must_deny(lambda: fx.rpc("outsider", "tn_company_team", p_employer=employer))
    must_deny(lambda: fx.rpc("representative", "tn_invite_representative", p_employer=employer, p_email=unknown))
    student_email = fx.accounts["student"]["email"]
    try:
        student_invite = fx.invite(employer, student_email)
    except ApiError as error:
        assert error.status in (400, 403) and error.code != "PGRST202"
    else:
        must_deny(lambda: fx.rpc("student", "tn_accept_company_invite", p_id=student_invite))
    fx.rpc("staff", "tn_cancel_company_invite", p_id=intended)
    must_deny(lambda: fx.rpc("representative", "tn_accept_company_invite", p_id=intended))
    expired = fx.invite(employer, company_a)
    fx.db("update public.tn_company_invites set created_at=now()-interval '31 days', expires_at=now()-interval '1 day' "
          "where id={} and employer_id={} and email={}", expired, employer, company_a)
    assert expired not in [i["id"] for i in fx.rpc("representative", "tn_my_company_invites")]
    must_deny(lambda: fx.rpc("representative", "tn_accept_company_invite", p_id=expired))
    replacement = fx.invite(employer, company_a)
    assert replacement != expired
    fx.rpc("staff", "tn_cancel_company_invite", p_id=replacement)

    # Unconfirmed email cannot sign in to GoTrue. Confirm this synthetic address via admin, without sending mail.
    email = fx.accounts["unverified"]["email"]
    unverified = fx.invite(employer, email)
    must_deny(lambda: fx.get_token("unverified"))
    fx.request("/auth/v1/admin/users/" + fx.accounts["unverified"]["id"], {"email_confirm": True}, method="PUT", admin=True)
    fx.get_token("unverified")
    assert unverified in [i["id"] for i in fx.rpc("unverified", "tn_my_company_invites")]
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(fx.rpc, "unverified", "tn_accept_company_invite", p_id=unverified) for _ in range(2)]
        outcomes = []
        for future in futures:
            try:
                outcomes.append(future.result())
            except ApiError as error:
                assert error.status in (400, 403, 409)
    assert outcomes and set(outcomes) == {employer}
    assert sum(m["id"] == fx.accounts["unverified"]["id"] for m in members(fx, employer)) == 1
    fx.rpc("staff", "tn_remove_representative", p_employer=employer, p_user=fx.accounts["unverified"]["id"])
    assert not fx.rpc("unverified", "tn_companies", p_mode="mine")["items"]

    other = fx.accounts["outsider"]["email"]
    wrong_team = fx.invite(employer, other)
    must_deny(lambda: fx.rpc("outsider", "tn_accept_company_invite", p_id=wrong_team))
    assert [r["id"] for r in fx.rpc("outsider", "tn_companies", p_mode="mine")["items"]] == [foreign_id]
    fx.rpc("staff", "tn_cancel_company_invite", p_id=wrong_team)
    must_deny(lambda: fx.rpc("outsider", "tn_student_catalog", p_query=fx.marker))
    fx.rpc("staff", "tn_review_employer", p_id=foreign_id, p_approval="approved")
    fx.rpc("outsider", "tn_student_catalog", p_query=fx.marker)

    # Two invitations from different companies can arrive together. The recipient belongs to exactly one.
    racer = fx.account("racer")
    competing = [fx.invite(eid, racer) for eid in (employer, foreign_id)]
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(fx.rpc, "racer", "tn_accept_company_invite", p_id=key) for key in competing]
        accepted = []
        for future in futures:
            try:
                accepted.append(future.result())
            except ApiError as error:
                assert error.status in (400, 403, 409)
    assert len(accepted) == 1
    assert [r["id"] for r in fx.rpc("racer", "tn_companies", p_mode="mine")["items"]] == accepted
    fx.rpc("staff", "tn_remove_representative", p_employer=accepted[0], p_user=fx.accounts["racer"]["id"])

    # Self-registration retains its approved status, but the removed primary no longer has directory access.
    fx.rpc("staff", "tn_remove_representative", p_employer=foreign_id, p_user=fx.accounts["outsider"]["id"])
    assert not fx.rpc("outsider", "tn_companies", p_mode="mine")["items"]
    must_deny(lambda: fx.rpc("outsider", "tn_student_catalog", p_query=fx.marker))
    rejoin = fx.invite(foreign_id, other)
    assert fx.rpc("outsider", "tn_accept_company_invite", p_id=rejoin) == foreign_id


def local_fixture(args):
    cfg = dotenv_values(args.env)
    for value in (args.site, cfg["SUPABASE_URL"], cfg["SUPABASE_DB_URL"]):
        if urlsplit(value).hostname not in {"127.0.0.1", "localhost", "::1"}:
            raise ValueError("Для проверки нужны локальные Pages, Supabase и база данных.")

    def query(sql):
        with psycopg.connect(cfg["SUPABASE_DB_URL"], autocommit=True, row_factory=dict_row) as connection:
            result = connection.execute(sql)
            return result.fetchall() if result.description else []

    return Fixtures(args.site, cfg["SUPABASE_URL"], cfg.get("SUPABASE_PUBLISHABLE_KEY") or cfg["SUPABASE_ANON_KEY"],
                    cfg["SUPABASE_SERVICE_ROLE_KEY"], query)


def launch_browser(playwright):
    engine = os.getenv("TALANT_BROWSER", "chrome")
    return playwright.webkit.launch() if engine == "webkit" else playwright.chromium.launch(channel=engine)


def browser_tools(fx, browser, output=None):
    expect.set_options(timeout=15000)
    errors, mail_calls = [], []
    allowed = {urlsplit(fx.api).hostname, urlsplit(fx.site).hostname}

    def context(person=None):
        ctx = browser.new_context(locale="ru-RU", viewport={"width": 1440, "height": 900})

        def allow(route):
            url = urlsplit(route.request.url)
            if url.hostname not in allowed:
                return route.abort()
            if url.path in {"/auth/v1/signup", "/auth/v1/invite", "/auth/v1/otp", "/auth/v1/recover"}:
                mail_calls.append(url.path)
                return route.abort()
            if url.path.endswith("/rpc/tn_job_action") and route.request.method == "POST":
                action = route.request.post_data_json or {}
                if action.get("p_action") != "publish" or action.get("p_id") not in fx.local_publications:
                    return route.abort()
            route.continue_()

        ctx.route("**/*", allow)
        page = ctx.new_page()
        page.set_default_timeout(22000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        if person:
            page.goto(fx.site + "/accounts/login/")
            page.locator("[name=email]").fill(fx.accounts[person]["email"])
            page.locator("[name=password]").fill(fx.password)
            page.locator("main form button[type=submit]").press("Enter")
            expect(page.get_by_role("button", name="Выйти", exact=True)).to_be_visible()
        return page

    def widths(page, name):
        # Capture the stable screen once the previous action's feedback has cleared.
        expect(page.locator(".tn-toast-entry")).to_have_count(0, timeout=16000)
        for width in (360, 768, 1440):
            page.set_viewport_size({"width": width, "height": 900})
            page.evaluate("document.fonts.ready")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), (name, width)
            if output:
                output.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(output / f"{name}-{width}.png"))

    return context, widths, errors, mail_calls


def browser_flow(fx, browser, output=None, check_colleague=True):
    context, widths, errors, mail_calls = browser_tools(fx, browser, output)
    signup = context()
    signup.goto(fx.site + "/accounts/register/")
    signup.get_by_role("radio", name="Компания", exact=True).check()
    expect(signup.get_by_role("radio", name="Компания", exact=True)).to_be_checked()
    expect(signup.locator("[name=email]")).to_be_visible()
    signup.context.close()

    staff = context("staff")
    staff.on("dialog", lambda dialog: dialog.accept())
    staff.goto(fx.site + "/jobs/companies/")
    staff.get_by_role("link", name="Создать компанию").press("Enter")
    company_name = "Партнёр браузерной проверки " + fx.marker
    partner = staff.locator("#tj-company")
    for field, value in {"name": company_name, "description": "Временная тестовая компания.",
                         "contact": "test@example.invalid"}.items():
        partner.locator("[name=" + field + "]").fill(value)
    with staff.expect_response(lambda r: "/rpc/tn_save_employer" in r.url and r.request.method == "POST") as created:
        partner.locator("button[type=submit]").press("Enter")
    assert created.value.ok
    employer = str(UUID(created.value.json()))
    fx.employers.add(employer)
    staff.locator("[name=q]").fill(company_name)
    staff.get_by_role("button", name="Найти", exact=True).press("Enter")
    company_card = staff.locator("#employer-" + employer)
    create_path = "/jobs/create/?company=" + employer
    expect(company_card.get_by_role("link", name="Создать вакансию")).to_have_attribute("href", create_path)
    company_card.get_by_text("Представители", exact=True).press("Enter")
    expect(staff.get_by_role("link", name="Создать вакансию")).to_have_attribute("href", create_path)
    staff.get_by_role("link", name="Создать вакансию").press("Enter")
    expect(staff.locator("[data-employer-id]")).to_have_value(employer)
    expect(staff.locator("[data-employer-name]")).to_have_value(company_name)
    staff.go_back()
    email = fx.accounts["representative"]["email"]
    entry = staff.locator("main input[type=email]")
    expect(entry).to_be_visible()
    entry.fill(email.upper())
    with staff.expect_response(lambda r: "/rpc/tn_invite_representative" in r.url and r.request.method == "POST") as sent:
        entry.locator("xpath=ancestor::form[1]").locator('button[type=submit]').press("Enter")
    assert sent.value.ok and UUID(sent.value.json())
    expect(staff.get_by_text(email, exact=True)).to_be_visible()
    widths(staff, "university-team")

    representative = context("representative")
    representative.goto(fx.site + "/jobs/company/")
    accept = representative.get_by_role("button", name="Принять приглашение")
    expect(accept).to_be_visible()
    pending_row = staff.locator("li").filter(has=staff.get_by_text(email, exact=True))
    with staff.expect_response(lambda r: "/rpc/tn_cancel_company_invite" in r.url and r.request.method == "POST") as canceled:
        pending_row.get_by_role("button", name="Отозвать", exact=True).press("Enter")
    assert canceled.value.ok
    expect(staff.get_by_text(email, exact=True)).to_have_count(0)
    representative.reload()
    expect(representative.locator("#tj-company [name=name]")).to_be_visible()
    expect(accept).to_have_count(0)
    entry.fill(email)
    entry.locator("xpath=ancestor::form[1]").get_by_role("button", name="Пригласить", exact=True).press("Enter")
    expect(staff.get_by_text(email, exact=True)).to_be_visible()
    representative.reload()
    expect(accept).to_be_visible()
    widths(representative, "company-invitation")
    accept.press("Enter")
    expect(representative.locator("#tj-company [name=name]")).to_have_value(company_name)
    expect(accept).to_have_count(0)
    assert [r["id"] for r in fx.rpc("representative", "tn_companies", p_mode="mine")["items"]] == [employer]
    representative.goto(fx.site + "/jobs/manage/")
    representative.get_by_role("link", name="Создать вакансию", exact=True).press("Enter")
    form = representative.locator("#tj-job")
    expect(form).to_be_visible()
    assert form.locator("[data-employer-name]").count() == 0
    title = "Приватный черновик " + fx.marker
    for key, value in {"title": title, "tasks": "Планировать события.", "requirements": "Опыт командной работы.",
                       "destination": "https://example.invalid/private-draft"}.items():
        form.locator("[name=" + key + "]").fill(value)
    for key, value in {"kind": "job", "employment": "part", "work_format": "remote", "channel": "form"}.items():
        form.locator("[name=" + key + "]").select_option(value)
    with representative.expect_response(lambda r: "/rpc/tn_save_job" in r.url and r.request.method == "POST") as saved:
        form.locator('button[type=submit]').press("Enter")
    assert saved.value.ok
    job_id = str(UUID(saved.value.json()))
    expect(representative.locator("#vacancy-" + job_id)).to_contain_text("Черновик")
    row = fx.rpc("staff", "tn_jobs", p_scope="detail", p_id=job_id)["items"][0]
    assert row["employer_id"] == employer and row["state"] == "draft"

    if check_colleague:
        colleague = fx.accounts["colleague"]
        other_invite = fx.invite(employer, colleague["email"])
        fx.rpc("colleague", "tn_accept_company_invite", p_id=other_invite)
        assert len(members(fx, employer)) == 2
        record = fx.rpc("colleague", "tn_jobs", p_scope="detail", p_id=job_id)["items"][0]
        assert record["can_edit"] and record["employer_id"] == employer
        data = {key: record[key] for key in ("title", "tasks", "requirements", "kind", "employment", "work_format",
                                              "channel", "destination", "deadline")}
        data["intro"] = "Уточнение от второго представителя."
        fx.rpc("colleague", "tn_save_job", p_id=job_id, p_data=data, p_skills=[], p_create=False)
        assert not fx.rpc("outsider", "tn_jobs", p_scope="detail", p_id=job_id)["items"]
        must_deny(lambda: fx.rpc("outsider", "tn_save_job", p_id=job_id, p_data=data, p_skills=[], p_create=False))
        staff_job = str(UUID(fx.rpc("staff", "tn_save_job", p_id=str(uuid4()), p_skills=[], p_create=True,
                                     p_data={**data, "employer_id": employer, "title": "Публикация университета " + fx.marker})))
        staff_record = fx.rpc("colleague", "tn_jobs", p_scope="detail", p_id=staff_job)["items"][0]
        assert not staff_record["can_edit"]
        must_deny(lambda: fx.rpc("colleague", "tn_save_job", p_id=staff_job, p_data=data, p_skills=[], p_create=False))

    representative.locator("#vacancy-" + job_id).get_by_role("link", name="Редактировать").click()
    title_field = representative.locator('#tj-job [name=title]')
    expect(title_field).to_have_value(title)
    title_field.fill("Попытка сохранить после отзыва")
    staff.reload()
    team_entry = staff.get_by_text(email, exact=True)
    expect(team_entry).to_be_visible()
    remove = team_entry.locator("xpath=ancestor::*[.//button][1]").get_by_role("button", name=re.compile("Отключить|Удалить|Отозвать|Снять|Убрать"))
    with staff.expect_response(lambda r: "/rpc/tn_remove_representative" in r.url and r.request.method == "POST") as result:
        remove.press("Enter")
    assert result.value.ok
    assert not fx.rpc("representative", "tn_companies", p_mode="mine")["items"]
    with representative.expect_response(lambda r: "/rpc/tn_save_job" in r.url and r.request.method == "POST") as revoked_save:
        representative.locator('#tj-job button[type=submit]').click()
    assert not revoked_save.value.ok
    expect(title_field).to_have_value("Попытка сохранить после отзыва")
    assert fx.rpc("staff", "tn_jobs", p_scope="detail", p_id=job_id)["items"][0]["title"] == title
    assert not fx.rpc("representative", "tn_jobs", p_scope="detail", p_id=job_id)["items"]
    if check_colleague:
        assert fx.rpc("colleague", "tn_jobs", p_scope="detail", p_id=job_id)["items"][0]["can_edit"]
    representative.on("dialog", lambda dialog: dialog.accept())
    representative.get_by_role("link", name="Мои вакансии", exact=True).click()
    expect(representative.get_by_role("heading", name="Мои вакансии", exact=True)).to_be_visible()
    expect(representative.locator("#vacancy-" + job_id)).to_have_count(0)
    representative.context.close()
    staff.context.close()
    assert not errors and not mail_calls, (errors, mail_calls)


def run(fx, *, full=True, output=None):
    try:
        fx.account("staff", "university")
        fx.account("representative")
        if full:
            employer, _ = fx.make_employer("staff", "партнёр", partner=True)
            fx.account("colleague")
            fx.account("outsider")
            invite_checks(fx, employer)
            print("PASS: verified email, company role, cancellation, parallel acceptance, foreign membership and no Auth provisioning.")
        with sync_playwright() as pw:
            browser = launch_browser(pw)
            browser_flow(fx, browser, output, check_colleague=full)
            browser.close()
        print("PASS: university invite, company acceptance, company-bound private draft and revocation, 360/768/1440.")
    finally:
        fx.cleanup()
        print("Verified cleanup of test accounts, their invitations, companies and private drafts.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", default="http://127.0.0.1:8788")
    parser.add_argument("--env", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    options = parser.parse_args()
    run(local_fixture(options), output=options.output)
