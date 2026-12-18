"""Check PDF, DOCX and binary DOC imports through the Django profile with an isolated database."""

from __future__ import annotations

import os
import re
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from browser import free_port, sign_in
from playwright.sync_api import Browser, expect, sync_playwright
from resume_word_browser import MIME, W, make_docx

ROOT = Path(__file__).resolve().parents[1]
EMAIL = "resume-check@narxoz.kz"
PASSWORD = "Resume-Local-Checks!"
FIXTURES = """
from django.contrib.auth import get_user_model
from skills.models import SkillAlias
from skills.services import resolve_skill
from students.models import Course, Faculty, PortfolioEntry, StudentProfile
owner = get_user_model().objects.create_user(%r, %r, role="student")
profile = StudentProfile.objects.create(user=owner,full_name="Амина Сейтова",course=Course.objects.first(),
    faculty=Faculty.objects.first(),linkedin="https://www.linkedin.com/in/existing",bio="Мой исходный текст.")
profile.skills.add(resolve_skill("Python"))
entry = PortfolioEntry.objects.create(profile=profile,kind="project",title="Опыт",status="done")
entry.skills.add(resolve_skill("SQL"))
canonical = resolve_skill("Анализ учебных данных")
SkillAlias.objects.create(skill=canonical,name="Когорты студентов")
""" % (EMAIL, PASSWORD)


def check_portfolio_entries(page, origin, dialog, choose_file, manual_pdf):
    lines = [
        "О себе",
        "Изучаю визуализацию данных.",
        "Проекты",
        "Аналитика расписания",
        "Период: ноябрь 2024 — февраль 2025",
        "Описание: Создала дашборд для кураторов.",
        "Технологии: Python и SQL",
        "Статус: Завершён",
        "Сертификаты",
        "Аналитика в образовании",
        "Дата выдачи: 20.06.2025",
        "Действителен до: октябрь 2027",
    ]
    paragraphs = "".join(f"<w:p><w:r><w:t>{line}</w:t></w:r></w:p>" for line in lines)
    document = f'<w:document xmlns:w="{W}"><w:body>{paragraphs}</w:body></w:document>'
    docx = {"name": "Портфолио.docx", "mimeType": MIME + "document", "buffer": make_docx(document=document)}
    launch = page.get_by_role("button", name="Заполнить из резюме")
    received = dialog.locator("[data-entry-notice]")

    def block(kind):
        return dialog.locator(f'.ri-word-document .ri-block-control[data-kind="{kind}"]')

    form = dialog.locator(".ri-entry-review")
    entries = origin + "/students/me/resume/entries/"
    about = origin + "/students/me/resume/about/"
    projects = page.locator('[data-portfolio-card="projects"]')
    certs = page.locator('[data-portfolio-card="certificates"]')
    bio = page.locator('[data-portfolio-card="about"]')

    def confirm(label, endpoint):
        with page.expect_response(
            lambda response: response.url == endpoint and response.request.method == "POST"
        ) as response:
            form.get_by_role("button", name=label).click()
        assert response.value.ok, response.value.text()
        assert response.value.request.headers.get("x-csrftoken")
        return response.value.json(), response.value.request.post_data_json

    launch.click()
    choose_file(docx)
    expect(dialog.locator(".ri-word-document .ri-block-control")).to_have_count(3)
    block("project").click()
    expect(form.locator("[name=title]")).to_have_value("Аналитика расписания")
    expect(form.locator("[name=status]")).to_have_value("done")
    expect(form.locator("[name=description]")).to_have_value("Создала дашборд для кураторов.")
    form.locator("[name=title]").fill("Аналитика расписания ШЦТ")
    created, submitted = confirm("Добавить проект", entries)
    assert created["created"] and submitted["entry"]["title"] == "Аналитика расписания ШЦТ"
    assert (submitted["entry"]["started_on"], submitted["entry"]["ended_on"]) == ("2024-11", "2025-02")
    assert set(submitted["entry"]["skills"]) == {"Python", "SQL"}
    expect(received).to_contain_text("Проект добавлен")
    expect(projects).to_contain_text("Аналитика расписания ШЦТ")
    block("certificate").click()
    form.get_by_role("button", name="Добавить сертификат").click()
    expect(form.locator("[name=issuer]")).to_be_focused()
    form.locator("[name=issuer]").fill("Университет Нархоз")
    _, submitted = confirm("Добавить сертификат", entries)
    assert (submitted["entry"]["issued_on"], submitted["entry"]["expires_on"]) == ("2025-06-20", "2027-10")
    expect(received).to_contain_text("Сертификат добавлен")
    expect(certs).to_contain_text("Университет Нархоз")

    block("about").click()
    expect(form.locator(".ri-entry-current")).to_contain_text("Мой исходный текст.")
    expect(form.locator("[name=bio]")).to_have_value("Изучаю визуализацию данных.")
    form.locator("[name=bio]").fill("Исследую образовательные данные.")
    result, submitted = confirm("Заменить текст", about)
    assert submitted == {"expected": "Мой исходный текст.", "bio": result["bio"]}
    expect(received).to_contain_text("обновлён")
    dialog.get_by_role("button", name="Закрыть окно").click()
    page.reload()
    expect(projects).to_contain_text("Аналитика расписания ШЦТ")
    expect(certs).to_contain_text("Аналитика в образовании")
    expect(bio).to_contain_text("Исследую образовательные данные.")

    launch.click()
    choose_file(docx)
    block("project").click()
    existing, retried = confirm("Добавить проект", entries)
    assert existing["id"] == created["id"] and existing["created"] is False
    expect(received).to_contain_text("уже есть")
    assert "sourceText" not in retried["entry"]

    choose_file(manual_pdf)
    expect(dialog.locator(".ri-sheet canvas")).to_be_visible()
    found = dialog.locator("[data-pane=found]")
    if found.is_visible():
        found.click()
    range_panel = dialog.locator(".ri-manual-range")
    range_panel.locator("summary").press("Enter")
    start = range_panel.get_by_label("Начало фрагмента")
    last_line = start.locator("option").filter(has_text="Строка только в резюме")
    start.select_option(last_line.get_attribute("value"))
    range_panel.get_by_role("button", name="Проверить поля").press("Enter")
    expect(form.locator("[name=title]")).to_have_value(re.compile("Строка только в резюме"))
    form.get_by_role("button", name="Отмена").press("Enter")
    dialog.locator('.ri-entry-row[data-kind="about"]').click()
    picker = form.get_by_label("Фрагмент для «О себе»")
    option = picker.locator("option", has_text="Строка только в резюме").first
    picker.select_option(option.get_attribute("value"))
    expect(form.locator("[name=bio]")).to_have_value(option.text_content())
    form.locator("[name=bio]").fill("Анализирую данные в ШЦТ.")
    result, submitted = confirm("Заменить текст", about)
    assert submitted == {"expected": "Исследую образовательные данные.", "bio": result["bio"]}
    expect(received).to_contain_text("обновлён")
    dialog.get_by_role("button", name="Закрыть окно").click()
    page.reload()
    expect(bio).to_contain_text("Анализирую данные в ШЦТ.")
    expect(projects.locator("h2")).to_contain_text("(2)")
    expect(certs.locator("h2")).to_contain_text("(1)")


def check_manual_range(page, origin, dialog, choose_file):
    lines = ["О себе", "Люблю картографию.", "Образование", "Атлас остановок", "Собрала маршрут и проверила его пешком.",
             "Курс городской географии", "Организация: Школа картографии"]
    body = "".join(f"<w:p><w:r><w:t>{line}</w:t></w:r></w:p>" for line in lines)
    payload = {"name": "Практика.docx", "mimeType": MIME + "document",
               "buffer": make_docx(document=f'<w:document xmlns:w="{W}"><w:body>{body}</w:body></w:document>')}

    def load_document():
        page.get_by_role("button", name="Заполнить из резюме").click()
        choose_file(payload)
        expect(dialog.locator(".ri-entries .ri-entry-row[data-kind=about]")).to_have_count(1)
        found = dialog.locator("[data-pane=found]")
        if found.is_visible():
            found.click()
        panel = dialog.locator(".ri-manual-range")
        panel.locator("summary").press("Enter")
        return panel

    def review(panel, kind, title):
        panel.get_by_label("Добавить как").select_option(kind)
        start, end = panel.get_by_label("Начало фрагмента"), panel.get_by_label("Конец фрагмента")
        start.select_option(start.locator("option").filter(has_text=title).get_attribute("value"))
        end.select_option(index=1)
        expect(end).to_have_value(str(int(start.input_value()) + 1))
        expect(panel.locator(".ri-manual-preview")).to_contain_text(title)
        panel.get_by_role("button", name="Проверить поля").press("Enter")
        form = dialog.locator(".ri-entry-review")
        expect(form.locator("[name=title]")).to_have_value(title)
        return form

    panel = load_document()
    endpoint = origin + "/students/me/resume/entries/"
    for kind, title in [("project", lines[3]), ("certificate", lines[5])]:
        form = review(panel, kind, title)
        if kind == "project":
            expect(form.locator("[name=description]")).to_have_value(lines[4])
            form.get_by_role("button", name="Отмена").press("Enter")
            expect(panel.get_by_role("button", name="Проверить поля")).to_be_focused()
            panel.get_by_role("button", name="Проверить поля").press("Enter")
        else:
            expect(form.locator("[name=issuer]")).to_have_value("Школа картографии")
        with page.expect_response(lambda response: response.url == endpoint) as saved:
            form.locator("[type=submit]").press("Enter")
        assert saved.value.ok and saved.value.json()["created"]
    dialog.get_by_role("button", name="Готово").press("Enter")
    page.reload()
    panel = load_document()
    form = review(panel, "project", lines[3])
    with page.expect_response(lambda response: response.url == endpoint) as duplicate:
        form.locator("[type=submit]").press("Enter")
    assert duplicate.value.ok and not duplicate.value.json()["created"]
    dialog.get_by_role("button", name="Готово").press("Enter")
    page.goto(origin + "/students/me/collections/projects/")
    expect(page.get_by_role("heading", name=lines[3])).to_have_count(1)
    page.goto(origin + "/students/me/collections/certificates/")
    expect(page.get_by_role("heading", name=lines[5])).to_have_count(1)


def check_import(browser: Browser, origin: str) -> None:
    pdf_page = browser.new_page()
    pdf_page.set_content("""
        <meta charset="utf-8"><h1>Амина Сейтова</h1>
        <p>Навыки: Python, SQL, Когорты студентов, Figma, Campus FlowKit.</p>
        <p>Telegram: https://t.me/amina_resume</p><p>LinkedIn: https://www.linkedin.com/in/other</p>
        <p>Телефон: +7 (701) 555-01-16</p>
        <p>Почта: reserve@example.org, amina+cv@example.org</p>
        <p>Строка только в резюме: local-document-only-5468</p>
    """)
    pdf = pdf_page.pdf()
    pdf_page.close()
    width = int(os.getenv("TALANT_RESUME_WIDTH", "1440"))
    with browser.new_context(viewport={"width": width, "height": 900}) as context:
        page = context.new_page()
        page.set_default_timeout(12000)
        errors: list[str] = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        sign_in(page, origin, EMAIL, PASSWORD)
        menu = page.get_by_role("button", name="Меню")
        if menu.is_visible():
            menu.click()
        page.get_by_role("link", name="Мой профиль", exact=True).click()
        expect(page.get_by_role("heading", name="Амина Сейтова")).to_be_visible()
        assert page.locator("[data-resume-open]").count() == 1
        requests = []
        page.on("request", lambda request: requests.append(request))
        page.get_by_role("button", name="Заполнить из резюме").click()
        dialog = page.get_by_role("dialog")
        pick = dialog.get_by_role("button", name="Выбрать файл", exact=True)

        def choose_file(payload):
            button = dialog.locator("[data-pick]")
            expect(button).to_be_in_viewport(ratio=0.99)
            with page.expect_file_chooser() as chooser:
                button.click()
            chooser.value.set_files(payload)

        expect(pick).to_be_focused()
        pdf_file = {"name": "Резюме.pdf", "mimeType": "application/pdf", "buffer": pdf}
        choose_file(pdf_file)
        mark = dialog.get_by_role("button", name=re.compile("Навык.*Анализ учебных данных"))
        mark.click()
        custom = dialog.get_by_role("button", name=re.compile("Навык.*Campus FlowKit"))
        expect(custom).to_be_visible()
        custom.click()
        dialog.get_by_role("button", name="Контакт · Телефон +7 (701) 555-01-16", exact=True).click()
        for address in ["reserve@example.org", "amina+cv@example.org"]:
            dialog.get_by_role("button", name=f"Контакт · Электронная почта {address}", exact=True).click()
        found = dialog.get_by_role("button", name="Найденное")
        if found.is_visible():
            found.click()
        expect(dialog.get_by_role("checkbox", name=re.compile("Python", re.I))).to_be_disabled()
        expect(dialog.get_by_role("checkbox", name=re.compile("SQL", re.I))).to_be_disabled()
        expect(dialog.get_by_role("checkbox", name=re.compile("LinkedIn", re.I))).to_be_disabled()
        expect(dialog.get_by_role("checkbox", name=re.compile("Figma", re.I))).not_to_be_checked()
        expect(dialog.get_by_role("checkbox", name=re.compile("Анализ учебных данных"))).to_be_checked()
        expect(dialog.get_by_role("checkbox", name=re.compile("reserve@example.org"))).not_to_be_checked()
        expect(dialog.get_by_role("checkbox", name=re.compile(r"amina\+cv@example.org"))).to_be_checked()
        dialog.get_by_role("checkbox", name=re.compile("Telegram")).check()
        endpoint = "/students/me/resume/import/"
        denied = page.evaluate(
            """async url => (await fetch(url, {method:'POST',
            headers:{'Content-Type':'application/json'},body:'{"skills":["forbidden"]}'})).status""",
            endpoint,
        )
        assert denied == 403
        with page.expect_response(
            lambda res: res.url == origin + endpoint and res.request.method == "POST"
        ) as saved:
            dialog.get_by_role("button", name="Добавить в профиль").click()
        assert saved.value.status == 200, saved.value.text()
        assert saved.value.request.headers.get("x-csrftoken")
        assert saved.value.request.post_data_json == {
            "skills": ["Анализ учебных данных", "Campus FlowKit"],
            "contacts": {
                "telegram": "https://t.me/amina_resume", "phone": "+7 (701) 555-01-16",
                "contact_email": "amina+cv@example.org",
            },
        }
        expect(dialog).not_to_be_visible()
        card = page.locator('[data-portfolio-card="contacts"]')
        expect(card.locator('a[href="https://t.me/amina_resume"]')).to_be_visible()
        expect(card.locator('a[href="https://www.linkedin.com/in/existing"]')).to_be_visible()
        expect(page.locator('[data-portfolio-card="skills"]')).to_contain_text("Campus FlowKit")
        page.reload()
        expect(card.locator('a[href="https://t.me/amina_resume"]')).to_be_visible()
        expect(card.locator('a[href="mailto:amina+cv@example.org"]')).to_be_visible()
        expect(card.locator('a[href="tel:+77015550116"]')).to_be_visible()
        fresh = page.evaluate("async url => (await fetch(url)).json()", endpoint)
        assert set(fresh["skills"]) == {"Анализ учебных данных", "Python", "SQL", "Campus FlowKit"}, fresh
        assert fresh["contacts"] == {
            "telegram": "https://t.me/amina_resume",
            "github": "",
            "linkedin": "https://www.linkedin.com/in/existing",
            "phone": "+7 (701) 555-01-16",
            "contact_email": "amina+cv@example.org",
        }, fresh
        word_files = [
            (
                {
                    "name": "Резюме.docx",
                    "mimeType": MIME + "document",
                    "buffer": make_docx(
                        document=f"""
                <w:document xmlns:w="{W}"><w:body><w:p><w:r><w:t>Мои инструменты: Python и Figma</w:t>
                </w:r></w:p><w:p><w:r><w:t>Telegram: @another_resume</w:t></w:r></w:p>
                <w:p><w:r><w:t>Телефон: +7 702 555 0110</w:t></w:r></w:p>
                <w:p><w:r><w:t>other@example.org</w:t></w:r></w:p></w:body></w:document>"""
                    ),
                },
                "Figma",
            ),
            (ROOT / "edge-site/tests/fixtures/resume-word97.doc", "JavaScript"),
        ]
        expected_skills = set(fresh["skills"])
        expected_contacts = fresh["contacts"]
        for word_file, skill in word_files:
            page.get_by_role("button", name="Заполнить из резюме").click()
            # Switching formats must dispose of the old PDF and its tentative selection.
            choose_file(pdf_file)
            expect(dialog.locator(".ri-sheet canvas")).to_be_visible()
            if skill == "Figma":
                dialog.get_by_role("button", name="Навык · Figma", exact=True).click()
            choose_file(word_file)
            word = dialog.locator(".ri-word-document")
            mark = word.get_by_role("button", name=re.compile("Навык.*" + skill))
            expect(mark).to_be_visible()
            expect(dialog.locator(".ri-sheet canvas")).to_have_count(0)
            expect(dialog.locator("[data-apply]")).to_be_disabled()
            if skill == "Figma":
                for field in ("Телефон", "Электронная почта"):
                    expect(word.get_by_role("button", name=re.compile(f"Контакт · {field}"))).to_be_disabled()
            if skill == "JavaScript":
                found = dialog.locator("[data-pane=found]")
                if found.is_visible():
                    found.click()
                panel = dialog.locator(".ri-manual-range")
                panel.locator("summary").press("Enter")
                expect(panel.get_by_label("Начало фрагмента").locator("option").filter(has_text=skill).first).to_have_count(1)
                document = dialog.locator("[data-pane=pdf]")
                if document.is_visible():
                    document.click()
            canonical = mark.get_attribute("aria-label").split(" · ", 1)[1]
            mark.click()
            with page.expect_response(
                lambda res: res.url == origin + endpoint and res.request.method == "POST"
            ) as saved:
                dialog.locator("[data-apply]").click()
            assert saved.value.status == 200, saved.value.text()
            assert saved.value.request.post_data_json == {"skills": [canonical], "contacts": {}}
            expect(dialog).not_to_be_visible()
            page.reload()
            expect(page.get_by_role("button", name="Заполнить из резюме")).to_be_visible()
            expected_skills.add(canonical)
            state = page.evaluate("async url => (await fetch(url)).json()", endpoint)
            assert set(state["skills"]) == expected_skills and state["contacts"] == expected_contacts, state
        for request in requests:
            assert request.url.startswith(origin + "/")
            if request.method == "POST":
                assert request.url == origin + endpoint
                assert set(request.post_data_json) <= {"skills", "contacts"}
        check_portfolio_entries(page, origin, dialog, choose_file, pdf_file)
        check_manual_range(page, origin, dialog, choose_file)
        assert not errors, errors


def main() -> None:
    with TemporaryDirectory(prefix="talant-resume-check-") as directory:
        port = free_port()
        origin = f"http://127.0.0.1:{port}"
        env = dict(
            os.environ,
            TALANT_ENV="development",
            TALANT_DATA_DIR=directory,
            DATABASE_URL="",
            TALANT_DEBUG="1",
            TALANT_SITE_URL=origin,
            TALANT_STORAGE_BACKEND="filesystem",
        )
        manage = [sys.executable, str(ROOT / "manage.py")]
        for args in (["migrate"], ["import_skills"], ["shell", "-c", FIXTURES]):
            subprocess.run([*manage, *args], cwd=ROOT, env=env, check=True, stdout=subprocess.DEVNULL)
        with (Path(directory) / "server.log").open("w") as log:
            server = subprocess.Popen(
                [*manage, "runserver", "--noreload", f"127.0.0.1:{port}"],
                cwd=ROOT,
                env=env,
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
                with sync_playwright() as runner:
                    browser = runner.chromium.launch(channel=os.getenv("TALANT_BROWSER") or None)
                    try:
                        check_import(browser, origin)
                    finally:
                        browser.close()
            finally:
                server.terminate()
                server.wait(10)
    print(
        "Django Chromium: PDF/DOCX/DOC, skills, projects, certificates, reviewed bio, reimport and persistence passed."
    )


if __name__ == "__main__":
    main()
