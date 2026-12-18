"""Проверить браузерный PKCE-вход на локальном стенде, подменив экран Google.

Одноразовый код выпускает настоящий локальный GoTrue по ссылке из Mailpit с тем же
code_challenge, который отправил браузер. Обмен кода, сессия и роли не подменяются.
"""

from __future__ import annotations

import argparse
import html
import os
import re
import secrets
import time
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID, uuid4

from dotenv import dotenv_values
from edge_auth_browser import LOOPBACK, clean_up, local, login, logout
from playwright.sync_api import APIRequestContext, Page, Request, expect, sync_playwright


def read_code(request: APIRequestContext, api: str, mailpit: str, email: str) -> str:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        listing = request.get(mailpit + "/api/v1/search?" + urlencode({"query": "to:" + email}))
        assert listing.ok
        for message in listing.json().get("messages", []):
            body = request.get(f"{mailpit}/api/v1/message/{message['ID']}").json()["HTML"]
            for href in re.findall(r'href=["\']([^"\']+)["\']', body, re.I):
                link = html.unescape(href)
                if urlsplit(link)[:3] != urlsplit(api + "/auth/v1/verify")[:3]:
                    continue
                verified = request.get(link, max_redirects=0)
                assert verified.status in (302, 303)
                codes = parse_qs(urlsplit(verified.headers["location"]).query).get("code")
                if codes:
                    return codes[0]
        time.sleep(0.1)
    raise AssertionError("Локальная почта не вернула одноразовый код PKCE.")


def pkce_challenge(authorize_url: str, site: str, api: str) -> str:
    parts = urlsplit(authorize_url)
    assert parts[:3] == urlsplit(api + "/auth/v1/authorize")[:3]
    params = parse_qs(parts.query)
    assert params["provider"] == ["google"]
    assert params["redirect_to"] == [site + "/accounts/oauth/callback/"]
    assert params["code_challenge_method"][0].upper() == "S256"
    challenge = params["code_challenge"][0]
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", challenge)
    return challenge


def check_launch_error(page: Page, form_url: str) -> None:
    # Hold the SDK at S256 generation so the pending and failure states are deterministic.
    page.evaluate("""() => {
        const original = crypto.subtle.digest;
        window.digestCalls = 0;
        crypto.subtle.digest = () => new Promise((_, reject) => {
            window.digestCalls++;
            window.failDigest = () => {
                crypto.subtle.digest = original;
                reject(new Error('PKCE test'));
            };
        });
    }""")
    email = page.get_by_label("Электронная почта")
    email.fill("typed@example.test")
    google = page.get_by_role("button", name=re.compile("Google"))
    google.press("Enter")
    page.wait_for_function("window.digestCalls === 1")
    expect(google).to_be_disabled()
    expect(google).to_have_text("Открываем Google…")
    expect(page.get_by_text("Открываем Google…", exact=True)).to_have_count(1)
    assert page.url == form_url
    google.evaluate("button => button.click()")
    assert page.evaluate("window.digestCalls") == 1
    page.evaluate("window.failDigest()")
    expect(google).to_be_enabled()
    expect(page.locator(".social-login [role=alert]")).to_contain_text("Не удалось открыть Google")
    expect(google).to_be_focused()
    expect(email).to_have_value("typed@example.test")
    assert page.url == form_url


def start_oauth(page: Page, site: str, api: str, path: str, *, company: bool = False) -> str:
    form_url = site + path
    page.goto(form_url)
    button = page.get_by_role("button", name=re.compile("Google"))
    expect(button).to_be_visible()
    assert button.locator("img").evaluate("image => image.decode().then(() => image.naturalWidth > 0)")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    if company:
        page.get_by_role("radio", name="Компания").check()
    check_launch_error(page, form_url)

    documents = []

    def record_document(req: Request) -> None:
        if req.is_navigation_request() and req.frame == page.main_frame:
            documents.append(urlsplit(req.url)[:3])

    authorize = urlsplit(api + "/auth/v1/authorize")[:3]
    challenges = []
    page.on("request", record_document)
    try:
        for attempt in range(2):
            if attempt:
                page.go_back(wait_until="commit")
                expect(page).to_have_url(form_url)
                expect(button).to_be_enabled()
                if company:
                    expect(page.get_by_role("radio", name="Компания")).to_be_checked()
            documents.clear()
            button.focus()
            button.press("Enter")
            page.wait_for_url(lambda url: urlsplit(url)[:3] == authorize)
            assert documents == [authorize], f"Ожидался один прямой переход в Supabase; получено: {documents}"
            challenges.append(pkce_challenge(page.url, site, api))
    finally:
        page.remove_listener("request", record_document)
    assert challenges[0] != challenges[1], "При повторной попытке нужен новый PKCE challenge."
    return challenges[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env", required=True, type=Path)
    parser.add_argument("--site", default="http://127.0.0.1:8788")
    args = parser.parse_args()
    cfg = {**os.environ, **dotenv_values(args.env)}
    site = local(args.site)
    api = cfg["SUPABASE_URL"] = local(cfg["SUPABASE_URL"])
    mailpit = cfg["SUPABASE_MAILPIT_URL"] = local(cfg["SUPABASE_MAILPIT_URL"])
    admin = cfg["SUPABASE_SERVICE_ROLE_KEY"]
    admin_headers = {"apikey": admin}
    if not admin.startswith("sb_secret_"):
        admin_headers["Authorization"] = "Bearer " + admin

    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel=os.environ.get("TALANT_BROWSER", "chrome"),
            headless=True,
            ignore_default_args=["--disable-back-forward-cache"],
        )
        for width, role, home, content in (
            (360, "student", "/students/profile/", "#student-editor"),
            (768, "company", "/jobs/company/", "#tj-company"),
            (1440, "university", "/students/catalog/", "#catalog-search"),
        ):
            ctx = browser.new_context(viewport={"width": width, "height": 900}, locale="ru-RU")
            ctx.route(
                "**/*", lambda r: r.continue_() if urlsplit(r.request.url).hostname in LOOPBACK else r.abort()
            )
            enabled = True
            ctx.route(
                api + "/auth/v1/settings*",
                lambda r: r.fulfill(json={"external": {"google": enabled}}),
            )
            ctx.route(
                api + "/auth/v1/authorize?*",
                lambda r: r.fulfill(content_type="text/html", body="Google (тест)"),
            )
            page = ctx.new_page()
            page.set_default_timeout(12000)
            callback = site + "/accounts/oauth/callback/"
            domain = "example.test" if role == "company" else "narxoz.kz"
            email = f"tn-oauth-{uuid4().hex[:12]}@{domain}"
            password = secrets.token_urlsafe(24)
            uid = None
            try:
                path = {
                    "student": "/accounts/register/",
                    "company": "/accounts/register/",
                    "university": "/accounts/login/",
                }[role]
                if role == "company":
                    # Bookmarked links must still initiate the independent PKCE flow.
                    legacy = ctx.new_page()
                    legacy.goto(site + "/accounts/oauth/google/?role=company")
                    legacy.wait_for_url(
                        lambda url: urlsplit(url)[:3] == urlsplit(api + "/auth/v1/authorize")[:3]
                    )
                    pkce_challenge(legacy.url, site, api)
                    legacy.close()
                challenge = start_oauth(page, site, api, path + "?next=jobs", company=role == "company")
                pkce = {"email": email, "code_challenge": challenge, "code_challenge_method": "s256"}
                public_headers = {"apikey": cfg["SUPABASE_PUBLISHABLE_KEY"]}
                if role == "university":
                    created = ctx.request.post(
                        api + "/auth/v1/admin/users",
                        headers=admin_headers,
                        data={
                            "email": email,
                            "password": password,
                            "email_confirm": True,
                            "app_metadata": {"talant_staff": True},
                        },
                    )
                    assert created.ok, f"Не удалось создать тестового сотрудника ({created.status})."
                    uid = UUID(created.json()["id"])
                    sent = ctx.request.post(
                        api + "/auth/v1/otp", headers=public_headers, data={**pkce, "create_user": False}
                    )
                    assert sent.ok, f"Не удалось выпустить код входа ({sent.status})."
                else:
                    # A new social identity has no Talant role before onboarding. Public GoTrue signup
                    # gives the test the same fresh state without external Google credentials.
                    created = ctx.request.post(
                        api + "/auth/v1/signup", headers=public_headers, data={**pkce, "password": password}
                    )
                    assert created.ok, f"Не удалось зарегистрировать новую учётную запись ({created.status})."
                    uid = UUID(created.json()["id"])
                code = read_code(ctx.request, api, mailpit, email)
                return_url = callback + "?" + urlencode({"code": code})
                if role == "student":
                    # A second browser has the fresh code but does not have the original verifier.
                    with browser.new_context() as other:
                        other.route(
                            "**/*",
                            lambda r: (
                                r.continue_() if urlsplit(r.request.url).hostname in LOOPBACK else r.abort()
                            ),
                        )
                        visitor = other.new_page()
                        visitor.goto(return_url)
                        expect(visitor.locator("main a[href='/accounts/login/']").first).to_be_visible()
                        assert visitor.url == callback
                        visitor.goto(site + home)
                        expect(visitor.get_by_role("heading", name="Портфолио недоступно")).to_be_visible()
                with page.expect_response(
                    lambda res: (
                        urlsplit(res.url).path == "/auth/v1/token"
                        and parse_qs(urlsplit(res.url).query).get("grant_type") == ["pkce"]
                        and res.request.method == "POST"
                    )
                ) as exchange:
                    page.goto(return_url)
                assert exchange.value.ok, "GoTrue не принял настоящий PKCE verifier."
                if role != "university":
                    page.wait_for_url(lambda url: urlsplit(url).path == "/accounts/join/")
                    expect(page.get_by_role("radio")).to_have_count(2)
                    expected_role = "Компания" if role == "company" else "Студент"
                    if role == "company":
                        assert parse_qs(urlsplit(page.url).query).get("role") == ["company"]
                    expect(page.get_by_role("radio", name=expected_role)).to_be_checked()
                    page.get_by_role("radio", name="Студент").check()
                    if role == "company":
                        page.get_by_role("button", name="Продолжить").click()
                        expect(page.locator("main form").get_by_role("alert")).to_contain_text("@narxoz.kz")
                        assert urlsplit(page.url).path == "/accounts/join/"
                        page.get_by_role("radio", name="Компания").check()
                    page.get_by_role("button", name="Продолжить").click()
                if role == "student":
                    page.wait_for_url(site + "/jobs/")
                    expect(page.locator("h1")).to_have_text("Вакансии и стажировки")
                else:
                    page.wait_for_url(site + home)
                    expect(page.locator(content)).to_be_visible()

                for suffix, title in (
                    ("?error=access_denied", "Вход через Google отменён"),
                    ("#error=access_denied", "Вход через Google отменён"),
                    ("?error_code=signup_disabled", "Регистрация пока закрыта"),
                    ("", "Не удалось завершить вход"),
                    ("?" + urlencode({"code": code}), "Ссылка для входа недействительна"),
                ):
                    # The real provider returns from a different document, even for fragment-only errors.
                    page.goto("about:blank")
                    page.goto(callback + suffix)
                    expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
                    assert page.url == callback, "Код или ошибка остались в адресной строке."
                    expect(page.locator(content)).to_have_count(0)
                page.goto(site + home)
                expect(page.locator(content)).to_be_visible()
                logout(page, site)

                enabled = False
                with page.expect_response(lambda res: urlsplit(res.url).path == "/auth/v1/settings"):
                    page.goto(site + "/accounts/register/")
                expect(page.get_by_role("button", name=re.compile("Google"))).to_be_hidden()
                expect(page.get_by_role("button", name="Создать аккаунт")).to_be_visible()
                with page.expect_response(lambda res: urlsplit(res.url).path == "/auth/v1/settings"):
                    page.goto(site + "/accounts/login/")
                expect(page.get_by_role("button", name="Войти через Google")).to_be_hidden()
                login(page, email, password)
                expect(page.locator(content)).to_be_visible()
                logout(page, site)
                print(
                    f"{width} px — ошибка и повтор, прямой переход, Назад, PKCE, кабинет ({role}), "
                    "отмена, повтор кода, отключение провайдера и вход с паролем прошли."
                )
            finally:
                clean_up(ctx.request, api, admin, uid, mailpit, email)
                ctx.close()
        browser.close()


if __name__ == "__main__":
    main()
