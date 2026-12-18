"""Real browser + local GoTrue/API/Storage. Creates synthetic QA fixtures on loopback only."""
from __future__ import annotations

import argparse
import io
import json
import os
import re
import secrets
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

from PIL import Image
from playwright.sync_api import Page, expect, sync_playwright
from pypdf import PdfWriter


def local(url: str) -> str:
    if urlsplit(url).hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("Для проверки нужен локальный Supabase и локальный Pages.")
    return url.rstrip("/")


SECTION_ORDER = ["about", "projects", "certificates", "skills", "contacts", "github", "sharing"]


def displayed_order(page: Page, expected: list[str]) -> None:
    cards = page.locator("[data-profile-sections] > [data-profile-section]")
    expect(cards).to_have_count(len(expected))
    assert cards.evaluate_all("(items) => items.map(e => e.dataset.profileSection)") == expected


def touch_swipe(page: Page, x: float, start: float, finish: float, *, dragging=False) -> None:
    cdp = page.context.new_cdp_session(page)
    try:
        cdp.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": start}]})
        for step in range(1, 10):
            y = start + (finish - start) * step / 9
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y}]})
        page.evaluate("() => new Promise(requestAnimationFrame)")
        if dragging:
            expect(page.locator(".pl-drag-preview")).to_be_visible(timeout=3000)
            expect(page.locator('[data-profile-section="about"]')).to_have_attribute("data-drop","before")
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    finally:
        cdp.send("Emulation.setTouchEmulationEnabled", {"enabled": False})
        cdp.detach()


def drag_project(page: Page, *, touch: bool) -> None:
    """Move Projects before About from its ordinary heading or its touch handle."""
    first = page.locator('[data-profile-section="about"]')
    projects = page.locator('[data-profile-section="projects"]')
    first.evaluate("el => window.scrollBy(0, el.getBoundingClientRect().top - 85)")
    source = projects.locator(".pl-grip" if touch else "h2").bounding_box()
    target = first.bounding_box()
    assert source and target
    x, start = source["x"] + source["width"] / 2, source["y"] + source["height"] / 2
    finish = target["y"] + target["height"] / 4
    assert 0 < finish < start < page.viewport_size["height"]
    if touch:
        touch_swipe(page, x, start, finish, dragging=True)
    else:
        page.mouse.move(x, start)
        page.mouse.down()
        page.mouse.move(x, finish, steps=12)
        page.evaluate("() => new Promise(requestAnimationFrame)")
        expect(page.locator(".pl-drag-preview")).to_be_visible(timeout=3000)
        expect(first).to_have_attribute("data-drop","before")
        page.mouse.up()


def check_navigation_loading(page: Page, site: str, name: str) -> None:
    """Cold, direct loads: public data may paint; private data must wait."""
    page.set_viewport_size({"width": 1440, "height": 815})
    page.evaluate("sessionStorage.setItem('qa-delay-role', '1')")
    page.add_init_script("""(() => {
      if (sessionStorage.getItem('qa-delay-role') !== '1') return;
      const nativeFetch = window.fetch;
      const roleWait = new Promise(resolve => { window.releaseRole = resolve; });
      window.fetch = async (...args) => {
        const url = new URL(args[0] instanceof Request ? args[0].url : args[0], location.href);
        if (url.pathname.endsWith('/tn_student_profile')) window.profileRequested = true;
        const response = await nativeFetch(...args);
        if (url.pathname.endsWith('/tn_role')) { window.roleHeld = true; await roleWait; }
        return response;
      };
      function sampleHeader() {
        const login = document.querySelector('.header-actions a[href="/accounts/login/"]');
        if (login?.checkVisibility({visibilityProperty: true})) window.guestFlash = true;
        requestAnimationFrame(sampleHeader);
      }
      requestAnimationFrame(sampleHeader);
    })()""")
    page.goto(site + "/jobs/", wait_until="domcontentloaded")
    page.wait_for_function("window.roleHeld")
    expect(page.get_by_role("heading", name="Вакансии и стажировки")).to_be_visible()
    expect(page.get_by_role("button", name="Выйти")).to_be_visible()
    assert not page.evaluate("Boolean(window.guestFlash)")
    page.evaluate("window.releaseRole()")

    page.goto(site + "/students/profile/", wait_until="domcontentloaded")
    page.wait_for_function("window.roleHeld && window.profileRequested")
    expect(page.locator(".pf-profile")).to_have_count(0)
    expect(page.get_by_role("button", name="Выйти")).to_be_visible()
    page.evaluate("window.releaseRole()")
    expect(page.get_by_role("heading", name=name, exact=True)).to_be_visible()
    assert not page.evaluate("Boolean(window.guestFlash)")
    # An authenticated visit to the root should not paint the guest landing before redirecting.
    page.goto(site)
    page.wait_for_function("window.roleHeld")
    expect(page.locator("[data-guest-landing]")).to_be_hidden()
    assert not page.evaluate("Boolean(window.guestFlash)")
    page.evaluate("sessionStorage.removeItem('qa-delay-role'); window.releaseRole()")
    page.wait_for_url(site + "/jobs/")
    page.goto(site + "/students/profile/")
    expect(page.get_by_role("heading", name=name, exact=True)).to_be_visible()


def open_menu_link(page: Page, label: str) -> None:
    nav = page.get_by_role("navigation", name="Основная навигация", include_hidden=True)
    if page.evaluate('matchMedia("(max-width: 767px)").matches'):
        toggle = page.get_by_role("button", name="Меню", exact=True)
        expect(toggle).to_be_visible()
        if toggle.get_attribute("aria-expanded") != "true":
            toggle.click()
    nav.get_by_role("link", name=label, exact=True).click()


def check_student_revisits(page: Page, update_bio: Callable[[str], None]) -> None:
    """A held network response makes a stale snapshot distinguishable from a fast RPC."""
    origin = page.evaluate("performance.timeOrigin")
    summary = page.locator('[data-profile-section="about"] .pf-card p').first
    initial = summary.inner_text()
    refreshed = "Проверка фонового обновления " + secrets.token_hex(4)
    read = "**/rpc/tn_student_profile"
    held = []
    try:
        open_menu_link(page, "Вакансии")
        expect(page.locator("h1")).to_have_text("Вакансии и стажировки")
        update_bio(refreshed)
        page.route(read, lambda route: held.append(route))
        with page.expect_request(lambda r: r.url.endswith("/rpc/tn_student_profile") and r.method == "POST"):
            open_menu_link(page, "Мой профиль")
        expect(summary).to_have_text(initial)
        assert page.evaluate("performance.timeOrigin") == origin
        assert held
        for request in held:
            request.continue_()
        page.unroute(read)
        expect(summary).to_have_text(refreshed)
        page.go_back()
        expect(page.locator("h1")).to_have_text("Вакансии и стажировки")
        page.go_forward()
        expect(summary).to_have_text(refreshed)
        assert page.evaluate("performance.timeOrigin") == origin
    finally:
        page.unroute(read)
        update_bio(initial)
    page.reload()
    expect(summary).to_have_text(initial)


def check_role_menu(page: Page, items: list[tuple[str, str]]) -> None:
    origin = page.evaluate("performance.timeOrigin")
    for width in (360, 768, 1440):
        page.set_viewport_size({"width": width, "height": 815})
        for label, target in items:
            open_menu_link(page, label)
            expect(page.locator(target)).to_be_visible()
            assert page.evaluate("performance.timeOrigin") == origin, label


def check_layout(page: Page, output: Path) -> list[str]:
    displayed_order(page, SECTION_ORDER)
    grips = page.locator("[data-profile-section] .pl-grip")
    projects = page.locator('[data-profile-section="projects"]')
    sharing_grip = page.locator('[data-profile-section="sharing"] .pl-grip')
    swapped = ["projects", "about", *SECTION_ORDER[2:]]
    custom = [*swapped[:-2], "sharing", "github"]
    endpoint = "**/rest/v1/rpc/tn_save_section_order"
    requests = []
    def record_save(request):
        if urlsplit(request.url).path.endswith("/rpc/tn_save_section_order"):
            requests.append(request.post_data_json)
    page.on("request", record_save)

    for width in (360, 768, 1440):
        page.set_viewport_size({"width": width, "height": 800})
        expect(grips).to_have_count(7)
        expect(page.get_by_role("button", name="Порядок разделов")).to_have_count(0)
        avatar = page.locator(".pf-identity .pf-avatar")
        diameter = avatar.bounding_box()["width"]
        assert diameter >= (192 if width == 1440 else 100), (width, diameter)
        pencil = page.get_by_role("link", name="Редактировать профиль", exact=True)
        expect(pencil.locator("svg")).to_be_visible()
        expect(pencil).to_have_attribute("href", "/students/profile/edit/")
        box, photo = pencil.bounding_box(), avatar.bounding_box()
        assert box and photo and box["width"] >= 44 and box["height"] >= 44
        assert box["x"] <= photo["x"] + photo["width"] + 36
        assert photo["y"] - 48 <= box["y"] <= photo["y"] + photo["height"] + 24
        if width != 360:
            projects.locator(".pl-grip").click()
            with page.expect_response(endpoint) as saved:
                page.locator('[data-order-reset]:visible').click()
            assert saved.value.json() == SECTION_ORDER
            displayed_order(page, SECTION_ORDER)

        if width == 360:
            before = len(requests)
            projects.evaluate("el => window.scrollBy(0, el.getBoundingClientRect().top - 240)")
            heading = projects.locator("h2").bounding_box()
            y = heading["y"] + heading["height"] / 2
            start_offset = page.evaluate("scrollY")
            touch_swipe(page, heading["x"] + 16, y, y - 100)
            page.wait_for_function("start => scrollY > start + 10", arg=start_offset)
            displayed_order(page, SECTION_ORDER)
            add_project = projects.get_by_role("button", name="Добавить проект", exact=True)
            add_project.click()
            dialog = page.get_by_role("dialog", name="Добавить проект", exact=True)
            expect(dialog.locator("[name=title]")).to_be_visible()
            dialog.press("Escape")
            expect(add_project).to_be_focused()
            displayed_order(page, SECTION_ORDER)
            assert len(requests) == before
            page.route(endpoint, lambda route: route.fulfill(
                status=503, content_type="application/json", body='{"message":"Temporary outage"}'), times=1)
            with page.expect_response(endpoint) as failed:
                drag_project(page, touch=True)
            assert failed.value.status == 503
            retry = page.locator("#notices").get_by_role("button", name="Повторить", exact=True)
            expect(retry).to_be_visible()
            displayed_order(page, SECTION_ORDER)
            with page.expect_response(endpoint) as saved:
                retry.press("Enter")
            expect(projects.locator(".pl-grip")).to_be_focused()
        else:
            with page.expect_response(endpoint) as saved:
                drag_project(page, touch=False)
        assert saved.value.json() == swapped
        displayed_order(page, swapped)
        before = len(requests)
        sharing_grip.focus()
        sharing_grip.press("Space")
        sharing_grip.press("ArrowUp")
        displayed_order(page, custom)
        sharing_grip.press("Escape")
        displayed_order(page, swapped)
        expect(sharing_grip).to_be_focused()
        assert len(requests) == before
        sharing_grip.press("Enter")
        sharing_grip.press("ArrowUp")
        with page.expect_response(endpoint) as saved:
            sharing_grip.press("Enter")
        assert saved.value.json() == custom
        expect(sharing_grip).to_be_focused()
        page.reload()
        displayed_order(page, custom)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        projects.scroll_into_view_if_needed()
        projects.hover()
        projects.screenshot(path=output / f"layout-card-{width}.png")
    page.remove_listener("request", record_save)
    return [section for section in custom if section != "sharing"]


def check_inline_profile(page: Page, output: Path) -> None:
    original_url = page.url
    about = page.locator("[data-profile-section=about]")
    pencil = about.locator("[data-edit-section=about]")
    form = about.locator("[data-inline-editor]")
    pencil.click()
    bio = form.get_by_label("Короткое био")
    original = bio.input_value()
    bio.fill("Черновик")
    form.get_by_role("button", name="Отмена").press("Enter")
    expect(pencil).to_be_focused()
    expect(about).to_contain_text(original)
    assert page.url == original_url

    pencil.click()
    bio.fill("Новое описание студенческого проекта.")
    for width in (360, 768, 1440):
        page.set_viewport_size({"width": width, "height": 815})
        about.scroll_into_view_if_needed()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        page.screenshot(path=output / f"inline-about-{width}.png", animations="disabled")

    contacts = page.locator("[data-profile-section=contacts]")
    contacts.locator("[data-edit-section]").click()
    telegram = contacts.locator("input[name=telegram]")
    telegram.fill("https://example.org/contact")
    contacts.get_by_role("button", name="Сохранить").click()
    expect(telegram).to_have_attribute("aria-invalid", "true")
    expect(bio).to_have_value("Новое описание студенческого проекта.")

    page.route("**/rpc/tn_update_profile_section", lambda route: route.fulfill(
        status=503, content_type="application/json", body='{"message":"Сервис недоступен. Повторите сохранение."}'
    ), times=1)
    form.get_by_role("button", name="Сохранить").click()
    expect(form.get_by_role("alert")).to_contain_text("Повторите сохранение")
    expect(bio).to_have_value("Новое описание студенческого проекта.")
    form.get_by_role("button", name="Сохранить").click()
    expect(form).to_have_count(0)
    expect(about).to_contain_text("Новое описание студенческого проекта.")
    expect(telegram).to_have_value("https://example.org/contact")
    expect(pencil).to_be_focused()
    contacts.get_by_role("button", name="Отмена").click()
    assert page.url == original_url
    page.reload()
    expect(about).to_contain_text("Новое описание студенческого проекта.")
    pencil.click()
    bio.fill(original)
    form.get_by_role("button", name="Сохранить").click()
    expect(about).to_contain_text(original)


def check_contact_icons(page: Page) -> None:
    card = page.locator("[data-profile-section=contacts]")
    for label, address in (
        ("Telegram", "https://t.me/talant_qa"),
        ("GitHub", "https://github.com/octocat"),
        ("LinkedIn", "https://www.linkedin.com/in/talant-qa/"),
    ):
        link = card.get_by_role("link", name=label, exact=True)
        expect(link).to_have_attribute("href", address)
        symbol = link.locator("svg[aria-hidden=true] use")
        expect(symbol).to_have_attribute("href", "/static/assets/contact-icons.svg#" + label.lower())
        # An empty SVG still occupies space if its external symbol failed to load.
        page.wait_for_function("use => use.getBBox().width > 0 && use.getBBox().height > 0", arg=symbol.element_handle())


def check_entry_dialogs(page: Page, output: Path, marker: str, pdf: Path) -> None:
    home = page.url
    for section, noun in (("projects", "проект"), ("certificates", "сертификат")):
        card = page.locator("#" + section)
        add_name = "Добавить " + noun
        edit_name = "Редактировать " + noun
        add = card.get_by_role("button", name=add_name, exact=True)
        title = noun.capitalize() + " " + marker
        dialog = page.get_by_role("dialog")
        expect(card.locator("[data-edit-section]")).to_have_count(0)
        expect(card.get_by_role("link", name=add_name)).to_have_count(0)
        expect(add.locator("svg")).to_be_visible()
        origin = page.evaluate("performance.timeOrigin")
        add.press("Enter")
        expect(dialog).to_have_accessible_name(add_name)
        assert dialog.evaluate("el => el.matches(':modal')")
        expect(dialog.locator("[name=title]")).to_be_focused()
        # Tabbing in either direction must never enter an interactive background control.
        for key in ("Tab", "Shift+Tab", "Shift+Tab", "Tab"):
            page.keyboard.press(key)
            assert dialog.evaluate("el => el.contains(document.activeElement) || document.activeElement === document.body")
        save = dialog.get_by_role("button", name="Сохранить", exact=True)
        save.click()
        expect(dialog.locator("[name=title]")).to_have_attribute("aria-invalid", "true")
        dialog.locator("[name=title]").fill(title)
        if section == "projects":
            dialog.locator("[name=description]").fill("Исследование для студентов и сотрудников университета.")
            dialog.locator("[name=status][value=done]").check()
            dialog.locator("[name=started_on_month]").select_option("03")
            save.click()
            expect(dialog.locator("[data-error-for=started_on]")).to_be_visible()
            dialog.locator("[name=started_on_year]").select_option("2025")
            dialog.locator("[name=ended_on_month]").select_option("02")
            dialog.locator("[name=ended_on_year]").select_option("2025")
            save.click()
            expect(dialog.locator("[data-error-for=ended_on]")).to_be_visible()
            dialog.locator("[name=ended_on_year]").select_option("2026")
        else:
            dialog.locator("[name=issuer]").fill("ШЦТ")
            dialog.locator("[name=issued_on_month]").select_option("01")
            dialog.locator("[name=issued_on_year]").select_option("2026")
            dialog.locator("[name=expires_on_month]").select_option("09")
            dialog.locator("[name=expires_on_year]").select_option("2028")
            dialog.locator("[name=upload]").set_input_files(pdf)
            dialog.locator("[name=external_url]").fill("https://example.org/certificate")
            save.click()
            expect(dialog.locator("[data-error-for=external_url]")).to_contain_text("один материал")
            dialog.locator("[name=external_url]").fill("")
        if section == "projects":
            page.route("**/rpc/tn_save_entry", lambda route: route.fulfill(
                status=503, content_type="application/json", body='{"message":"Повторите сохранение."}'
            ), times=1)
            save.click()
            expect(dialog).to_contain_text("Повторите сохранение.")
            expect(dialog.locator("[name=title]")).to_have_value(title)
        save.click()
        expect(dialog).to_have_count(0)
        expect(card.get_by_role("heading", name=title)).to_be_visible()
        expect(add).to_be_focused()
        assert page.url == home and page.evaluate("performance.timeOrigin") == origin
        pencil = card.get_by_role("button", name=f"{edit_name} «{title}»", exact=True)
        expect(pencil.locator("svg")).to_be_visible()
        expect(card.get_by_role("link", name=edit_name)).to_have_count(0)
        pencil.click()
        expect(dialog).to_have_accessible_name(edit_name)
        expect(dialog.locator("[name=title]")).to_have_value(title)
        first, last = ("started_on", "ended_on") if section == "projects" else ("issued_on", "expires_on")
        expect(dialog.locator(f"[name={first}_month]")).to_have_value("03" if section == "projects" else "01")
        expect(dialog.locator(f"[name={last}_year]")).to_have_value("2026" if section == "projects" else "2028")
        for width in (360, 768, 1440):
            page.set_viewport_size({"width": width, "height": 815})
            dialog.locator("[name=title]").focus()
            bounds = dialog.bounding_box()
            assert bounds and bounds["x"] >= 0 and bounds["y"] >= -1
            assert bounds["x"] + bounds["width"] <= width + 1
            assert bounds["y"] + bounds["height"] <= 816
            assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            page.screenshot(path=output / f"{section}-dialog-{width}.png", animations="disabled")
        dialog.locator("[name=title]").fill("Несохранённая правка")
        dialog.get_by_role("button", name="Отмена", exact=True).click()
        expect(pencil).to_be_focused()
        expect(card.get_by_role("heading", name=title)).to_be_visible()
        assert page.url == home and page.evaluate("performance.timeOrigin") == origin

        card.get_by_role("link", name=re.compile("Показать все")).click()
        collection_url = page.url
        expect(card.get_by_role("heading", name=title)).to_be_visible()
        add.click()
        second = "Исследование доступности интерфейсов для студентов Қазақстан Республикасы · " + marker
        dialog.locator("[name=title]").fill(second)
        if section == "certificates":
            dialog.locator("[name=issuer]").fill("Нархоз")
        save.click()
        expect(dialog).to_have_count(0)
        expect(card.get_by_role("button", name=re.compile("^" + edit_name))).to_have_count(2)
        page.set_viewport_size({"width": 360, "height": 815})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        pencil.click()
        expect(dialog.locator("[name=title]")).to_have_value(title)
        field = "description" if section == "projects" else "issuer"
        value = "Обновлено в полном списке"
        if section == "projects":
            other = page.context.new_page()
            other.goto(collection_url)
            other.get_by_role("button", name=f"{edit_name} «{title}»", exact=True).click()
            newer = other.get_by_role("dialog")
            newer.locator("[name=upload]").set_input_files(pdf)
            newer.locator("[name=started_on_month]").select_option("04")
            newer.get_by_role("button", name="Сохранить", exact=True).click()
            expect(newer).to_have_count(0)
            other.close()
        dialog.locator(f"[name={field}]").fill(value)
        save.click()
        expect(dialog).to_have_count(0)
        edited_entry = card.locator("article").filter(has=page.get_by_role("heading", name=title, exact=True))
        expect(edited_entry).to_contain_text(value)
        expect(pencil).to_be_focused()
        assert page.url == collection_url
        page.reload()
        expect(edited_entry).to_contain_text(value)
        if section == "projects":
            expect(edited_entry.locator("canvas[data-pdf]")).to_have_count(1)
            pencil.click()
            expect(dialog.locator("[name=started_on_month]")).to_have_value("04")
            dialog.locator("[name=upload]").set_input_files(
                {
                    "name": "Updated.pdf",
                    "mimeType": "application/pdf",
                    "buffer": pdf.read_bytes(),
                }
            )
            save.click()
            expect(dialog).to_have_count(0)
            pencil.click()
            expect(dialog.locator("[data-selected-file]")).to_have_text("Updated.pdf")
            dialog.locator("[data-remove-file]").click()
            for part in ("month", "year"):
                dialog.locator(f"[name=started_on_{part}]").select_option("")
            save.click()
            expect(dialog).to_have_count(0)
            page.reload()
            expect(edited_entry.locator("canvas[data-pdf]")).to_have_count(0)
            pencil.click()
            expect(dialog.locator("[name=started_on_month]")).to_have_value("")
            expect(dialog.locator("[name=ended_on_year]")).to_have_value("2026")
            dialog.get_by_role("button", name="Отмена", exact=True).click()
        second_pencil = card.get_by_role("button", name=f"{edit_name} «{second}»", exact=True)
        second_pencil.click()
        expect(dialog.locator("[name=title]")).to_have_value(second)
        page.once("dialog", lambda prompt: prompt.accept())
        dialog.get_by_role("button", name="Удалить запись", exact=True).click()
        expect(dialog).to_have_count(0)
        expect(second_pencil).to_have_count(0)
        expect(add).to_be_focused()
        expect(pencil).to_be_visible()
        page.get_by_role("link", name="К портфолио").click()
        expect(card.get_by_role("heading", name=title)).to_be_visible()
        home = page.url


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", default="http://127.0.0.1:8788")
    parser.add_argument("--env", required=True, type=Path, help="Local Supabase environment file")
    parser.add_argument("--output", type=Path, default=Path("test-results/edge-students"))
    args = parser.parse_args()
    env = dict(os.environ)
    for row in args.env.read_text().splitlines():
        if "=" in row and not row.lstrip().startswith("#"):
            key, value = row.removeprefix("export ").split("=", 1)
            env[key] = value.strip().strip('"').strip("'")
    site = local(args.site)
    api = local(env.get("SUPABASE_URL") or env.get("API_URL") or "http://127.0.0.1:57321")
    anon = env.get("SUPABASE_ANON_KEY") or env.get("ANON_KEY") or env["SUPABASE_PUBLISHABLE_KEY"]
    secret = env.get("SUPABASE_SERVICE_ROLE_KEY") or env.get("SERVICE_ROLE_KEY") or env["SUPABASE_SECRET_KEY"]
    suffix = secrets.token_hex(5)
    password = secrets.token_urlsafe(20)
    full_name = "Айсұлу Әбдірахманқызы Константинова-Абдрашитова"
    marker = "QA-" + suffix
    args.output.mkdir(parents=True, exist_ok=True)

    def call(path, data=None, *, key=anon, token=None, method="POST"):
        req = Request(api + path, method=method,
                      headers={"apikey": key, "Authorization": "Bearer " + (token or key),
                               "Content-Type": "application/json"},
                      data=None if data is None else json.dumps(data).encode())
        with urlopen(req, timeout=20) as response:
            body = response.read()
            return json.loads(body) if body else None

    def account(role):
        address = f"{suffix}-{role}@" + ("narxoz.kz" if role == "student" else "example.org")
        user = call("/auth/v1/admin/users", {"email": address, "password": password, "email_confirm": True,
                    "user_metadata": {"talant_app": "talant", "talant_role": role} if role != "university" else {},
                    "app_metadata": {"talant_staff": True} if role == "university" else {}}, key=secret)
        session = call("/auth/v1/token?grant_type=password", {"email": address, "password": password})
        return address, session["access_token"], user["id"]

    student, company, staff = (account(role) for role in ("student", "company", "university"))
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        pdf = Path(tmp, "Сертификат.pdf")
        writer = PdfWriter()
        writer.add_blank_page(width=240, height=160)
        writer.write(pdf)
        image = io.BytesIO()
        # A vertical crop of the site's campus photo puts the face on the right.
        campus = Path(__file__).resolve().parents[1] / "static/assets/talant-students.webp"
        with Image.open(campus) as group:
            group.crop((365, 0, 885, 721)).save(image, format="JPEG", quality=94)
        browser = pw.chromium.launch(channel=os.getenv("TALANT_BROWSER", "chrome"), headless=True,
                                     ignore_default_args=["--disable-back-forward-cache"])

        def login(address):
            context = browser.new_context(viewport={"width": 360, "height": 815}, locale="ru-RU")
            page = context.new_page()
            page.set_default_timeout(12000)
            page.goto(site + "/accounts/login/")
            page.locator('[name="email"]').fill(address)
            page.locator('[name="password"]').fill(password)
            page.locator("main form button[type=submit]").click()
            page.wait_for_url(lambda u: "/accounts/login/" not in u)
            return page

        def widths(page, name):
            for width in (360, 768, 1440):
                page.set_viewport_size({"width": width, "height": 900})
                page.evaluate("document.fonts.ready")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), f"{name} overflows {width}"
                page.evaluate("scrollTo(0,0)")
                page.screenshot(path=args.output / f"{name}-{width}.png")
            page.set_viewport_size({"width": 360, "height": 815})

        page = login(student[0])
        page.goto(site + "/students/profile/")
        form = page.locator("#student-editor")
        form.locator("button[type=submit]").click()
        expect(form.locator("[data-error-for=full_name]")).to_be_visible()
        form.locator("[name=full_name]").fill(full_name)
        form.locator("[name=bio]").fill("Проектирую интерфейсы для студенческих проектов.")
        form.locator("[name=course][value='2']").check()
        form.locator("[name=faculty]").select_option("ШЦТ")
        form.locator("[name=specialty]").select_option("Digital Engineering")
        form.locator("[name=search_status][value=job]").check()
        preview = form.locator("[data-file-preview] [data-avatar-frame]")
        expect(preview).to_have_attribute("data-avatar-frame", "none")
        form.locator("[name=open_projects]").check()
        form.locator("[name=handle]").fill("QA_" + suffix)
        form.locator("[name=github]").fill("https://github.com/octocat")
        form.locator("[name=linkedin]").fill("https://www.linkedin.com/in/talant-qa/")
        form.locator("[name=telegram]").fill("https://t.me/talant_qa")
        uploads = []

        def track_upload(request):
            url = urlsplit(request.url)
            if request.method == "POST" and url.path == "/api/files":
                uploads.append(parse_qs(url.query)["kind"][0])

        page.on("request", track_upload)
        form.locator("[name=upload]").set_input_files({"name":"bad.txt","mimeType":"text/plain","buffer":b"bad"})
        expect(form.locator("[data-error-for=upload]")).to_contain_text("разрешённых")
        form.locator("[name=upload]").set_input_files({"name":"portrait.jpg","mimeType":"image/jpeg","buffer":image.getvalue()})
        dialog = page.get_by_role("dialog", name="Редактировать фото")
        stage = dialog.locator("[data-crop-stage]")
        zoom = dialog.get_by_role("slider")
        zoom.fill("2")
        stage.focus()
        stage.press("ArrowLeft")
        stage.scroll_into_view_if_needed()
        bounds = stage.bounding_box()
        x, y = bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x - bounds["width"] * 0.4, y + bounds["height"] * 0.36, steps=12)
        page.mouse.up()
        dialog.locator("label:has(input[value=working])").click()
        widths(page, "photo-editor")
        dialog.get_by_role("button", name="Применить").click()
        expect(form.locator("[data-file-preview] img")).to_have_attribute("src", re.compile("^blob:"))
        expect(form.locator("[name=search_status][value=none]")).to_be_checked()
        form.locator("[name=search_status][value=internship]").check()
        expect(preview).to_have_attribute("data-avatar-frame", "internship")
        form.locator("[data-file-preview]").click()
        expect(dialog.locator("[name=frame][value=internship]")).to_be_checked()
        dialog.locator("label:has(input[value=job])").click()
        dialog.get_by_role("button", name="Отмена").click()
        expect(form.locator("[name=search_status][value=internship]")).to_be_checked()
        form.locator("[data-file-preview]").click()
        dialog.locator("label:has(input[value=none])").click()
        dialog.get_by_role("button", name="Применить").click()
        expect(form.locator("[name=search_status][value=internship]")).to_be_checked()
        form.locator("[name=search_status][value=none]").check()
        expect(preview).to_have_attribute("data-avatar-frame", "none")
        form.locator("[data-file-preview]").click()
        dialog.locator("label:has(input[value=job])").click()
        dialog.get_by_role("button", name="Применить").click()
        expect(form.locator("[name=search_status][value=job]")).to_be_checked()
        expect(preview).to_have_attribute("data-avatar-frame", "job")
        assert not uploads
        form.get_by_role("combobox", name="Поиск навыков").fill(marker)
        form.get_by_role("option", name=re.compile("Добавить свой")).click()
        expect(form.locator(".skill-chip")).to_contain_text(marker)
        widths(page, "editor")
        page.route("**/api/files?kind=avatar&*", lambda r: r.fulfill(status=503, content_type="application/json",
                   body='{"error":"Не удалось загрузить фото. Попробуйте снова."}'), times=1)
        form.locator("button[type=submit]").click()
        expect(form.locator("[data-error-for=upload]")).to_contain_text("Попробуйте")
        expect(form.locator("[data-file-preview] img")).to_have_attribute("src", re.compile("^blob:"))
        page.route("**/rest/v1/rpc/tn_save_student", lambda r: r.fulfill(status=503, content_type="application/json",
                   body='{"message":"Temporary outage"}'), times=1)
        form.locator("button[type=submit]").click()
        expect(form.locator("[data-form-feedback]")).to_contain_text("Попробуйте", ignore_case=True)
        expect(form.locator("[name=full_name]")).to_have_value(full_name)
        form.locator("button[type=submit]").click()
        expect(page.get_by_role("heading", name=full_name)).to_be_visible()
        expect(page.get_by_role("heading",name="Активность на GitHub")).to_be_visible()
        expect(page.locator(".gh-account")).to_have_attribute("href","https://github.com/octocat")
        confirmation = page.locator("#notices .tn-toast[data-type=success]").filter(has_text="Профиль сохранён")
        expect(confirmation).to_be_visible()
        for width in (360, 768, 1440):
            page.set_viewport_size({"width": width, "height": 815})
            confirmation.hover()
            page.evaluate("window.scrollTo({top: 0, behavior: 'instant'})")
            page.screenshot(path=args.output / f"notification-profile-{width}.png", animations="disabled")
        page.reload()
        avatar = page.locator("header.pf-identity [data-avatar-frame=job] img")
        expect(avatar).to_be_visible()
        expect(confirmation).to_have_count(0)
        avatar_path = avatar.get_attribute("src")
        check_navigation_loading(page, site, full_name)
        check_student_revisits(page, lambda text: call("/rest/v1/rpc/tn_update_profile_section", {
            "p_section": "about", "p_data": {"bio": text},
        }, token=student[1]))
        cropped = page.request.get(site + avatar_path).body()
        assert uploads == ["avatar_original", "avatar", "avatar"]
        owner_profile = call("/rest/v1/rpc/tn_student_profile", {}, token=student[1])
        source_path = "/api/files/" + owner_profile["avatar_original_id"]
        assert page.request.get(site + source_path).body() == image.getvalue()
        crop = owner_profile["avatar_crop"]
        assert crop["zoom"] == 2 and 0.70 < crop["x"] <= 0.76 and 0.32 < crop["y"] < 0.37
        check_inline_profile(page, args.output)
        avatar.click()
        expect(zoom).to_be_enabled()
        expect(zoom).to_have_value("2")
        zoom.press("Home")
        expect(zoom).to_have_value("1")
        dialog.get_by_role("button", name="Отмена").click()
        expect(form.locator("[data-file-preview] img")).to_have_attribute("src", avatar_path)
        form.get_by_role("button", name="Редактировать фото", exact=True).last.click()
        expect(zoom).to_have_value("2")
        dialog.press("Escape")
        page.goto(site + "/students/profile/")
        page.get_by_role("link", name="Редактировать профиль").click()
        page.locator("[name=full_name]").fill("Временное имя")
        page.locator("[data-cancel]").click()
        expect(page.locator("[name=full_name]")).to_have_value(full_name)
        page.goto(site + "/students/profile/")
        check_contact_icons(page)
        check_entry_dialogs(page, args.output, marker, pdf)
        canvas = page.locator("canvas[data-pdf]")
        canvas.scroll_into_view_if_needed()
        expect(page.locator('[data-preview-status]')).to_be_hidden(timeout=25000)
        expect(canvas).to_be_visible()
        assert canvas.evaluate("(c)=>c.width>0 && c.height>0 && c.getContext('2d').getImageData(1,1,1,1).data[3]>0")
        file_path = canvas.get_attribute("data-pdf")
        avatar_path = page.locator("header.pf-identity img").get_attribute("src")
        visitor_order = check_layout(page, args.output)
        widths(page, "portfolio")
        guest = browser.new_context().new_page()
        assert guest.request.get(site + file_path).status in (401,403,404)
        assert guest.request.get(site + avatar_path).status in (401,403,404)
        page.get_by_role("switch").click()
        share_url = page.get_by_label("Публичная ссылка").input_value()
        guest.goto(share_url)
        expect(guest.get_by_role("heading",name=full_name)).to_be_visible()
        displayed_order(guest, visitor_order)
        expect(guest.locator(".pl-grip")).to_have_count(0)
        expect(guest.get_by_role("link", name="Редактировать профиль")).to_have_count(0)
        expect(guest.locator("[data-entry-kind]")).to_have_count(0)
        check_contact_icons(guest)
        assert student[0] not in guest.locator("main").inner_text()
        expect(guest.locator("canvas[data-pdf]")).to_be_visible()
        calendar = guest.locator("[data-github-activity]")
        calendar_url = calendar.get_attribute("data-url")
        assert calendar_url.startswith("/api/github?share=")
        expect(calendar).to_have_attribute("data-state", "ready", timeout=25000)
        cells = calendar.locator("button.gh-day")
        assert 350 <= cells.count() <= 372
        expect(calendar.locator('input[type="date"]')).to_have_count(0)
        tip = calendar.locator("[data-activity-tip]")
        expect(tip).to_be_hidden()
        cells.last.focus()
        cells.last.press("ArrowLeft")
        day = cells.nth(cells.count()-8)
        expect(day).to_be_focused()
        expect(tip).to_be_visible()
        expect(tip).to_have_text(day.get_attribute("aria-label"))
        day.press("Escape")
        expect(tip).to_be_hidden()
        shared_file = guest.locator("canvas[data-pdf]").get_attribute("data-pdf")
        shared_avatar = guest.locator("header.pf-identity img").get_attribute("src")
        assert guest.request.get(site + shared_file).body().startswith(b"%PDF-")
        partial = guest.request.get(site + shared_file, headers={"Range": "bytes=0-4"})
        assert partial.status == 206 and partial.body() == b"%PDF-"
        assert guest.request.get(site + shared_avatar).body() == cropped
        assert guest.request.get(site + source_path + "?" + urlsplit(shared_avatar).query).status in (401,403,404)
        expect(guest.locator("header.pf-identity [data-avatar-frame=job] img")).to_be_visible()
        guest.get_by_role("link",name="Показать все сертификаты").click()
        expect(guest.get_by_role("heading",name="Сертификат " + marker)).to_be_visible()
        expect(guest.locator("[data-entry-kind]")).to_have_count(0)
        page.get_by_role("switch").click()
        expect(page.get_by_role("switch")).to_have_attribute("aria-checked","false")
        guest.reload()
        expect(guest.get_by_role("heading",name="Портфолио недоступно")).to_be_visible()
        guest.go_back(wait_until="commit")
        expect(guest.get_by_role("heading",name="Портфолио недоступно")).to_be_visible()
        assert guest.request.get(site + calendar_url).status in (401,403,404)
        assert guest.request.get(site + shared_file).status in (401,403,404)
        assert guest.request.get(site + shared_avatar).status in (401,403,404)
        page.get_by_role("switch").click()
        expect(page.get_by_label("Публичная ссылка")).not_to_have_value(share_url)
        company_page = login(company[0])
        company_page.goto(site+"/students/catalog/")
        expect(company_page.locator("main")).to_contain_text("одобренным компаниям")
        company_page.goto(site + "/jobs/company/")
        company_page.get_by_label("Название компании").fill(marker)
        company_page.get_by_label("Краткое описание").fill("Университетский партнёр")
        company_page.get_by_label("Контакт представителя").fill("Представитель")
        company_page.get_by_role("button", name="Сохранить изменения", exact=True).click()
        success = "#notices .tn-toast[data-type=success]"
        expect(company_page.locator(success)).to_contain_text("Данные компании сохранены.")
        staff_page = login(staff[0])
        staff_page.goto(site + "/jobs/companies/?q=" + marker)
        application = staff_page.locator("article").filter(has=staff_page.get_by_role("heading", name=marker))
        application.get_by_role("button", name="Одобрить").press("Enter")
        expect(staff_page.locator(success)).to_contain_text("Заявка одобрена.")
        expect(application).to_contain_text("Одобрено")
        check_role_menu(staff_page, [
            ("Вакансии", 'h1:text-is("Вакансии")'), ("Навыки", "#tn-directory-search"),
            ("Студенты", "#catalog-search"), ("Компании", "#tj-companies"),
        ])
        staff_page.close()
        company_page.goto(site + "/students/catalog/")
        check_role_menu(company_page, [
            ("Мои вакансии", 'h1:text-is("Мои вакансии")'), ("Профиль компании", "#tj-company"),
            ("Студенты", "#catalog-search"),
        ])
        query = company_page.locator("[name=name]")
        query.fill(full_name)
        company_page.get_by_role("button",name=re.compile("Фильтры")).click()
        company_page.locator("[name=status][value=job]").check()
        company_page.locator("#catalog-filters").press("Escape")
        expect(company_page.locator("#catalog-filters")).to_be_hidden()
        query.press("Enter")
        expect(company_page.locator("#catalog-results, .rows")).to_contain_text(full_name)
        expect(query).to_be_focused()
        row = company_page.locator(f"#student-{student[2]}")
        catalog_avatar = row.locator("[data-avatar-frame=job] img")
        expect(catalog_avatar).to_be_visible()
        assert company_page.request.get(site + catalog_avatar.get_attribute("src")).body() == cropped
        assert company_page.request.get(site + source_path).status in (401,403,404)
        widths(company_page, "catalog")
        company_page.locator(f".student-person[href*='{student[2]}']").click()
        expect(company_page.get_by_role("heading",name=full_name)).to_be_visible()
        displayed_order(company_page, visitor_order)
        expect(company_page.locator(".pl-grip")).to_have_count(0)
        expect(company_page.get_by_role("link", name="Редактировать профиль")).to_have_count(0)
        expect(company_page.locator("[data-entry-kind]")).to_have_count(0)
        assert student[0] not in company_page.locator("main").inner_text()
        company_page.get_by_role("link", name="К каталогу студентов").press("Enter")
        portfolio_link = row.locator(".student-person")
        expect(portfolio_link).to_be_focused()
        expect(query).to_have_value(full_name)
        portfolio_link.press("Enter")
        expect(company_page.get_by_role("heading", name=full_name)).to_be_visible()
        # Use the restored search while the role check is still in flight.
        # The older background query must never replace the submitted result.
        held_role, held_search = [], []
        role_url, search_url = "**/rpc/tn_role", "**/rpc/tn_student_catalog"
        company_page.route(role_url, lambda route: held_role.append(route))
        with company_page.expect_request(lambda req: req.url.endswith("/rpc/tn_role") and req.method == "POST"):
            company_page.get_by_role("link", name="К каталогу студентов").click()
        expect(query).to_have_value(full_name)
        missing_name = "Нет такого имени " + suffix
        query.fill(missing_name)
        company_page.route(search_url, lambda route: held_search.append(route))
        with company_page.expect_request(lambda req: req.url.endswith("/rpc/tn_student_catalog") and req.method == "POST"):
            query.press("Enter")
        assert held_role and held_search
        with company_page.expect_response(lambda res: res.url.endswith("/rpc/tn_role")) as verified:
            held_role[0].continue_()
        verified.value.finished()
        company_page.unroute(role_url)
        held_search[0].continue_()
        empty = company_page.get_by_role("heading", name="Студенты не найдены")
        expect(empty).to_be_visible()
        company_page.unroute(search_url)
        for request in held_search[1:]:
            with company_page.expect_response(lambda res: res.request == request.request) as background:
                request.continue_()
            background.value.finished()
        expect(company_page.locator("#catalog [data-results]")).to_have_attribute("aria-busy", "false")
        expect(empty).to_be_visible()
        company_page.get_by_role("link",name="Сбросить поиск").click()
        expect(query).to_have_value("")
        page.close()
        browser.close()
    print("Student profile, both file formats, private access, anonymous sharing and revocation, PDF rendering, catalog, retry, keyboard and 360/768/1440 px passed.")
    print("Section order: defaults, pointer and touch drag, keyboard controls, cancel, reset, retry, persistence and visibility passed.")
    print("Entry dialogs: per-record add/edit, full lists, validation and retry, PDF upload, cancel and restore focus, contact icons and guest controls passed.")
    print("Workspace navigation: three roles, held profile and catalog responses, live updates, history and responsive menus passed.")
    print("Screenshots:", args.output.resolve())


if __name__ == "__main__":
    main()
