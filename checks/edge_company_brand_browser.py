"""Real logo upload and vacancy description inheritance, using disposable local company records."""

from __future__ import annotations

import argparse
import io
from datetime import date, timedelta
from pathlib import Path
from uuid import UUID, uuid4

from PIL import Image
from playwright.sync_api import expect, sync_playwright

try:
    from .edge_company_team_browser import browser_tools, launch_browser, local_fixture, must_deny
except ImportError:  # Also support "python checks/edge_company_brand_browser.py".
    from edge_company_team_browser import browser_tools, launch_browser, local_fixture, must_deny


def logo_fixture(color, filename):
    buf = io.BytesIO()
    Image.new("RGB", (84, 66), color=color).save(buf, format="PNG")
    return {"name": filename, "mimeType": "image/png", "buffer": buf.getvalue()}


def loaded_logo(container, file_id):
    img = container.locator('img[src*="' + file_id + '"]').first
    expect(img).to_be_visible()
    img.evaluate("img => img.decode()")
    assert img.evaluate("img => img.complete && img.naturalWidth > 0 && img.naturalHeight > 0")


def check_brand(fx, browser, *, publish_locally, output=None):
    context, widths, errors, mail_calls = browser_tools(fx, browser, output)
    sparse_name = "Компания из объявления " + fx.marker
    source = {"title": "Технический черновик " + fx.marker, "tasks": "Помощь команде.",
              "requirements": "Системное мышление.", "kind": "job", "employment": "part", "work_format": "remote",
              "channel": "form", "destination": "https://example.invalid/job", "new_employer": sparse_name,
              "deadline": (date.today() + timedelta(days=14)).isoformat()}
    source_job = fx.rpc("colleague_staff", "tn_save_job", p_id=str(uuid4()), p_data=source, p_skills=[], p_create=True)
    sparse = str(fx.db("select employer_id from public.tn_vacancies where id={} and author_id={}",
                       source_job, fx.accounts["colleague_staff"]["id"])[0]["employer_id"])
    fx.employers.add(sparse)
    alt, alt_name = fx.make_employer("colleague_staff", "другая", partner=True)
    first_about = "Партнёр помогает организаторам студенческих проектов."
    alt_about = fx.rpc("staff", "tn_companies", p_employer=alt)["items"][0]["description"]
    assert alt_about and alt_about != first_about
    staff = context("staff")
    all_companies = "/jobs/companies/"
    editor = all_companies + sparse + "/edit/"
    staff.goto(fx.site + all_companies)
    staff.locator("[name=q]").fill(sparse_name)
    staff.get_by_role("button", name="Найти", exact=True).press("Enter")
    card = staff.locator("#employer-" + sparse)
    edit = card.get_by_role("link", name="Редактировать")
    expect(edit).to_have_attribute("href", editor)
    edit.press("Enter")

    def current():
        return fx.rpc("staff", "tn_companies", p_employer=sparse)["items"][0]

    def save_edit():
        btn = staff.locator("main form button[type=submit]").last
        with staff.expect_response(lambda r: r.url.endswith("/rpc/tn_update_company") and r.request.method == "POST") as updated:
            btn.press("Enter")
        assert updated.value.ok, updated.value.json()

    def open_edit():
        staff.goto(fx.site + editor)
        expect(staff.locator("main [name=name]")).to_have_value(sparse_name)

    def save_job(p):
        with p.expect_response(lambda r: r.url.endswith("/rpc/tn_save_job") and r.request.method == "POST") as result:
            p.locator("#tj-job button[type=submit]").press("Enter")
        assert result.value.ok
        return str(UUID(result.value.json()))

    name_field = staff.locator("main [name=name]")
    expect(name_field).to_have_value(sparse_name)
    expect(staff.locator("main [name=description]")).to_have_value("")
    expect(staff.locator("main [name=contact]")).to_have_value("")
    staff.locator('[name=logo]').set_input_files(logo_fixture("#921e28", "первый.png"))
    save_edit()
    first = current()
    assert first["logo_id"] and not first["description"] and not first["contact"]
    open_edit()
    loaded_logo(staff.locator("#tj-logo-preview"), first["logo_id"])
    widths(staff, "company-logo")
    staff.locator('[name=logo]').set_input_files(logo_fixture("#407382", "второй.png"))
    staff.locator('main [name=description]').fill(first_about)
    save_edit()
    saved = current()
    second_id = saved["logo_id"]
    assert second_id and second_id != first["logo_id"] and saved["description"] == first_about
    open_edit()
    loaded_logo(staff.locator("#tj-logo-preview"), second_id)
    expect(staff.locator('main [name=description]')).to_have_value(first_about)
    print("PASS: another staff member edits a sparse card, saves only a real PNG; reload and replacement with another PNG.", flush=True)

    create = fx.site + "/jobs/create/?company=" + sparse
    staff.goto(create)
    job = staff.locator("#tj-job")
    company = job.locator("[data-employer-name]")
    about = job.locator("[name=company_about]")
    expect(company).to_have_value(sparse_name)
    expect(about).to_have_value(first_about)
    preview = staff.get_by_role("button", name="Предпросмотр")
    preview.press("Enter")
    dialog = staff.get_by_role("dialog")
    expect(dialog).to_contain_text(first_about)
    loaded_logo(dialog, second_id)
    staff.keyboard.press("Escape")
    expect(preview).to_be_focused()
    company.fill(alt_name)
    expect(about).to_have_value(alt_about)
    manual = "Текст только для этой вакансии."
    about.fill(manual)
    company.fill(sparse_name)
    expect(job.locator(".employer-match")).to_contain_text(sparse_name)
    expect(about).to_have_value(manual)
    preview.press("Enter")
    expect(dialog).to_contain_text(manual)
    expect(dialog).not_to_contain_text(first_about)
    staff.keyboard.press("Escape")
    expect(preview).to_be_focused()
    about.click()
    about.press("ControlOrMeta+a")
    about.press("Backspace")
    expect(about).to_have_value("")
    about.press("Tab")
    expect(about).to_have_value(first_about)
    assert current()["description"] == first_about

    staff.goto(create)
    job = staff.locator("#tj-job")
    expect(job.locator("[name=company_about]")).to_have_value(first_about)
    for k, value in source.items():
        if k in {"new_employer", "kind", "employment", "channel", "work_format"}:
            continue
        if k == "title":
            value = "Тест вида студента " + fx.marker
        job.locator("[name=" + k + "]").fill(value)
    for k in ("kind", "employment", "channel", "work_format"):
        job.locator("[name=" + k + "]").select_option(source[k])
    drafted = save_job(staff)
    expect(staff.locator("#vacancy-" + drafted)).to_contain_text("Черновик")
    assert fx.db("select company_about from public.tn_vacancies where id={} and employer_id={}", drafted, sparse)[0]["company_about"] == ""
    detail = fx.site + "/jobs/" + drafted + "/"
    staff.goto(detail)
    expect(staff.locator("main article")).to_contain_text(first_about)
    loaded_logo(staff.locator("main article"), second_id)
    if publish_locally:
        assert not fx.rpc("student", "tn_jobs", p_scope="detail", p_id=drafted)["items"]
        fx.allow_local_publication(sparse, drafted)
        staff.goto(fx.site + "/jobs/manage/")
        own = staff.locator("#vacancy-" + drafted)
        own.get_by_role("button", name="Опубликовать", exact=True).press("Enter")
        expect(own).to_contain_text("Опубликована")
        student = context("student")
        student.goto(detail)
        expect(student.locator("main article")).to_contain_text(first_about)
        loaded_logo(student.locator("main article"), second_id)
        expect(student.get_by_role("link", name="Откликнуться")).to_be_visible()

    staff.goto(detail + "edit/")
    expect(staff.locator("main [name=company_about]")).to_have_value(first_about)
    staff.locator("[name=company_about]").fill(manual)
    if publish_locally:
        other = context("staff")
        other.goto(detail + "edit/")
        other.locator("main [name=conditions]").fill("Изменение графика в соседней вкладке")
        assert save_job(other) == drafted
        other.context.close()
        with staff.expect_response(lambda r: r.url.endswith("/rpc/tn_save_job") and r.request.method == "POST") as conflict:
            staff.locator("#tj-job button[type=submit]").press("Enter")
        assert conflict.value.status == 409, conflict.value.text()
        expect(staff.locator("#tj-job [data-form-errors]")).to_contain_text("Вакансия изменилась")
        expect(staff.locator("[name=company_about]")).to_have_value(manual)
        compare = staff.get_by_role("link", name="Открыть актуальную версию")
        expect(compare).to_have_attribute("target", "_blank")
        with staff.expect_popup() as fresh:
            compare.click()
        actual = fresh.value
        expect(actual.locator("[name=conditions]")).to_have_value("Изменение графика в соседней вкладке")
        expect(actual.locator("[name=company_about]")).to_have_value(first_about)
        actual.close()
        print("PASS: stale vacancy edit returns 409, keeps input and opens the latest saved version in a new tab.", flush=True)
        staff.goto(detail + "edit/")
        staff.locator("[name=company_about]").fill(manual)
    assert save_job(staff) == drafted
    assert fx.db("select company_about from public.tn_vacancies where id={} and employer_id={}", drafted, sparse)[0]["company_about"] == manual
    staff.goto(detail)
    expect(staff.locator("main article")).to_contain_text(manual)
    assert current()["description"] == first_about
    print("PASS: preselected employer, description and logo in preview, switching company and manual override, persisted draft.", flush=True)

    if publish_locally:
        student.reload()
        expect(student.locator("main article")).to_contain_text(manual)
        loaded_logo(student.locator("main article"), second_id)
        expect(student.get_by_role("link", name="Откликнуться")).to_be_visible()
        student.context.close()
        print("PASS: synthetic local publication displays the actual company logo and vacancy description to a student.", flush=True)
        # Parsing an advert initiates a live company lookup. The employer's existing
        # description takes precedence; a brand-new company can use the forwarded copy.
        from_message = "Описание работодателя из присланного объявления."
        for name, expected, override in ((sparse_name, first_about, ""), ("Партнёр из сообщения " + fx.marker, from_message, from_message)):
            staff.goto(fx.site + "/jobs/create/")
            form = staff.locator("#tj-job")
            form.get_by_text("Вставить сообщение партнёра", exact=True).press("Enter")
            form.get_by_label("Текст сообщения").fill(
                f"{name} is hiring a Designer\nО компании: {from_message}\nЗадачи: Делать макеты\n"
                "Требования: Figma\nФормат: Remote, part-time\nОтклик: design@example.invalid"
            )
            form.get_by_role("button", name="Разобрать текст").press("Enter")
            form.get_by_role("button", name="Перенести в форму").press("Enter")
            expect(form.locator(".employer-match")).to_contain_text(name)
            expect(form.locator("[name=company_about]")).to_have_value(expected)
            pasted = save_job(staff)
            result = fx.db("select employer_id,company_about from public.tn_vacancies where id={} and author_id={}",
                           pasted, fx.accounts["staff"]["id"])[0]
            if name != sparse_name:
                fx.employers.add(str(result["employer_id"]))
            else:
                assert str(result["employer_id"]) == sparse
            assert result["company_about"] == override
        print("PASS: existing employer inherits its directory copy; a new employer's draft keeps the pasted copy.", flush=True)

    open_edit()
    staff.get_by_role("checkbox", name="Удалить текущий логотип").check()
    save_edit()
    assert not current()["logo_id"]
    open_edit()
    expect(staff.locator("#tj-logo-preview img")).to_have_count(0)
    assert current()["description"] == first_about
    if publish_locally:
        must_deny(lambda: fx.rpc("nonstaff", "tn_update_company", p_employer=sparse, p_data={"description": manual}))
        # The representative opens an old card shortly before staff add a logo and description.
        own_id, own_name = fx.make_employer("nonstaff", "представитель", partner=False)
        rep = context("nonstaff")
        rep.goto(fx.site + "/jobs/company/")
        expect(rep.locator("main [name=name]")).to_have_value(own_name)
        staff.goto(fx.site + all_companies + own_id + "/edit/")
        expect(staff.locator("main [name=name]")).to_have_value(own_name)
        staff.locator("[name=logo]").set_input_files(logo_fixture("#a04055", "команда.png"))
        staff.locator("main [name=description]").fill(first_about)
        save_edit()
        rep.locator("main [name=contact]").fill("new@example.org")
        with rep.expect_response(lambda r: r.url.endswith("/rpc/tn_patch_own_company") and r.request.method == "POST") as patch:
            rep.locator("main button[type=submit]").last.press("Enter")
        assert patch.value.ok, patch.value.json()
        assert patch.value.request.post_data_json["p_data"] == {"contact": "new@example.org"}
        rep.context.close()
        rep = context("nonstaff")
        rep.goto(fx.site + "/jobs/company/")
        expect(rep.locator("main [name=description]")).to_have_value(first_about)
        expect(rep.locator("main [name=contact]")).to_have_value("new@example.org")
        own = fx.rpc("staff", "tn_companies", p_employer=own_id)["items"][0]
        assert own["logo_id"]
        loaded_logo(rep.locator("#tj-logo-preview"), own["logo_id"])
        rep.context.close()
        print("PASS: independent staff and representative edits survive a new browser session, including logo bytes.", flush=True)
    staff.context.close()
    assert not errors and not mail_calls, (errors, mail_calls)
    print("PASS: removed logo remains removed after reload.", flush=True)


def run_brand(fx, *, publish_locally=False, output=None):
    try:
        fx.account("staff", "university")
        fx.account("colleague_staff", "university")
        if publish_locally:
            fx.account("student", "student")
            fx.account("nonstaff")
        with sync_playwright() as pw:
            browser = launch_browser(pw)
            check_brand(fx, browser, publish_locally=publish_locally, output=output)
            browser.close()
    finally:
        fx.cleanup()
        print("Verified cleanup of scoped company records, drafts, logo files and temporary accounts.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", default="http://127.0.0.1:8788")
    parser.add_argument("--env", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    run_brand(local_fixture(args), publish_locally=True, output=args.output)
