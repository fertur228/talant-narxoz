"""Check server-side catalogue navigation and the accessible skill picker with real records."""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import Browser, Page, expect


def check_catalog(browser: Browser, origin: str, password: str) -> None:
    def login(page: Page, address: str) -> None:
        page.goto(origin + "/accounts/login/")
        page.get_by_label("Электронная почта").fill(address)
        page.get_by_label("Пароль").fill(password)
        page.get_by_role("button", name="Войти", exact=True).click()
        expect(page.get_by_role("button", name="Выйти")).to_be_visible()

    errors: list[str] = []
    collection_urls: list[str] = []
    with browser.new_context(viewport={"width": 360, "height": 800}) as staff:
        page = staff.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        login(page, "staff@narxoz.kz")
        first = page.locator(".student-name").first
        expect(first).to_be_in_viewport()
        name = page.get_by_label("Имя студента")
        toggle = page.get_by_role("button", name="Фильтры")
        name.fill("Нурбекова")
        expect(page.locator(".catalog-chip")).to_have_count(0)
        toggle.press("Enter")
        page.get_by_label("Открыты к проектам университета").check()
        page.keyboard.press("Escape")
        expect(toggle).to_be_focused()
        page.get_by_role("button", name="Найти", exact=True).click()
        expect(page.locator(".catalog-chip")).to_have_count(2)
        expect(name).to_be_focused()
        row = page.get_by_role("link", name="Открыть портфолио · Алина Нурбекова")
        row.press("Enter")
        filtered_profile = urlsplit(page.url)
        assert parse_qs(filtered_profile.query).get("name") == ["Нурбекова"]
        for section, total in (("Проекты", 1), ("Сертификаты", 1), ("Навыки", 3)):
            page.get_by_role("link", name=f"Показать все {section.lower()}", exact=True).press("Enter")
            expect(page.get_by_role("heading", level=1)).to_have_text(f"{section} ({total})")
            collection_urls.append(page.url)
            assert parse_qs(urlsplit(page.url).query) == parse_qs(filtered_profile.query)
            expect(page.get_by_role("link", name="Добавить")).to_have_count(0)
            expect(page.get_by_role("link", name="Редактировать")).to_have_count(0)
            expect(page.get_by_role("link", name="Удалить")).to_have_count(0)
            page.get_by_role("link", name="К портфолио").press("Enter")
            assert urlsplit(page.url).path == filtered_profile.path
        page.get_by_role("link", name="К каталогу студентов").press("Enter")
        expect(row).to_be_focused()
        expect(name).to_have_value("Нурбекова")
        expect(page.locator(".catalog-chip")).to_have_count(2)
        page.get_by_role("link", name="Снять условие «Проекты университета»").click()
        expect(page.locator(".catalog-chip")).to_have_count(1)
        name.fill("Несуществующий профиль 7193")
        name.press("Enter")
        expect(page.get_by_role("heading", name="Студенты не найдены")).to_be_visible()
        page.get_by_role("link", name="Сбросить поиск").click()
        expect(name).to_be_focused()

    with browser.new_context(viewport={"width": 768, "height": 900}) as student:
        page = student.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        login(page, "student@narxoz.kz")
        for url in collection_urls:
            assert student.request.get(url).status == 403
        page.goto(origin + "/students/me/edit/")
        combo = page.get_by_role("combobox", name="Поиск навыков")
        combo.fill("lighting")
        options = page.get_by_role("listbox", name="Варианты навыков")
        expect(options).to_be_visible()
        combo.press("ArrowDown")
        expect(combo).to_be_focused()
        option = options.get_by_role("option", selected=True)
        expect(combo).to_have_attribute("aria-activedescendant", option.get_attribute("id"))
        combo.press("Escape")
        expect(options).to_be_hidden()
        expect(combo).to_be_focused()
        combo.fill("3D lighting")
        expect(options.get_by_role("option", name="3D lighting", exact=True)).to_be_visible()
        combo.press("ArrowDown")
        combo.press("Enter")
        chip = page.get_by_role("button", name="Убрать навык 3D lighting")
        expect(chip).to_be_visible()
        page.get_by_role("button", name="Отменить", exact=True).click()
        expect(chip).to_have_count(0)

    with browser.new_context() as company:
        page = company.new_page()
        login(page, "company@example.test")
        for url in collection_urls:
            assert page.goto(url).status == 200
            expect(page.get_by_role("link", name="Редактировать")).to_have_count(0)
            expect(page.get_by_role("link", name="Добавить")).to_have_count(0)
            expect(page.get_by_role("link", name="Удалить")).to_have_count(0)
            expect(page.locator("body")).not_to_contain_text("student@narxoz.kz")
    assert not errors, errors
