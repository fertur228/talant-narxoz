"""Browser regression for portfolio summaries, collections and revocable attachment grants."""

from __future__ import annotations

from datetime import date, timedelta
from io import BytesIO
from pathlib import Path
from urllib.parse import urljoin, urlsplit

from PIL import Image
from playwright.sync_api import Browser, BrowserContext, Locator, Page, expect


def check_public_contacts(page: Page) -> None:
    page.get_by_role("link", name="Редактировать профиль").press("Enter")
    phone = page.get_by_label("Телефон", exact=True)
    email = page.get_by_label("Электронная почта", exact=True)
    address = "p" * 63 + "@example.org"
    phone.fill("+7 (700) 123-45-67")
    email.fill(address)
    page.get_by_role("button", name="Сохранить", exact=True).press("Enter")
    card = page.locator('[data-portfolio-card="contacts"]')
    expect(card.get_by_role("link", name=address)).to_have_attribute("href", "mailto:" + address)
    page.reload()
    expect(card.get_by_role("link", name="+7 (700) 123-45-67")).to_have_attribute("href", "tel:+77001234567")
    pencil = card.get_by_role("link", name="Редактировать раздел «Контакты»")
    for width in (360, 768, 1440):
        page.set_viewport_size({"width": width, "height": 844})
        assert card.evaluate("card => card.scrollWidth <= card.clientWidth + 1")
        pencil.press("Enter")
        expect(phone).to_have_value("+7 (700) 123-45-67")
        expect(email).to_have_value(address)
        email.fill("draft@example.org")
        card.get_by_role("button", name="Отмена").press("Enter")
        expect(pencil).to_be_focused()
        expect(card.get_by_role("link", name=address)).to_be_visible()
    pencil.press("Enter")
    phone.fill("123")
    card.get_by_role("button", name="Сохранить").press("Enter")
    expect(phone).to_be_focused()
    expect(email).to_have_value(address)
    phone.fill("")
    email.fill("")
    card.get_by_role("button", name="Сохранить").press("Enter")
    expect(pencil).to_be_focused()
    page.reload()
    expect(card.locator('a[href^="mailto:"],a[href^="tel:"]')).to_have_count(0)


def check_profile_edits(page: Page) -> None:
    # Server validation must preserve the unsaved browser file and skill selection.
    page.get_by_role("link", name="Редактировать профиль").click()
    save = page.get_by_role("button", name="Сохранить", exact=True)
    expect(save).to_be_disabled()
    name = page.get_by_label("ФИО")
    saved_name = name.input_value()
    name.fill("Әлия Қанатқызы")
    photo = page.locator('input[name="photo"]')
    payload = BytesIO()
    Image.new("RGB", (16, 16), "white").save(payload, "PNG")
    photo.set_input_files({"name": "portrait.png", "mimeType": "image/png", "buffer": payload.getvalue()})
    preview = page.locator("[data-image-editor] img")
    expect(preview).to_be_visible()
    picker = page.locator("[data-skills]")
    original_chips = picker.locator(".skill-chips button").all_text_contents()
    picker.locator(".skill-chips button").first.click()
    page.get_by_label("GitHub", exact=True).fill("https://example.org/person")
    save.click()
    expect(page.locator('[data-field="github"] .form-errors')).to_be_visible()
    expect(name).to_have_value("Әлия Қанатқызы")
    assert photo.evaluate("input => input.files[0].name") == "portrait.png"
    page.get_by_role("button", name="Отменить", exact=True).click()
    expect(preview).to_be_hidden()
    expect(name).to_have_value(saved_name)
    expect(photo).to_have_value("")
    assert picker.locator(".skill-chips button").all_text_contents() == original_chips
    expect(save).to_be_disabled()
    page.get_by_role("link", name="К моему профилю").click()


def check_frame_and_status(page: Page) -> None:
    edit = page.get_by_role("link", name="Редактировать профиль")
    edit.click()
    form = page.locator("form[data-dirty-editor]")
    frame = form.locator("[name=avatar_frame]")
    status = form.get_by_role("group", name="Статус поиска")
    preview = form.locator("[data-avatar-frame]")
    original_status = status.locator(":checked").input_value()
    original_frame = frame.input_value()
    assert original_frame == "none"
    for width in (360, 768, 1440):
        page.set_viewport_size({"width": width, "height": 844})
        frame.select_option("job")
        job = status.get_by_role("radio", name="Ищу работу")
        expect(job).to_be_checked()
        job.press("ArrowRight")
        expect(frame).to_have_value("internship")
        expect(preview).to_have_attribute("data-avatar-frame", "internship")
        status.get_by_role("radio", name="Ищу стажировку").press("ArrowRight")
        expect(frame).to_have_value("working")
        expect(preview).to_contain_text("Работаю")
        frame.select_option("none")
        expect(status.get_by_role("radio", name="Пока не ищу")).to_be_checked()
        job.check()
        expect(frame).to_have_value("none")
        form.get_by_role("button", name="Отменить", exact=True).click()
        expect(frame).to_have_value(original_frame)
        expect(status.locator(":checked")).to_have_value(original_status)
        expect(preview).to_have_attribute("data-avatar-frame", original_frame)
    frame.select_option("working")
    form.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator(".pf-identity")).to_be_visible()
    page.reload()
    expect(page.locator(".pf-identity [data-avatar-frame]")).to_have_attribute("data-avatar-frame", "working")
    expect(page.locator(".pf-facts")).to_contain_text("Пока не ищу")
    edit.click()
    frame.select_option(original_frame)
    status.locator('input[value="' + original_status + '"]').check()
    form.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator(".pf-identity [data-avatar-frame]")).to_have_attribute("data-avatar-frame", original_frame)


def check_github_calendar(page: Page) -> None:
    # Keep the browser regression reproducible without contacting GitHub.
    endpoint = "**/github/"
    page.route(endpoint, lambda route: route.abort())
    page.get_by_role("link", name="Редактировать раздел «Активность на GitHub»").click()
    expect(page.get_by_label("GitHub", exact=True)).to_be_focused()
    page.get_by_label("GitHub", exact=True).fill("https://github.com/test-student")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    box = page.locator("[data-github-activity]")
    retry = box.get_by_role("button", name="Повторить загрузку")
    expect(retry).to_be_visible()
    expect(box.locator(".pf-section-pencil")).to_be_focused()
    days = [
        {
            "date": (date(2025, 1, 1) + timedelta(days=i)).isoformat(),
            "count": int(i == 1),
            "level": int(i == 1),
        }
        for i in range(365)
    ]
    page.unroute(endpoint)
    page.route(endpoint, lambda route: route.fulfill(json={"state": "ready", "stale": False, "days": days}))
    retry.click()
    cells = box.locator("button[data-date]")
    expect(cells).to_have_count(365)
    expect(box.locator("[data-activity-total]")).to_have_text("1")
    expect(box.locator('input[type="date"]')).to_have_count(0)
    tip = box.locator("[data-activity-tip]")
    expect(tip).to_be_hidden()
    cells.last.press("Home")
    page.keyboard.press("ArrowDown")
    expect(cells.nth(1)).to_be_focused()
    expect(tip).to_have_text(cells.nth(1).get_attribute("aria-label"))
    expect(tip).to_contain_text("1 вклад")
    expect(tip).to_be_visible()
    page.keyboard.press("Escape")
    expect(tip).to_be_hidden()
    cells.nth(2).hover()
    expect(tip).to_have_text(cells.nth(2).get_attribute("aria-label"))
    expect(tip).to_be_visible()
    page.get_by_role("link", name="Редактировать раздел «Активность на GitHub»").click()
    page.wait_for_load_state("load")
    expect(page.get_by_label("GitHub", exact=True)).to_have_value("https://github.com/test-student")
    page.get_by_label("GitHub", exact=True).fill("")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.get_by_role("link", name="Редактировать профиль")).to_be_visible()
    saved = page.locator("#notices .tn-toast[data-type=success]").filter(has_text="Изменения сохранены.")
    expect(saved).to_be_visible()
    page.reload()
    expect(saved).to_have_count(0)
    expect(box).to_have_count(0)
    page.unroute(endpoint)


PROJECT = "Карта доступности кампуса"
CERTIFICATE = "Практикум по исследованию интерфейсов"
SEED_PROJECT = "Навигатор по студенческим клубам"
SEED_CERTIFICATE = "Основы анализа данных"
OUTPUT = Path(__file__).resolve().parents[1] / "test-results"


def check_section_links(page: Page) -> None:
    expect(page.locator(".pf-section-pencil")).to_have_count(5)
    expect(page.locator("[data-entry-dialog]")).to_have_count(4)
    profile = page.url
    for width in (360, 768, 1440):
        page.set_viewport_size({"width": width, "height": 844})
        pencil = page.get_by_role("link", name="Редактировать раздел «О себе»")
        pencil.press("Enter")
        bio = page.get_by_label("Короткое описание")
        expect(bio).to_be_focused()
        bio.fill("Черновик из карточки")
        page.get_by_role("button", name="Отмена", exact=True).press("Enter")
        expect(pencil).to_be_focused()
        expect(page.get_by_text("Черновик из карточки", exact=True)).to_have_count(0)
        assert page.url == profile
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    pencil.click()
    bio = page.get_by_label("Короткое описание")
    bio.fill("Био из карточки")
    target = "**/sections/about/edit/"
    page.route(target, lambda route: route.abort())
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator("[data-inline-error]")).to_be_visible()
    expect(bio).to_have_value("Био из карточки")
    page.unroute(target)
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(pencil).to_be_focused()
    expect(page.get_by_text("Био из карточки", exact=True)).to_be_visible()
    page.reload()
    expect(page.get_by_text("Био из карточки", exact=True)).to_be_visible()
    for label, field in (("Навыки", "#skills_skills"), ("Контакты", "#contacts_linkedin")):
        pencil = page.get_by_role("link", name=f"Редактировать раздел «{label}»")
        pencil.press("Enter")
        expect(page.locator(field)).to_be_focused()
        page.get_by_role("button", name="Отмена", exact=True).click()
        expect(pencil).to_be_focused()
    for slug, title in (("projects", SEED_PROJECT), ("certificates", SEED_CERTIFICATE)):
        card = page.locator("#" + slug)
        pencil = article_for(page, title).get_by_role("link", name="Редактировать")
        expect(card.get_by_role("link", name="Добавить")).to_have_count(1)
        expect(card.get_by_role("link", name="Редактировать")).to_have_count(1)
        pencil.press("Enter")
        dialog = page.get_by_role("dialog")
        entry_title = dialog.locator("[name=title]")
        expect(entry_title).to_be_focused()
        expect(entry_title).to_have_value(title)
        entry_title.fill("Черновик записи")
        picker = dialog.get_by_role("combobox", name="Поиск навыков")
        picker.fill("Python")
        expect(picker).to_have_attribute("aria-expanded", "true")
        picker.press("Escape")
        expect(dialog).to_be_visible()
        expect(picker).to_have_attribute("aria-expanded", "false")
        entry_title.press("Escape")
        expect(dialog).to_have_count(0)
        expect(pencil).to_be_focused()
        expect(article_for(page, title)).to_be_visible()
    add = page.get_by_role("link", name="Добавить сертификат")
    for width in (360, 768, 1440):
        page.set_viewport_size({"width": width, "height": 844})
        add.press("Enter")
        dialog = page.get_by_role("dialog", name="Добавить сертификат")
        expect(dialog.locator("[name=title]")).to_be_focused()
        assert dialog.evaluate("el => el.getBoundingClientRect().right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1")
        dialog.get_by_role("button", name="Сохранить").scroll_into_view_if_needed()
        expect(dialog.get_by_role("button", name="Сохранить")).to_be_in_viewport()
        dialog.get_by_role("button", name="Отмена").click()
        expect(add).to_be_focused()
    bio_pencil = page.get_by_role("link", name="Редактировать раздел «О себе»")
    bio_pencil.click()
    open_bio = page.get_by_label("Короткое описание")
    open_bio.fill("Черновик во время добавления сертификата")
    add.click()
    form = page.locator("[data-entry-edit]")
    form.locator("[name=title]").fill("Проверка карточки")
    buffer = BytesIO()
    Image.new("RGB", (14, 14), "blue").save(buffer, format="PNG")
    form.locator("input[type=file]").set_input_files(
        {"name": "проект.png", "mimeType": "image/png", "buffer": buffer.getvalue()}
    )
    form.get_by_role("button", name="Сохранить").click()
    expect(form.locator("[data-field=issuer] .form-errors")).to_be_visible()
    assert form.locator("input[type=file]").evaluate("el => el.files[0].name") == "проект.png"
    form.locator("[name=issuer]").fill("Нархоз")
    target = "**/certificate/new/"
    page.route(target, lambda route: route.abort())
    form.get_by_role("button", name="Сохранить").click()
    expect(form.locator("[data-inline-error]")).to_be_visible()
    expect(form.locator("[name=title]")).to_have_value("Проверка карточки")
    page.unroute(target)
    form.get_by_role("button", name="Сохранить").click()
    expect(add).to_be_focused()
    expect(open_bio).to_have_value("Черновик во время добавления сертификата")
    page.get_by_role("button", name="Отмена", exact=True).click()
    pencil = article_for(page, "Проверка карточки").get_by_role("link", name="Редактировать")
    pencil.click()
    form.locator("[name=title]").fill("Черновик перед удалением")
    form.get_by_role("button", name="Удалить запись").click()
    page.get_by_role("button", name="Вернуться к записи").click()
    expect(form.locator("[name=title]")).to_have_value("Черновик перед удалением")
    form.get_by_role("button", name="Удалить запись").click()
    page.get_by_role("dialog").get_by_role("button", name="Удалить", exact=True).click()
    expect(add).to_be_focused()
    expect(page.get_by_text("Проверка карточки", exact=True)).to_have_count(0)
    switch = page.get_by_role("switch")
    value = switch.get_attribute("aria-checked")
    page.get_by_role("link", name="Редактировать раздел «Доступ к профилю»").press("Enter")
    checkbox = page.get_by_role("checkbox", name="Разрешить просмотр по ссылке")
    expect(checkbox).to_be_focused()
    checkbox.click()
    page.get_by_role("button", name="Отмена", exact=True).click()
    expect(switch).to_have_attribute("aria-checked", value)
    assert page.url == profile


def project_diagram(context: BrowserContext) -> bytes:
    with context.new_page() as document:
        document.set_content("""<!doctype html><html lang="ru"><meta charset="utf-8"><style>
            @page { margin: 0 } * { box-sizing: border-box } body { margin: 0; font: 16px Arial, sans-serif }
            main { height: 160mm; border-left: 7mm solid #346f60; background: #f2f6f2;
                   color: #283732; padding: 9mm }
            header { font-size: 13px; border-bottom: 1px solid #9fb0a5; padding-bottom: 3mm }
            h1 { margin: 13mm 0 6mm; font-size: 32px } li { margin: 4mm 0 }
            </style><main><header>Учебный проект · План исследования</header><h1>Карта доступности кампуса</h1>
            <ol><li>Описать маршруты между корпусами</li><li>Проверить ориентиры на месте</li>
            <li>Протестировать навигацию со студентами</li></ol></main></html>""")
        return document.pdf(width="120mm", height="160mm", print_background=True)


def open_collection(page: Page, section: str, count: int) -> str:
    heading = f"{section} ({count})"
    expect(page.get_by_role("heading", name=heading, exact=True)).to_be_visible()
    link = page.get_by_role("link", name=f"Показать все {section.lower()}", exact=True)
    link.press("Enter")
    expect(page.get_by_role("heading", level=1)).to_have_text(heading)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    return page.url


def article_for(page: Page, name: str) -> Locator:
    return page.locator("article").filter(has=page.get_by_role("heading", name=name, exact=True))


def check_portfolio(browser: Browser, origin: str, password: str) -> None:
    with (
        browser.new_context(viewport={"width": 1440, "height": 900}) as owner,
        browser.new_context(viewport={"width": 360, "height": 844}) as visitor,
    ):
        page = owner.new_page()
        public = visitor.new_page()
        page.goto(origin + "/accounts/login/")
        page.get_by_label("Электронная почта").fill("student@narxoz.kz")
        page.get_by_label("Пароль").fill(password)
        page.get_by_role("button", name="Войти", exact=True).click()
        check_section_links(page)
        check_public_contacts(page)
        check_profile_edits(page)
        check_frame_and_status(page)
        check_github_calendar(page)
        profile = page.url
        open_collection(page, "Сертификаты", 1)
        expect(article_for(page, SEED_CERTIFICATE)).to_be_visible()
        page.get_by_role("link", name="К портфолио").press("Enter")
        projects = open_collection(page, "Проекты", 1)
        expect(article_for(page, SEED_PROJECT)).to_be_visible()
        assert 300 <= visitor.request.get(projects, max_redirects=0).status < 400

        page.get_by_role("link", name="Добавить проект").click()
        page.get_by_label("Название").fill(PROJECT)
        page.get_by_label("О проекте и вашем вкладе").fill("Собрала и проверила маршруты между корпусами.")
        page.get_by_role("radio", name="Завершён").check()
        payload = project_diagram(owner)
        pdf = {"name": "map.pdf", "mimeType": "application/pdf", "buffer": payload}
        attachment = page.get_by_label("Загрузить файл")
        attachment.set_input_files(pdf)
        page.get_by_role("button", name="Снять выбранный файл").click()
        expect(attachment).to_have_value("")
        expect(page.get_by_label("Название")).to_have_value(PROJECT)
        expect(page.get_by_role("radio", name="Завершён")).to_be_checked()
        attachment.set_input_files(pdf)
        page.get_by_role("button", name="Сохранить").click()
        expect(page.get_by_role("heading", level=1)).to_have_text("Проекты (2)")
        assert urlsplit(page.url).path == urlsplit(projects).path
        project = article_for(page, PROJECT)
        private_file = urljoin(origin, project.get_by_role("link", name="Скачать файл").get_attribute("href"))
        assert visitor.request.get(private_file).status == 404
        project.get_by_role("link", name="Редактировать").click()
        page.get_by_label("О проекте и вашем вкладе").fill("Проверила маршруты со студентами первого курса.")
        page.get_by_role("button", name="Сохранить").click()
        expect(project).to_contain_text("Проверила маршруты со студентами первого курса.")
        page.get_by_role("link", name="К портфолио").press("Enter")

        page.get_by_role("link", name="Добавить сертификат").click()
        page.get_by_label("Название").fill(CERTIFICATE)
        page.get_by_label("Организация, выдавшая сертификат").fill("Школа цифровых технологий")
        page.get_by_role("button", name="Сохранить").click()
        expect(page.get_by_role("heading", level=1)).to_have_text("Алина Нурбекова")
        expect(page.locator("#notices .tn-toast[data-type=success]").filter(has_text="Запись сохранена.").last).to_be_visible()
        expect(page.get_by_text(PROJECT, exact=True)).to_be_visible()
        expect(page.get_by_text(CERTIFICATE, exact=True)).to_be_visible()
        expect(page.get_by_text(SEED_PROJECT, exact=True)).to_have_count(0)
        expect(page.get_by_text(SEED_CERTIFICATE, exact=True)).to_have_count(0)
        open_collection(page, "Сертификаты", 2)
        expect(article_for(page, SEED_CERTIFICATE)).to_be_visible()
        expect(article_for(page, CERTIFICATE)).to_be_visible()
        page.get_by_role("link", name="К портфолио").press("Enter")
        open_collection(page, "Навыки", 3)
        for name in ("Figma", "SQL", "UX research"):
            expect(page.get_by_text(name, exact=True)).to_have_count(1)
        page.get_by_role("link", name="К портфолио").press("Enter")

        sharing = page.get_by_role("switch", name="Разрешить просмотр по ссылке")
        sharing.click()
        address = page.get_by_label("Публичная ссылка")
        shared = address.input_value()
        response = public.goto(shared)
        expect(public.locator(".pf-section-pencil")).to_have_count(0)
        assert response.status == 200 and "noindex" in response.headers["x-robots-tag"]
        expect(public.locator("body")).not_to_contain_text("student@narxoz.kz")
        shared_collections = []
        for section, total in (("Сертификаты", 2), ("Навыки", 3), ("Проекты", 2)):
            shared_collections.append(open_collection(public, section, total))
            collection = visitor.request.get(public.url)
            assert (
                "no-store" in collection.headers["cache-control"]
                and "noindex" in collection.headers["x-robots-tag"]
            )
            expect(public.get_by_role("link", name="Добавить")).to_have_count(0)
            expect(public.get_by_role("link", name="Редактировать")).to_have_count(0)
            expect(public.get_by_role("link", name="Удалить")).to_have_count(0)
            expect(public.locator("body")).not_to_contain_text("student@narxoz.kz")
            if section != "Проекты":
                public.get_by_role("link", name="К портфолио").press("Enter")
                assert urlsplit(public.url).path == urlsplit(shared).path

        article = article_for(public, PROJECT)
        preview = article.locator(".pf-thumbnail img")
        preview.scroll_into_view_if_needed()
        expect(preview).not_to_have_js_property("naturalWidth", 0)
        shared_preview = urljoin(origin, preview.get_attribute("src"))
        view_link = article.get_by_role("link", name="Посмотреть PDF")
        shared_view = urljoin(origin, view_link.get_attribute("href"))
        assert article.locator(".pf-thumbnail").get_attribute("href") == view_link.get_attribute("href")
        inline = visitor.request.get(shared_view)
        assert inline.headers["content-disposition"].startswith("inline")
        assert inline.headers["content-type"] == "application/pdf" and inline.body() == payload
        public_link = article.get_by_role("link", name="Скачать файл")
        shared_file = urljoin(origin, public_link.get_attribute("href"))
        with public.expect_download() as transfer:
            public_link.click()
        assert transfer.value.path().read_bytes() == payload

        OUTPUT.mkdir(exist_ok=True)
        for width in (360, 768, 1440):
            public.set_viewport_size({"width": width, "height": 900})
            public.get_by_role("link", name="К портфолио").press("Enter")
            expect(public.get_by_text(SEED_PROJECT, exact=True)).to_have_count(0)
            assert public.evaluate("document.documentElement.scrollWidth <= innerWidth")
            public.screenshot(path=OUTPUT / f"portfolio-summary-{width}.png", full_page=True)
            open_collection(public, "Проекты", 2)
            expect(article_for(public, SEED_PROJECT)).to_be_visible()
            preview.scroll_into_view_if_needed()
            expect(preview).not_to_have_js_property("naturalWidth", 0)
            public.screenshot(path=OUTPUT / f"portfolio-projects-{width}.png", full_page=True)

        sharing.click()
        expect(sharing).to_have_attribute("aria-checked", "false")
        old_urls = (shared, *shared_collections, shared_preview, shared_view, shared_file)
        for url in old_urls:
            assert visitor.request.get(url).status == 404
        sharing.click()
        refreshed = address.input_value()
        assert refreshed != shared
        for url in old_urls:
            assert visitor.request.get(url).status == 404
        public.goto(refreshed)
        open_collection(public, "Проекты", 2)

        page.goto(profile)
        open_collection(page, "Сертификаты", 2)
        article_for(page, CERTIFICATE).get_by_role("link", name="Редактировать").click()
        page.get_by_role("button", name="Удалить запись").click()
        page.get_by_role("button", name="Удалить").click()
        expect(page.get_by_role("heading", level=1)).to_have_text("Сертификаты (1)")
        expect(article_for(page, SEED_CERTIFICATE)).to_be_visible()
