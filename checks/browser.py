"""Run end-to-end Chrome checks with real migrations, email files and browser sessions."""

from __future__ import annotations

import os
import re
import socket
import subprocess
import sys
import time
from email import policy
from email.parser import BytesParser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from catalog import check_catalog
from companies import check_companies
from company_team import check_company_team
from handles import check_handles
from notifications_browser import check_announcements, check_position, check_timing, check_update_and_action
from playwright.sync_api import Browser, Page, expect, sync_playwright
from portfolio import check_portfolio
from vacancies import check_vacancies
from workspace import check_workspace

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "test-results"
DEMO_PASSWORD = "Talant-Demo-2026!"


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def submit_login(page: Page, email: str, password: str) -> None:
    page.get_by_label("Электронная почта").fill(email)
    page.get_by_label("Пароль", exact=False).fill(password)
    page.get_by_role("button", name="Войти", exact=True).click()
    expect(page.get_by_role("button", name="Выйти")).to_be_visible()


def sign_in(page: Page, origin: str, email: str, password: str) -> None:
    page.goto(origin + "/accounts/login/")
    submit_login(page, email, password)


def mailed_url(directory: Path, origin: str) -> str:
    path = max((directory / "mail").glob("*"), key=lambda item: item.stat().st_mtime_ns)
    message = BytesParser(policy=policy.default).parsebytes(path.read_bytes())
    return re.search(re.escape(origin) + r"/accounts/link/[\w/-]+", message.get_content()).group()


def check_registration(browser: Browser, origin: str, directory: Path) -> None:
    with browser.new_context() as context:
        page = context.new_page()
        page.goto(origin + "/accounts/register/")
        account_type = page.get_by_role("radio", name="Студент")
        account_type.focus()
        page.keyboard.press("ArrowRight")
        expect(page.get_by_role("radio", name="Компания")).to_be_checked()
        expect(page.get_by_text("Укажите рабочую почту компании.")).to_be_visible()
        page.keyboard.press("ArrowLeft")
        expect(account_type).to_be_checked()
        page.get_by_label("Электронная почта").fill("browser@sub.narxoz.kz")
        page.get_by_label("Пароль").fill(DEMO_PASSWORD)
        page.get_by_role("button", name="Зарегистрироваться").click()
        expect(page.get_by_text("Для регистрации студента нужен адрес", exact=False)).to_be_visible()
        expect(page.get_by_label("Пароль")).to_have_value(DEMO_PASSWORD)
        expect(page.get_by_label("Электронная почта")).to_be_focused()
        page.get_by_label("Электронная почта").fill("browser@NARXOZ.KZ")
        password = page.get_by_label("Пароль", exact=False)
        password.fill("abc")
        page.get_by_role("button", name="Зарегистрироваться").click()
        expect(password).to_be_focused()
        expect(password).to_have_attribute("aria-invalid", "true")
        expect(password).to_have_value("abc")
        expect(page.locator('[data-field="password"] .form-errors')).to_contain_text("8")
        password.fill(DEMO_PASSWORD)
        context.set_offline(True)
        page.get_by_role("button", name="Зарегистрироваться").click()
        expect(page.locator(".request-error")).to_contain_text("Проверьте подключение")
        expect(password).to_have_value(DEMO_PASSWORD)
        expect(page.get_by_label("Электронная почта")).to_have_value("browser@NARXOZ.KZ")
        context.set_offline(False)
        page.get_by_role("button", name="Зарегистрироваться").click()
        expect(page.get_by_role("heading", name="Проверьте почту")).to_be_visible()
        url = mailed_url(directory, origin)
        page.goto(url)
        page.get_by_role("button", name="Подтвердить почту").click()
        expect(page.locator("#notices").get_by_text("Почта подтверждена.", exact=False)).to_be_visible()
        assert page.goto(url).status == 400
        sign_in(page, origin, "browser@narxoz.kz", DEMO_PASSWORD)
        expect(page.get_by_role("heading", name="Создать профиль")).to_be_visible()
        page.get_by_role("button", name="Выйти").click()
        expect(page.get_by_role("button", name="Выйти")).to_have_count(0)
        page.goto(origin + "/accounts/password/")
        page.get_by_label("Электронная почта").fill("browser@narxoz.kz")
        page.get_by_role("button", name="Отправить письмо").click()
        expect(page.get_by_role("heading", name="Проверьте почту")).to_be_visible()
        page.goto(mailed_url(directory, origin))
        page.locator("form").get_by_label("Пароль").fill("Browser-Changed-456!")
        page.get_by_role("button", name="Сохранить пароль").click()
        expect(page.locator("#notices").get_by_text("Пароль изменён.", exact=False)).to_be_visible()
        sign_in(page, origin, "browser@narxoz.kz", "Browser-Changed-456!")


def check_views(browser: Browser, origin: str, width: int) -> None:
    with browser.new_context(viewport={"width": width, "height": 900}) as context:
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on(
            "response",
            lambda response: (
                errors.append(str(response.status) + " " + response.url) if response.status >= 400 else None
            ),
        )
        page.goto(origin, wait_until="networkidle")
        expect(page.locator("html")).to_have_class(re.compile(r"\btn-landing-page\b"))
        expect(page.locator(".vacancy-card, #board-results, #board-search")).to_have_count(0)
        assert page.locator('link[rel="stylesheet"][href$="/design.css"]').count() == 1
        assert page.evaluate("document.fonts.check('16px Inter')")
        if width < 768:
            menu = page.get_by_role("button", name="Меню")
            menu.focus()
            page.keyboard.press("Enter")
            expect(menu).to_have_attribute("aria-expanded", "true")
            page.keyboard.press("Tab")
            expect(
                page.get_by_role("navigation", name="Основная навигация").get_by_role("link").first
            ).to_be_focused()
            page.keyboard.press("Escape")
            expect(menu).to_be_focused()
            expect(menu).to_have_attribute("aria-expanded", "false")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=OUTPUT / f"landing-{width}.png", full_page=True)
        hero = page.locator(".career-hero")
        expect(hero.get_by_role("heading", level=1)).to_be_visible()
        expect(hero.get_by_role("link")).to_have_count(1)
        expect(hero.get_by_role("link", name="Посмотреть вакансии")).to_have_attribute(
            "href", "/accounts/login/?next=jobs"
        )
        assert hero.locator("picture img").evaluate("img => img.complete && img.naturalWidth > 0")
        if width < 768:
            page.get_by_role("button", name="Меню").press("Enter")
        nav = page.get_by_role("navigation", name="Основная навигация")
        nav.get_by_role("link", name="О платформе").press("Enter")
        expect(page.locator("#about-talant")).to_be_focused()
        if width < 768:
            expect(page.get_by_role("button", name="Меню")).to_have_attribute("aria-expanded", "false")
        roles = page.locator('section[aria-labelledby="team-guide"]')
        for href, expected in (("/accounts/register/", "Студент"), ("/accounts/register/?role=company", "Компания")):
            roles.locator(f'a[href="{href}"]').press("Enter")
            expect(page.get_by_role("radio", name=expected, exact=True)).to_be_checked()
            expect(page.locator("html")).not_to_have_class(re.compile(r"\btn-landing-page\b"))
            page.go_back()
        roles.locator('a[href="/accounts/login/"]').press("Enter")
        expect(page.get_by_role("textbox", name="Электронная почта")).to_be_visible()
        page.go_back()
        hero.get_by_role("link", name="Посмотреть вакансии").press("Enter")
        expect(page.get_by_role("textbox", name="Электронная почта")).to_be_visible()
        submit_login(page, "student@narxoz.kz", DEMO_PASSWORD)
        expect(page.locator(".vacancy-card")).to_have_count(6)
        page.screenshot(path=OUTPUT / f"vacancies-{width}.png", full_page=True)
        page.get_by_label("Поиск по должности, компании или навыку").fill("Qanat")
        page.get_by_role("button", name="Найти").click()
        expect(page.locator(".vacancy-card")).to_have_count(1)
        page.locator(".vacancy-card").click()
        expect(page.get_by_role("link", name="Откликнуться")).to_have_attribute(
            "href", re.compile("^mailto:")
        )
        page.get_by_role("button", name="Выйти").click()
        for email, heading in [
            ("student@narxoz.kz", "Алина Нурбекова"),
            ("company@example.test", "Профиль компании"),
            ("staff@narxoz.kz", "Студенты"),
        ]:
            sign_in(page, origin, email, DEMO_PASSWORD)
            expect(page.get_by_role("heading", level=1)).to_contain_text(heading)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.get_by_role("button", name="Выйти").click()
            expect(page.get_by_role("button", name="Выйти")).to_have_count(0)
        assert not errors, errors


def check_landing_motion(browser: Browser, origin: str) -> None:
    with browser.new_context(viewport={"width": 360, "height": 800}) as context:
        page = context.new_page()
        page.goto(origin)
        card = page.locator(".landing-mosaic article[data-landing-reveal]").first
        # Enter at the edge of the screen so this exercises the gradual-scroll path.
        # Fast jumps deliberately show the destination immediately.
        card.evaluate("""async card => {
            await document.fonts.ready;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            card.addEventListener('animationstart', event => {
                if (event.target === card && event.animationName === 'talant-section-enter')
                    card.dataset.qaEntrances = String(Number(card.dataset.qaEntrances || 0) + 1);
            });
            window.scrollBy(0, card.getBoundingClientRect().top - innerHeight + 40);
        }""")
        expect(card).to_have_attribute("data-qa-entrances", "1")
        expect(card).to_have_css("opacity", "1")
        page.evaluate("scrollTo(0, 0)")
        frames = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
        page.evaluate(frames)
        card.evaluate("el => scrollBy(0, el.getBoundingClientRect().top - innerHeight + 40)")
        page.evaluate(frames)
        expect(card).to_have_attribute("data-qa-entrances", "1")
        page.emulate_media(reduced_motion="reduce")
        company = page.locator('section[aria-labelledby="team-guide"] a[href="/accounts/register/?role=company"]')
        company.focus()
        expect(company).to_be_focused()
        assert page.locator("main").evaluate("el => el.getAnimations({subtree: true}).length === 0")
        for heading in ("portfolio-guide", "work-guide", "team-guide"):
            page.locator(f'#about-talant a[href="#{heading}"]').press("Enter")
            expect(page.locator(f"#{heading}")).to_be_focused()
        question = page.locator(".landing-questions details").first
        question.locator("summary").press("Space")
        expect(question.locator("p")).to_be_visible()
        question.locator("summary").press("Enter")
        expect(question.locator("p")).to_be_hidden()


def check_static_landing(browser: Browser, origin: str) -> None:
    with browser.new_context(java_script_enabled=False, reduced_motion="reduce") as context:
        page = context.new_page()
        page.goto(origin)
        expect(page.locator("main h1")).to_be_visible()
        for section in page.locator("[data-landing-reveal]").all():
            expect(section).to_have_css("opacity", "1")
        assert page.locator("main").evaluate(
            "main => main.getAnimations({subtree: true}).length === 0"
        )
        expect(page.locator(".vacancy-card, #board-results, #board-search")).to_have_count(0)
        page.locator('main a[href="/accounts/login/?next=jobs"]').first.click()
        submit_login(page, "student@narxoz.kz", DEMO_PASSWORD)
        page.get_by_label("Поиск по должности, компании или навыку").fill("Qanat")
        page.get_by_role("button", name="Найти").click()
        expect(page.locator(".vacancy-card")).to_have_count(1)
        expect(page.locator("html")).not_to_have_class(re.compile(r"\btn-landing-page\b"))


def main() -> None:
    OUTPUT.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="talant-browser-") as temp:
        port = free_port()
        origin = f"http://127.0.0.1:{port}"
        env = dict(os.environ, TALANT_ENV="development", TALANT_DATA_DIR=temp, TALANT_SITE_URL=origin)
        manage = [sys.executable, str(ROOT / "manage.py")]
        for command in ["migrate", "import_skills", "seed_demo"]:
            subprocess.run([*manage, command], env=env, cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
        with (OUTPUT / "browser-server.log").open("w") as log:
            server = subprocess.Popen(
                [*manage, "runserver", "--noreload", f"127.0.0.1:{port}"],
                env=env,
                cwd=ROOT,
                stdout=log,
                stderr=log,
            )
            try:
                for _ in range(100):
                    try:
                        with urlopen(origin, timeout=1):
                            break
                    except OSError:
                        time.sleep(0.1)
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel=os.getenv("TALANT_BROWSER") or None)
                    try:
                        for width in (360, 768, 1440):
                            check_views(browser, origin, width)
                        check_workspace(browser, origin, DEMO_PASSWORD, sign_in)
                        check_landing_motion(browser, origin)
                        check_static_landing(browser, origin)
                        check_position(browser, origin, OUTPUT)
                        check_timing(browser, origin)
                        check_update_and_action(browser, origin)
                        check_announcements(browser, origin)
                        check_registration(browser, origin, Path(temp))
                        check_companies(
                            browser, origin, DEMO_PASSWORD, lambda: mailed_url(Path(temp), origin)
                        )
                        check_company_team(
                            browser, origin, DEMO_PASSWORD, lambda: mailed_url(Path(temp), origin), sign_in
                        )
                        check_catalog(browser, origin, DEMO_PASSWORD)
                        check_portfolio(browser, origin, DEMO_PASSWORD)
                        check_vacancies(browser, origin, DEMO_PASSWORD)
                        check_handles(browser, origin, DEMO_PASSWORD, sign_in, OUTPUT)
                    finally:
                        browser.close()
            finally:
                server.terminate()
                server.wait(timeout=10)
    print(
        "Пройдены проверки Chromium на 360, 768 и 1440 px, трёх ролей, регистрации, подтверждения и сброса пароля."
    )


if __name__ == "__main__":
    main()
