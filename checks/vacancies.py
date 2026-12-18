"""Exercise an employer's publication through moderation and revocation using the actual UI."""

from __future__ import annotations

from playwright.sync_api import Browser, Page, Route, expect


def check_partner_message(page: Page) -> None:
    """Choose one forwarded advert without changing existing editor input."""
    page.get_by_role("link", name="Создать вакансию").click()
    opener = page.get_by_text("Вставить сообщение партнёра", exact=True)
    opener.focus()
    page.keyboard.press("Enter")
    source = page.get_by_label("Текст сообщения")
    source.fill(
        "Oki is hiring a UGC Lead in Astana\n📍 Astana · Full-time · In person\n\n"
        "Oki is hiring a Social Copywriter\n💻 Remote, part-time to start · 4.5 hours per day.\n"
        "💸 $500/month + uncapped bonuses\nHow to apply: team@example.test"
    )
    title = page.locator("[name=title]")
    title.fill("Мой заголовок")
    page.get_by_role("button", name="Разобрать текст").press("Enter")
    candidates = page.get_by_label("Вакансия в сообщении")
    expect(candidates).to_be_focused()
    candidates.press("s")
    expect(candidates).to_have_value("1")
    expect(page.locator("[name=salary]")).to_have_value("")
    page.get_by_role("button", name="Перенести в форму").press("Enter")
    expect(title).to_have_value("Мой заголовок")
    expect(page.locator("[name=work_format]")).to_have_value("remote")
    expect(page.locator("[name=employment]")).to_have_value("part")
    expect(page.locator("[name=salary]")).to_have_value("$500/month")
    expect(page.locator("[name=destination]")).to_have_value("team@example.test")
    page.get_by_role("link", name="К списку вакансий").click()


def check_vacancies(browser: Browser, origin: str, password: str) -> None:
    def login(page: Page, email: str) -> None:
        page.goto(origin + "/accounts/login/")
        page.get_by_label("Электронная почта").fill(email)
        page.get_by_label("Пароль").fill(password)
        page.get_by_role("button", name="Войти", exact=True).click()
        expect(page.get_by_role("button", name="Выйти")).to_be_visible()

    title = "Практика в проектном офисе"
    telegram = "https://t.me/talant_test"
    form = "https://talant.example/apply"
    errors: list[str] = []
    with (
        browser.new_context(viewport={"width": 1440, "height": 900}) as employer,
        browser.new_context(viewport={"width": 390, "height": 844}) as university,
        browser.new_context(viewport={"width": 390, "height": 844}) as learner,
    ):
        company, staff, student = (context.new_page() for context in (employer, university, learner))
        for page in (company, staff, student):
            page.on("pageerror", lambda error: errors.append(str(error)))

        def open_external(page: Page, address: str) -> None:
            apply = page.get_by_role("link", name="Откликнуться")
            expect(apply).to_have_attribute("href", address)
            with page.expect_popup() as result:
                apply.click()
            popup = result.value
            popup.wait_for_load_state()
            assert popup.url == address
            popup.close()

        # Resolve the exact external destinations locally; the test never contacts an employer.
        for context, address in [(employer, telegram), (learner, form)]:
            context.route(address, lambda route: route.fulfill(status=200, body="Тест перехода"))
        login(company, "company@example.test")
        company.get_by_role("link", name="Мои вакансии").click()
        company.get_by_role("link", name="Создать вакансию").click()
        company.locator("[name=title]").fill(title)
        company.locator("[name=intro]").fill("Практика для студентов старших курсов.")
        company.locator("[name=company_about]").fill("Казахстанская команда образовательных проектов.")
        company.locator("[name=tasks]").fill("Помогать с планированием.")
        company.locator("[name=requirements]").fill("Опыт в учебных проектах.")
        company.get_by_role("combobox", name="Поиск навыков").fill("SQL")
        company.get_by_role("option", name="SQL", exact=True).click()
        company.locator("[name=kind]").select_option("job")
        company.locator("[name=employment]").select_option("full")
        company.locator("[name=work_format]").select_option("remote")
        company.locator("[name=channel]").select_option("telegram")
        company.locator("[name=destination]").fill("@talant_test")
        company.locator("[name=conditions]").fill("Гибкое начало рабочего дня.")
        company.locator("[name=application_notes]").fill("Приложите ссылку на портфолио.")
        preview = company.get_by_role("button", name="Предпросмотр")
        preview.focus()
        company.keyboard.press("Enter")
        expect(company.get_by_role("dialog")).to_contain_text("Гибкое начало рабочего дня.")
        company.keyboard.press("Escape")
        expect(preview).to_be_focused()
        expect(company.locator("[name=title]")).to_have_value(title)

        def lose_saved_response(route: Route) -> None:
            # The server commits the draft. The browser only sees a network failure.
            assert route.fetch(max_redirects=0).status == 204
            route.abort()

        employer.route("**/jobs/create/", lose_saved_response, times=1)
        create = company.get_by_role("button", name="Создать черновик")
        create.click()
        expect(company.locator(".request-error")).to_be_visible()
        expect(company.locator("[name=title]")).to_have_value(title)
        create.click()
        card = company.locator(".management-card").filter(has_text=title)
        expect(card).to_have_count(1)
        expect(card).to_contain_text("Черновик")
        card.get_by_role("button", name="Опубликовать").click()
        expect(card).to_contain_text("Опубликована")
        company.get_by_role("link", name=title, exact=True).click()
        open_external(company, telegram)
        login(staff, "staff@narxoz.kz")
        staff.get_by_role("button", name="Меню").click()
        staff.get_by_role("link", name="Вакансии", exact=True).click()
        check_partner_message(staff)
        moderator_card = staff.locator(".management-card").filter(has_text=title)
        moderator_card.get_by_role("button", name="Скрыть").click()
        expect(moderator_card).to_contain_text("Скрыта университетом")
        company.get_by_role("link", name="Мои вакансии", exact=True).click()
        expect(card).to_contain_text("Скрыта университетом")
        card.get_by_role("link", name="Редактировать").click()
        company.locator("[name=channel]").select_option("form")
        company.locator("[name=destination]").fill(form)
        company.get_by_role("button", name="Сохранить изменения").click()
        expect(card).to_contain_text("Скрыта университетом")
        login(student, "student@narxoz.kz")
        student.goto(origin + "/jobs/")
        expect(student.locator(".vacancy-card").filter(has_text=title)).to_have_count(0)
        moderator_card.get_by_role("button", name="Отменить скрытие").click()
        expect(moderator_card).to_contain_text("Опубликована")
        student.reload()
        student.locator(".vacancy-card").filter(has_text=title).click()
        expect(student.get_by_role("heading", name="Коротко о вакансии")).to_be_visible()
        expect(student.locator(".vacancy-section").filter(has_text="Как откликнуться")).to_contain_text(
            "Приложите ссылку на портфолио."
        )
        open_external(student, form)
        card.get_by_role("button", name="Закрыть").click()
        expect(card).to_contain_text("Закрыта")
        assert student.reload().status == 404
        assert not errors, errors
