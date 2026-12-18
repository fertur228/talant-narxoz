"""Check the staff card, its vacancy and the representative in separate real browser sessions."""

from collections.abc import Callable
from io import BytesIO
from urllib.parse import parse_qs

from PIL import Image
from playwright.sync_api import Browser, expect


def check_company_team(
    browser: Browser, origin: str, password: str, confirmation_url: Callable[[], str], sign_in: Callable
) -> None:
    company_name = "Лаборатория авторов Әлем"
    title = "Координатор университетской лаборатории"
    description = "Лаборатория помогает студентам запускать исследовательские проекты."
    address = "future-team@example.test"
    with browser.new_context() as staff, browser.new_context() as member:
        page = staff.new_page()
        rep = member.new_page()
        errors: list[str] = []
        for tab in (page, rep):
            tab.on("pageerror", lambda error: errors.append(str(error)))
        sign_in(page, origin, "staff@narxoz.kz", password)
        page.get_by_role("link", name="Вакансии", exact=True).press("Enter")
        page.get_by_role("link", name="Создать вакансию").press("Enter")
        page.get_by_role("combobox", name="Компания").fill(company_name)
        page.locator("[name=title]").fill(title)
        page.locator("[name=tasks]").fill("Координировать встречи.")
        page.locator("[name=requirements]").fill("Общаться с командой.")
        for field, value in [
            ("kind", "job"),
            ("employment", "full"),
            ("work_format", "remote"),
            ("channel", "email"),
        ]:
            page.locator(f"[name={field}]").select_option(value)
        page.locator("[name=destination]").fill("lab@example.test")
        page.get_by_role("button", name="Создать черновик").press("Enter")
        expect(page.get_by_role("link", name=title)).to_be_visible()
        page.get_by_role("link", name="Компании", exact=True).press("Enter")
        card = page.get_by_role("article", name=company_name)
        card.get_by_role("link", name="Редактировать компанию").press("Enter")
        image = BytesIO()
        Image.new("RGB", (120, 80), "#991e1e").save(image, "PNG")
        page.locator("[name=logo]").set_input_files(
            {"name": "logo.png", "mimeType": "image/png", "buffer": image.getvalue()}
        )
        save = page.get_by_role("button", name="Сохранить изменения")
        save.press("Enter")
        expect(card.locator("img")).to_be_visible()
        expect(card.get_by_role("heading", name=company_name)).to_be_focused()
        card.get_by_role("link", name="Редактировать компанию").press("Enter")
        expect(page.get_by_label("Контакт представителя")).to_have_value("")
        page.get_by_label("Краткое описание").fill(description)
        save.press("Enter")
        expect(card).to_contain_text(description)
        card.get_by_role("link", name="Создать вакансию").press("Enter")
        about = page.locator("[name=company_about]")
        expect(about).to_have_value(description)
        expect(page.get_by_role("combobox", name="Компания")).to_have_value(company_name)
        preview = page.get_by_role("button", name="Предпросмотр")
        preview.press("Enter")
        dialog = page.get_by_role("dialog")
        expect(dialog).to_contain_text(description)
        page.keyboard.press("Escape")
        expect(preview).to_be_focused()
        # A user can move focus again before the browser dispatches the dialog's close event.
        preview.press("Enter")
        back = page.get_by_role("link", name="К списку вакансий")
        dialog.evaluate("d => { d.close(); document.querySelector('a.jobs-back').focus(); }")
        expect(page.locator("dialog.vacancy-preview-dialog")).to_have_count(0)
        expect(back).to_be_focused()
        back.press("Enter")
        page.get_by_role("link", name=title).press("Enter")
        expect(page.locator(".vacancy-sections")).to_contain_text(description)
        page.get_by_role("link", name="Редактировать", exact=True).press("Enter")
        expect(about).to_have_value(description)
        page.locator("[name=tasks]").fill("Готовить встречи студентов и партнёров.")
        with page.expect_request(lambda req: req.method == "POST" and req.url.endswith("/edit/")) as saved:
            save.press("Enter")
        assert parse_qs(saved.value.post_data, keep_blank_values=True)["company_about"] == [""]
        expect(page.get_by_role("link", name=title)).to_be_visible()
        page.get_by_role("link", name="Компании", exact=True).press("Enter")
        card.get_by_role("link", name="Редактировать компанию").press("Enter")
        description = "Студенческая лаборатория открыла новое направление."
        page.get_by_label("Краткое описание").fill(description)
        save.press("Enter")
        expect(card).to_contain_text(description)
        page.get_by_role("link", name="Вакансии", exact=True).press("Enter")
        page.get_by_role("link", name=title).press("Enter")
        expect(page.locator(".vacancy-sections")).to_contain_text(description)
        page.get_by_role("link", name="Компании", exact=True).press("Enter")
        card.get_by_role("link", name="Представители").press("Enter")
        invite = page.get_by_role("button", name="Создать приглашение")
        email = page.get_by_label("Рабочая почта представителя")
        for width in (360, 768, 1440):
            page.set_viewport_size({"width": width, "height": 840})
            expect(invite).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        invite.press("Enter")
        expect(email).to_be_focused()
        email.fill("discarded@example.test")
        invite.press("Enter")
        revoke = page.get_by_role("button", name="Отозвать приглашение для discarded@example.test")
        revoke.press("Enter")
        expect(revoke).to_have_count(0)
        email.fill(address.upper())
        invite.press("Enter")
        expect(page.get_by_role("button", name=f"Отозвать приглашение для {address}")).to_be_visible()
        rep.goto(page.get_by_role("link", name="Страница регистрации компании").evaluate("a => a.href"))
        rep.get_by_label("Электронная почта").fill(address)
        rep.get_by_label("Пароль").fill(password)
        rep.get_by_role("button", name="Зарегистрироваться").press("Enter")
        expect(rep.get_by_role("heading", name="Проверьте почту")).to_be_visible()
        rep.goto(confirmation_url())
        rep.get_by_role("button", name="Подтвердить почту").press("Enter")
        expect(rep.locator("#notices")).to_contain_text("Почта подтверждена")
        sign_in(rep, origin, address, password)
        rep.get_by_role("link", name="Профиль компании", exact=True).press("Enter")
        rep.get_by_role("button", name="Принять приглашение").press("Enter")
        expect(rep.get_by_label("Название компании")).to_have_value(company_name)
        rep.get_by_role("link", name="Мои вакансии", exact=True).press("Enter")
        posting = rep.get_by_role("article", name=title)
        expect(posting).to_contain_text("Публикация университета")
        expect(posting.get_by_role("link", name="Редактировать")).to_have_count(0)
        rep.get_by_role("link", name="Профиль компании", exact=True).press("Enter")
        rep.get_by_label("Краткое описание").fill("Устаревшая правка")
        rep.get_by_label("Контакт представителя").fill("team@example.test")
        page.reload()
        remove = page.get_by_role("button", name=f"Отозвать доступ у {address}")
        remove.press("Enter")
        expect(remove).to_have_count(0)
        rep.get_by_role("button", name="Сохранить профиль").press("Enter")
        expect(rep.get_by_role("heading", name="Доступ к компании изменился")).to_be_visible()
        rep.get_by_role("link", name="Открыть профиль компании").press("Enter")
        expect(rep.get_by_label("Название компании")).to_have_value("")
        page.get_by_role("link", name="К списку компаний").press("Enter")
        expect(card).to_contain_text(description)
        assert not errors, errors
