"""Check the Django workspace against a real server, including an intentionally delayed response."""

from __future__ import annotations

from collections.abc import Callable

from playwright.sync_api import Browser, Page, Route, expect


def check_workspace(
    browser: Browser, origin: str, password: str, sign_in: Callable[[Page, str, str, str], None],
) -> None:
    for width, email, home, away, selector in (
        (360, "student@narxoz.kz", "Мой профиль", "Вакансии", ".pf-identity"),
        (768, "company@example.test", "Профиль компании", "Мои вакансии", "[data-image-editor]"),
        (1440, "staff@narxoz.kz", "Студенты", "Компании", "#catalog"),
    ):
        with browser.new_context(viewport={"width": width, "height": 900}) as context:
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            sign_in(page, origin, email, password)
            content = page.locator(selector)
            expect(content).to_be_visible()
            initial = page.url
            page.evaluate("window.workspaceVisit = 'original document'")

            def navigate(label: str) -> None:
                menu = page.get_by_role("button", name="Меню")
                if menu.is_visible():
                    menu.click()
                page.locator("#site-nav").get_by_role("link", name=label, exact=True).press("Enter")

            navigate(away)
            expect(page.locator("#main [aria-busy=true], main[aria-busy=true]")).to_have_count(0)
            expect(content).to_have_count(0)
            held: list[Route] = []
            page.route(initial, lambda route: held.append(route), times=1)
            with page.expect_request(initial):
                navigate(home)
            # Private company screens must wait for current membership; other home screens can replay.
            if email == "company@example.test":
                expect(content).to_have_count(0)
                expect(page.locator("main[aria-busy=true]")).to_be_visible()
            else:
                expect(content).to_be_visible()
            assert held[0].request.resource_type == "fetch"
            saved = held[0].fetch()
            mark = '<p data-workspace-refresh>Обновлено с сервера</p>'
            held[0].fulfill(response=saved, body=saved.text().replace("</main>", mark + "</main>"))
            expect(page.locator("[data-workspace-refresh]")).to_be_visible()
            assert page.evaluate("window.workspaceVisit") == "original document"
            page.go_back()
            expect(content).to_have_count(0)
            page.go_forward()
            expect(content).to_be_visible()
            assert page.evaluate("window.workspaceVisit") == "original document"
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if email.startswith("student@"):
                page.get_by_role("link", name="Редактировать раздел «О себе»").click()
                bio = page.locator("[data-inline-form] textarea")
                bio.fill("Черновик на этой вкладке")
                navigate(away)
                expect(bio).to_have_count(0)
                navigate(home)
                expect(bio).to_have_value("Черновик на этой вкладке")
                bio.press("Escape")
                expect(bio).to_have_count(0)
                navigate(away)
                board_url = page.url
                query = page.locator("#job-query")
                query.fill("Несуществующая вакансия 71938")
                page.get_by_role("button", name="Найти", exact=True).click()
                expect(page.locator(".vacancy-card")).to_have_count(0)
                held.clear()
                page.route(board_url, lambda route: held.append(route), times=1)
                with page.expect_request(board_url):
                    page.go_back()
                expect(query).to_have_value("")
                expect(page.locator(".vacancy-card").first).to_be_visible()
                held[0].continue_()
            elif email.startswith("company@"):
                navigate("Студенты")
                expect(page.locator("#catalog")).to_be_visible()
                navigate("Мои вакансии")
                expect(page.get_by_role("heading", name="Мои вакансии")).to_be_visible()
                held.clear()
                page.route("**/students/", lambda route: held.append(route), times=1)
                with page.expect_request("**/students/"):
                    navigate("Студенты")
                expect(page.locator("#catalog")).to_be_visible()
                held[0].continue_()
                expect(page.locator("main[aria-busy=true]")).to_have_count(0)
            else:
                for label, heading in (("Вакансии", "Вакансии"), ("Навыки", "Справочник навыков")):
                    navigate(label)
                    expect(page.get_by_role("heading", name=heading, exact=True)).to_be_visible()
            assert page.evaluate("window.workspaceVisit") == "original document"
            # Logout in another tab must retire every cached screen in this one.
            other = context.new_page()
            other.goto(initial)
            other.get_by_role("button", name="Выйти").click()
            expect(page.get_by_role("button", name="Выйти")).to_have_count(0)
            expect(content).to_have_count(0)
            assert not errors, errors
