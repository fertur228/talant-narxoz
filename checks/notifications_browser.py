"""Check the site's shared toast UI in a local browser, independent of accounts or third-party APIs."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Browser, Page, expect, sync_playwright

CARDS = "#notices .tn-toast"
CLOSE = "Закрыть уведомление"


def login_form(page: Page, origin: str) -> None:
    page.goto(origin + "/accounts/login/")
    expect(page.locator("form input[type=email]").first).to_be_visible()
    page.wait_for_function("typeof window.TalantNotifications?.notify === 'function'")


def notify(page: Page, message: str, **options: object) -> None:
    page.evaluate(
        "([text, options]) => window.TalantNotifications.notify(text, options)",
        [message, options],
    )


def check_position(browser: Browser, origin: str, output: Path | None) -> None:
    for width in (360, 768, 1440):
        with browser.new_context(viewport={"width": width, "height": 800}) as context:
            page = context.new_page()
            login_form(page, origin)
            form = page.locator("main form").first
            email = form.locator("input[type=email]")
            email.focus()
            original_box = form.bounding_box()
            notify(page, "Профиль сохранён.", duration=0)
            notify(
                page,
                "Не удалось сохранить сертификат «Исследование цифровой доступности». "
                "Проверьте подключение и повторите попытку. " + "Ұйымдастырушылардың" * 4,
                type="error",
            )
            cards = page.locator(CARDS)
            expect(cards).to_have_count(2)
            for card in cards.all():
                expect(card).to_be_visible()
                box = card.bounding_box()
                assert 0 <= box["x"] and width - 40 < box["x"] + box["width"] <= width, (width, box)
                assert 0 <= box["y"] and box["y"] + box["height"] < 800, (width, box)
                assert card.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
                close = card.get_by_role("button", name=CLOSE)
                assert close.evaluate("el => el.offsetWidth >= 44 && el.offsetHeight >= 44")
            header = page.locator(".site-header")
            header_bottom = header.evaluate("el => el.getBoundingClientRect().bottom")
            assert header_bottom <= cards.first.bounding_box()["y"] < header_bottom + 40
            expect(email).to_be_focused()
            assert form.bounding_box() == original_box
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if output:
                page.screenshot(path=output / f"notification-form-{width}.png", animations="disabled")
            success = cards.filter(has_text="Профиль сохранён.")
            success.get_by_role("button", name=CLOSE).press("Enter")
            expect(success).to_have_count(0)
            expect(email).to_be_focused()
            assert form.bounding_box() == original_box
            if width == 360:
                menu = page.get_by_role("button", name="Меню")
                menu.click()
                expect(menu).to_have_attribute("aria-expanded", "true")
                expanded_bottom = header.evaluate("el => el.getBoundingClientRect().bottom")
                assert expanded_bottom > header_bottom
                assert expanded_bottom <= cards.first.bounding_box()["y"] < expanded_bottom + 40
                menu.click()
            page.goto(origin + "/")
            notify(page, "Профиль сохранён.", duration=0)
            page.evaluate("window.scrollTo({top: 900, behavior: 'instant'})")
            page.wait_for_function("scrollY > 300")
            box = cards.first.bounding_box()
            assert 0 <= box["y"] < 40 and 0 <= width - box["x"] - box["width"] < 40, (width, box)


def check_timing(browser: Browser, origin: str) -> None:
    with browser.new_context(reduced_motion="reduce") as context:
        page = context.new_page()
        login_form(page, origin)
        page.mouse.move(0, 400)
        cards = page.locator(CARDS)
        # Allow a small margin around the five-second deadline using the real browser clock.
        notify(page, "Профиль сохранён.")
        page.wait_for_timeout(4300)
        expect(cards).to_have_count(1, timeout=200)
        expect(cards).to_have_count(0, timeout=1600)

        page.clock.install()
        email = page.locator("form input[type=email]").first
        email.focus()
        notify(page, "Доступ по ссылке включён.", type="info")
        page.clock.fast_forward(2000)
        cards.hover()
        page.clock.fast_forward(8000)
        expect(cards).to_have_count(1)
        cards.get_by_role("button", name=CLOSE).focus()
        page.mouse.move(0, 400)
        page.clock.fast_forward(8000)
        expect(cards).to_have_count(1)
        email.focus()
        page.clock.fast_forward(2500)
        expect(cards).to_have_count(1)
        page.clock.fast_forward(600)
        expect(cards).to_have_count(0)

        # Headless tabs stay visible. Exercise the actual visibilitychange listener with both states.
        notify(page, "Сертификат сохранён.")
        page.clock.fast_forward(1500)
        page.evaluate("""() => {
          Object.defineProperty(document, "hidden", {configurable: true, value: true});
          Object.defineProperty(document, "visibilityState", {configurable: true, value: "hidden"});
          document.dispatchEvent(new Event("visibilitychange"));
        }""")
        page.clock.fast_forward(10000)
        expect(cards).to_have_count(1)
        page.evaluate("""() => {
          delete document.hidden;
          delete document.visibilityState;
          document.dispatchEvent(new Event("visibilitychange"));
        }""")
        page.clock.fast_forward(3000)
        expect(cards).to_have_count(1)
        page.clock.fast_forward(650)
        expect(cards).to_have_count(0)


def check_update_and_action(browser: Browser, origin: str) -> None:
    with browser.new_context(reduced_motion="reduce") as context:
        page = context.new_page()
        login_form(page, origin)
        email = page.locator("form input[type=email]").first
        email.focus()
        cards = page.locator(CARDS)
        page.clock.install()
        notify(page, "Сохраняем порядок разделов…", type="loading", id="layout")
        expect(cards.locator(".tn-toast__icon")).to_have_css("animation-name", "none")
        expect(page.locator("#notices .tn-toast-entry")).to_have_css("transition-duration", "0s")
        page.clock.fast_forward(7000)
        expect(cards.locator(".tn-toast__message")).to_have_text("Сохраняем порядок разделов…")
        page.evaluate("""() => {
          const {notify} = window.TalantNotifications;
          notify("Не удалось сохранить порядок разделов.", {
            id: "layout", type: "error",
            action: {label: "Повторить", onClick: () => notify("Порядок сохранён.", {id: "layout"})}
          });
        }""")
        page.clock.fast_forward(10000)
        expect(cards).to_have_count(1)
        expect(cards.locator(".tn-toast__message")).to_have_text("Не удалось сохранить порядок разделов.")
        retry = cards.get_by_role("button", name="Повторить", exact=True)
        retry.focus()
        retry.press("Enter")
        expect(cards).to_have_count(1)
        expect(cards.locator(".tn-toast__message")).to_have_text("Порядок сохранён.")
        expect(retry).to_be_hidden()
        close = cards.get_by_role("button", name=CLOSE)
        expect(close).to_be_focused()
        close.press("Enter")
        expect(cards).to_have_count(0)
        expect(email).to_be_focused()


def check_announcements(browser: Browser, origin: str) -> None:
    with browser.new_context() as context:
        page = context.new_page()
        login_form(page, origin)
        live = page.locator("#tn-notice-live")
        polite = live.get_by_role("status")
        urgent = live.get_by_role("alert")
        expect(polite).to_be_empty()
        expect(urgent).to_be_empty()
        page.clock.install()
        page.evaluate("""() => {
          const {notify} = window.TalantNotifications;
          notify("Сохраняем…", {id: "record", type: "loading"});
          notify("Профиль сохранён.", {id: "record"});
          notify("Доступ по ссылке включён.", {type: "info"});
        }""")
        page.clock.run_for(150)
        expect(polite).to_contain_text("Профиль сохранён.")
        expect(polite).to_contain_text("Доступ по ссылке включён.")
        expect(polite).not_to_contain_text("Сохраняем…")
        expect(urgent).to_be_empty()
        notify(page, "Не удалось сохранить изменения.", type="error")
        page.clock.run_for(150)
        expect(urgent).to_contain_text("Не удалось сохранить изменения.")
        expect(page.locator(CARDS).locator("[role=status], [role=alert]")).to_have_count(0)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", required=True, help="Local Pages or Django origin")
    parser.add_argument("--output", type=Path, help="Optional screenshots directory")
    parser.add_argument("--engine", choices=["chromium", "webkit"], default="chromium")
    args = parser.parse_args()
    if urlsplit(args.site).hostname not in {"localhost", "127.0.0.1", "::1"}:
        parser.error("Для проверки требуется локальный сайт.")
    origin = args.site.rstrip("/")
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        options = {"channel": os.getenv("TALANT_BROWSER", "chrome")} if args.engine == "chromium" else {}
        browser = getattr(pw, args.engine).launch(**options)
        try:
            check_position(browser, origin, args.output)
            check_timing(browser, origin)
            check_update_and_action(browser, origin)
            check_announcements(browser, origin)
        finally:
            browser.close()
    print(f"{args.engine}: position, stacking, line wrap, no layout shift at 360/768/1440, five seconds, "
          "hover, focus, simulated visibilitychange, retry, focus return and reduced motion passed.")


if __name__ == "__main__":
    main()
