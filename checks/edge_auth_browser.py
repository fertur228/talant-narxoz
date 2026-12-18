"""Exercise Talant's browser registration, local confirmation email, logout and password recovery."""

from __future__ import annotations

import argparse
import os
import secrets
import time
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import UUID, uuid4

from dotenv import dotenv_values
from playwright.sync_api import APIRequestContext, Page, Route, expect, sync_playwright

LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def local(url: str) -> str:
    if urlsplit(url).hostname not in LOOPBACK:
        raise ValueError("Для проверки нужны локальные Talant, Supabase и Mailpit.")
    return url.rstrip("/")


def local_requests_only(route: Route) -> None:
    if urlsplit(route.request.url).hostname in LOOPBACK:
        route.continue_()
    else:
        route.abort()


def open_mail(page: Page, mailpit: str, api: str, recipient: str, kind: str) -> str:
    query = urlencode({"query": "to:" + recipient})
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        response = page.request.get(f"{mailpit}/api/v1/search?{query}")
        assert response.ok, "Mailpit недоступен."
        for item in response.json().get("messages", []):
            page.goto(f"{mailpit}/view/{item['ID']}.html")
            for anchor in page.locator("a[href]").all():
                address = anchor.get_attribute("href") or ""
                parts = urlsplit(address)
                if (parts.scheme, parts.netloc, parts.path) != (
                    urlsplit(api).scheme,
                    urlsplit(api).netloc,
                    "/auth/v1/verify",
                ):
                    continue
                if parse_qs(parts.query).get("type") == [kind]:
                    anchor.click()
                    return item["ID"]
        time.sleep(0.15)
    raise AssertionError("Письмо с ожидаемой ссылкой не появилось в Mailpit.")


def login(page: Page, email: str, password: str) -> None:
    page.get_by_label("Электронная почта").fill(email)
    field = page.get_by_label("Пароль", exact=True)
    field.fill(password)
    toggle = page.get_by_role("button", name="Показать пароль", exact=True)
    expect(toggle).to_have_count(1)
    toggle.focus()
    toggle.press("Space")
    expect(field).to_have_attribute("type", "text")
    page.get_by_role("button", name="Скрыть пароль", exact=True).press("Enter")
    expect(field).to_have_attribute("type", "password")
    page.get_by_role("button", name="Войти", exact=True).click()


def logout(page: Page, site: str) -> None:
    page.get_by_role("button", name="Выйти", exact=True).click()
    page.wait_for_url(site + "/")
    expect(page.locator("header a.nav-login")).to_have_text("Войти")


def clean_up(
    request: APIRequestContext, api: str, admin: str, uid: UUID | None, mailpit: str, email: str
) -> None:
    if uid:
        headers = {"apikey": admin}
        if not admin.startswith("sb_secret_"):
            headers["Authorization"] = "Bearer " + admin
        res = request.delete(f"{api}/auth/v1/admin/users/{uid}", headers=headers)
        assert res.ok or res.status == 404, "Не удалось убрать локальный тестовый аккаунт."
    response = request.get(f"{mailpit}/api/v1/search?" + urlencode({"query": "to:" + email}))
    for item in response.json().get("messages", []):
        res = request.delete(f"{mailpit}/api/v1/messages", data={"IDs": [item["ID"]]})
        assert res.ok, "Не удалось убрать локальное тестовое письмо."


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--env", required=True, type=Path, help="Файл настроек отдельного локального Supabase"
    )
    parser.add_argument("--site", default="http://127.0.0.1:8788")
    args = parser.parse_args()
    cfg = {**os.environ, **dotenv_values(args.env)}
    site = local(args.site)
    api = local(cfg["SUPABASE_URL"])
    mailpit = local(cfg["SUPABASE_MAILPIT_URL"])
    admin = cfg["SUPABASE_SERVICE_ROLE_KEY"]
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.environ.get("TALANT_BROWSER", "chrome"), headless=True)
        for width in (360, 768, 1440):
            ctx = browser.new_context(
                viewport={"width": width, "height": 900}, locale="ru-RU", service_workers="block"
            )
            # Even if an incorrectly configured frontend is running on localhost, this test
            # cannot send a signup or recovery email through a remote Auth/API endpoint.
            ctx.route("**/*", local_requests_only)
            page = ctx.new_page()
            page.set_default_timeout(12000)
            email = f"tn-browser-{uuid4().hex[:12]}@narxoz.kz"
            password, replacement = secrets.token_urlsafe(22), secrets.token_urlsafe(22)
            uid = None
            try:
                page.goto(site + "/")
                jobs_entry = width == 1440
                if jobs_entry:
                    page.locator("#site-nav").get_by_role("link", name="Вакансии").click()
                    expect(page).to_have_url(site + "/accounts/login/?next=jobs")
                else:
                    page.locator("header a.nav-login").click()
                page.get_by_role("link", name="Создать аккаунт").click()
                expect(page.get_by_role("radio", name="Студент")).to_be_checked()
                page.get_by_label("Электронная почта").fill(email.replace("@", "@sub."))
                page.get_by_label("Пароль", exact=True).fill(password)
                page.get_by_label("Повторите пароль", exact=True).fill(password)
                page.get_by_role("button", name="Создать аккаунт").click()
                expect(
                    page.get_by_text("Используйте университетскую почту с точным доменом", exact=False)
                ).to_be_visible()
                expect(page.get_by_label("Пароль", exact=True)).to_have_value(password)
                page.get_by_label("Электронная почта").fill(email)
                with page.expect_response(
                    lambda res: urlsplit(res.url).path == "/auth/v1/signup" and res.request.method == "POST"
                ) as signup:
                    page.get_by_role("button", name="Создать аккаунт").click()
                data = signup.value.json()
                uid = UUID((data.get("user") or data)["id"])
                expect(page.get_by_role("heading", name="Проверьте почту")).to_be_visible()
                page.get_by_role("link", name="Перейти ко входу").click()
                login(page, email, password)
                expect(
                    page.get_by_text("Подтвердите почту по ссылке из письма.", exact=False)
                ).to_be_visible()

                # The confirmation link must work on a device with no registration browser storage.
                with browser.new_context(locale="ru-RU", service_workers="block") as other_device:
                    other_device.route("**/*", local_requests_only)
                    confirm = other_device.new_page()
                    open_mail(confirm, mailpit, api, email, "signup")
                    if jobs_entry:
                        expect(confirm).to_have_url(site + "/jobs/")
                    else:
                        expect(confirm.locator("#student-editor")).to_be_visible()
                    logout(confirm, site)
                login(page, email, password)
                if jobs_entry:
                    expect(page).to_have_url(site + "/jobs/")
                else:
                    expect(page.locator("#student-editor")).to_be_visible()
                logout(page, site)
                page.locator("header a.nav-login").click()
                page.get_by_role("link", name="Забыли пароль?").click()
                page.get_by_label("Электронная почта").fill(email)
                page.get_by_role("button", name="Отправить ссылку").click()
                expect(page.get_by_role("heading", name="Проверьте почту")).to_be_visible()
                open_mail(page, mailpit, api, email, "recovery")
                page.get_by_label("Новый пароль", exact=True).fill(replacement)
                page.get_by_label("Повторите пароль", exact=True).fill(replacement)
                page.get_by_role("button", name="Сохранить пароль").click()
                expect(page.get_by_role("heading", name="Пароль изменён")).to_be_visible()
                logout(page, site)
                page.locator("header a.nav-login").click()
                login(page, email, password)
                expect(page.get_by_text("Проверьте почту и пароль.", exact=True)).to_be_visible()
                login(page, email, replacement)
                expect(page.locator("#student-editor")).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
                logout(page, site)
                print(
                    f"{width} px — регистрация, подтверждение, выход, восстановление и вход новым паролем прошли."
                )
            finally:
                clean_up(ctx.request, api, admin, uid, mailpit, email)
                ctx.close()
        browser.close()


if __name__ == "__main__":
    main()
