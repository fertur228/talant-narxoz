"""Exercise a newly verified company's catalogue and a staff-created partner in Chrome."""

from __future__ import annotations

from collections.abc import Callable
from io import BytesIO

from PIL import Image
from playwright.sync_api import Browser, Page, Route, expect


def check_companies(
    browser: Browser, origin: str, password: str, confirmation_url: Callable[[], str]
) -> None:
    def login(page: Page, email: str) -> None:
        page.goto(origin + "/accounts/login/")
        page.get_by_label("Электронная почта").fill(email)
        page.get_by_label("Пароль").fill(password)
        page.get_by_role("button", name="Войти", exact=True).click()
        expect(page.get_by_role("button", name="Выйти")).to_be_visible()

    def navigate(page: Page, section: str) -> None:
        link = page.get_by_role("navigation", name="Основная навигация").get_by_role(
            "link", name=section, exact=True
        )
        if page.evaluate("matchMedia('(max-width: 767px)').matches") and not link.is_visible():
            page.get_by_role("button", name="Меню").press("Enter")
        link.press("Enter")

    def assert_fits(page: Page) -> None:
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.url

    errors: list[str] = []
    with browser.new_context(viewport={"width": 360, "height": 840}) as company:
        page = company.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        address = "catalog-hr@example.test"
        page.goto(origin + "/accounts/register/?role=company")
        page.get_by_label("Электронная почта").fill(address)
        page.get_by_label("Пароль").fill(password)
        page.get_by_role("button", name="Зарегистрироваться").click()
        expect(page.get_by_role("heading", name="Проверьте почту")).to_be_visible()
        page.goto(confirmation_url())
        page.get_by_role("button", name="Подтвердить почту").click()
        expect(page.locator("#notices").get_by_text("Почта подтверждена.", exact=False)).to_be_visible()
        login(page, address)
        for width in (360, 768, 1440):
            page.set_viewport_size({"width": width, "height": 880})
            navigate(page, "Студенты")
            page.locator("input[name=name]").fill("Нурбекова")
            page.get_by_role("button", name="Найти", exact=True).press("Enter")
            profile = page.locator("[data-portfolio]").first
            expect(page.locator(".catalog-chip")).to_have_count(1)
            assert_fits(page)
            profile.press("Enter")
            expect(page.get_by_role("heading", name="Алина Нурбекова")).to_be_visible()
            expect(page.get_by_text("student@narxoz.kz")).to_have_count(0)
            expect(page.get_by_role("link", name="Добавить проект")).to_have_count(0)
            expect(page.get_by_role("heading", name="Навигатор по студенческим клубам")).to_be_visible()
            assert_fits(page)
            page.get_by_role("link", name="К каталогу студентов").press("Enter")
            expect(profile).to_be_focused()
            expect(page.locator("input[name=name]")).to_have_value("Нурбекова")
        assert page.request.get(origin + "/jobs/companies/partners/new/").status == 403

    with browser.new_context(viewport={"width": 1440, "height": 900}) as staff:
        page = staff.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        login(page, "staff@narxoz.kz")
        navigate(page, "Компании")
        page.get_by_role("link", name="Добавить партнёра").press("Enter")
        for width in (1440, 768, 360):
            page.set_viewport_size({"width": width, "height": 880})
            expect(page.get_by_role("heading", name="Добавить партнёра")).to_be_visible()
            assert_fits(page)
        name = "Лаборатория городских исследований Әлем"
        page.get_by_label("Название компании").fill(name)
        add = page.get_by_role("button", name="Добавить партнёра")
        add.press("Enter")
        expect(page.get_by_label("Краткое описание")).to_be_focused()
        page.get_by_label("Краткое описание").fill("Полевые исследования и анализ транспортной доступности.")
        page.get_by_label("Сайт", exact=True).fill("https://example.org/")
        page.get_by_label("Контакт представителя").fill("Координатор, hr@example.org")
        image = BytesIO()
        Image.new("RGB", (185, 80), "#991e1e").save(image, "PNG")
        page.locator("[name=logo]").set_input_files(
            {"name": "logo.png", "mimeType": "image/png", "buffer": image.getvalue()}
        )

        def lose_confirmation(route: Route) -> None:
            assert route.fetch(max_redirects=0).status == 204
            route.abort()

        staff.route("**/jobs/companies/partners/new/", lose_confirmation, times=1)
        expect(add).to_be_enabled()
        add.press("Enter")
        expect(page.locator(".request-error")).to_be_visible()
        expect(page.get_by_label("Название компании")).to_have_value(name)
        add.press("Enter")
        partner = page.locator(".management-card").filter(has_text=name)
        expect(partner).to_have_count(1)
        expect(page.locator("#notices").get_by_text(f"Партнёр «{name}» добавлен.", exact=True)).to_have_count(
            1
        )
        expect(partner).to_contain_text("Партнёр без аккаунта")
        expect(partner).to_contain_text("hr@example.org")
        expect(partner.locator("img")).to_be_visible()
        assert (
            partner.locator("img").evaluate("async img => { await img.decode(); return img.naturalWidth; }")
            > 0
        )
        assert_fits(page)
        navigate(page, "Вакансии")
        page.get_by_role("link", name="Создать вакансию").press("Enter")
        company_name = page.get_by_role("combobox", name="Компания")
        company_name.fill(name[:-1])
        page.get_by_role("option").filter(has_text=name).click()
        expect(company_name).to_have_value(name)
        hidden_id = page.locator("[data-employer-id]")
        expect(hidden_id).not_to_have_value("")
        partner_id = hidden_id.input_value()
        title = "Стажировка у партнёра университета"
        page.locator("[name=title]").fill(title)
        page.locator("[name=tasks]").fill("Помогать команде с учебными проектами.")
        page.locator("[name=requirements]").fill("Опыт в студенческой команде.")
        for field, value in (
            ("kind", "internship"),
            ("employment", "part"),
            ("work_format", "remote"),
            ("channel", "email"),
        ):
            page.locator(f"[name={field}]").select_option(value)
        page.locator("[name=destination]").fill("campus@example.test")
        page.get_by_role("button", name="Создать черновик").click()
        page.locator(".management-card").filter(has_text=title).get_by_role(
            "link", name="Редактировать"
        ).click()
        expect(hidden_id).to_have_value(partner_id)
        company_name.fill("Другое название")
        expect(hidden_id).to_have_value("")
        page.locator("[data-editor-revert]").click()
        expect(company_name).to_have_value(name)
        expect(hidden_id).to_have_value(partner_id)
    assert not errors, errors
