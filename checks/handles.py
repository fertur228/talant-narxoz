"""Check a nickname change and the resulting filtered portfolio visible to a company."""

from collections.abc import Callable
from pathlib import Path

from playwright.sync_api import Browser, Page, expect


def check_handles(
    browser: Browser, origin: str, password: str, sign_in: Callable[[Page, str, str, str], None], output: Path
) -> None:
    with browser.new_context() as student, browser.new_context() as company:
        owner = student.new_page()
        recruiter = company.new_page()
        sign_in(recruiter, origin, "company@example.test", password)
        claimed = recruiter.locator(".header-handle").inner_text()
        sign_in(owner, origin, "student@narxoz.kz", password)
        owner.locator(".portfolio-handle").press("Enter")
        field = owner.get_by_role("textbox", name="Никнейм")
        field.fill(claimed.upper())
        owner.get_by_role("button", name="Сохранить никнейм").press("Enter")
        expect(owner.get_by_text("Этот никнейм уже занят. Выберите другой.")).to_be_visible()
        expect(field).to_have_value(claimed.upper())
        field.fill("@Alina_Nurbekova")
        owner.get_by_role("button", name="Сохранить никнейм").press("Enter")
        expect(owner.locator(".portfolio-handle")).to_have_text("@alina_nurbekova")
        owner.get_by_role("link", name="Редактировать профиль").press("Enter")
        owner.get_by_label("Специальность", exact=True).select_option(label="Digital Engineering")
        owner.get_by_label("Ободок аватара").select_option(label="Ищу стажировку")
        expect(owner.locator(".student-frame-label")).to_have_text("Ищу стажировку")
        owner.get_by_role("button", name="Сохранить", exact=True).press("Enter")
        expect(owner.locator(".pf-specialty")).to_have_text("Digital Engineering")

        for width in (360, 768, 1440):
            recruiter.set_viewport_size({"width": width, "height": 900})
            recruiter.goto(origin + "/students/")
            name = recruiter.get_by_label("Имя студента или никнейм")
            name.fill("@ALINA_NURBEKOVA")
            recruiter.get_by_role("button", name="Фильтры").press("Enter")
            recruiter.get_by_label("Специальность").select_option(label="Digital Engineering")
            recruiter.get_by_role("button", name="Найти", exact=True).press("Enter")
            expect(recruiter.locator("[data-portfolio]")).to_have_count(1)
            expect(recruiter.locator(".catalog-chip")).to_have_count(2)
            expect(name).to_be_focused()
            toggle = recruiter.get_by_role("button", name="Фильтры")
            if toggle.get_attribute("aria-expanded") == "true":
                toggle.press("Enter")
            recruiter.screenshot(path=output / f"recruiter-catalog-{width}.png")
            recruiter.locator("[data-portfolio]").press("Enter")
            expect(recruiter.locator(".portfolio-handle")).to_have_text("@alina_nurbekova")
            expect(recruiter.locator(".student-frame-label")).to_have_text("Ищу стажировку")
            expect(recruiter.locator(".pf-specialty")).to_have_text("Digital Engineering")
            expect(recruiter.get_by_text("student@narxoz.kz")).to_have_count(0)
            assert recruiter.evaluate("document.documentElement.scrollWidth <= innerWidth")
            recruiter.screenshot(path=output / f"recruiter-portfolio-{width}.png")
            recruiter.get_by_role("link", name="К каталогу студентов").press("Enter")
            expect(recruiter.locator("[data-portfolio]")).to_be_focused()
