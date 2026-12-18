"""Student contact editing in real Pages + Supabase, including public-link revocation."""

from __future__ import annotations

import argparse
from pathlib import Path
from urllib.parse import unquote

from playwright.sync_api import expect, sync_playwright

try:
    from .edge_company_team_browser import browser_tools, launch_browser, local_fixture
except ImportError:
    from edge_company_team_browser import browser_tools, launch_browser, local_fixture


def run(fx, output=None):
    name = "Айсұлу Әбдірахманқызы · Проверка контактов"
    email = "portfolio+" + fx.marker + "@example.org"
    phone = "+1 (202) 555-0148"
    telegram = "https://t.me/talant_example"
    section = '[data-profile-section="contacts"]'

    def state():
        return fx.db("select phone,contact_email,telegram from public.tn_students where id={}",
                     fx.accounts["student"]["id"])[0]

    def contact_links(page):
        card = page.locator(section)
        expect(card.locator('a[href^="tel:"]')).to_have_attribute("href", "tel:+12025550148")
        expect(card.locator('a[href^="tel:"]')).to_contain_text(phone)
        mail = card.locator('a[href^="mailto:"]')
        expect(mail).to_contain_text(email)
        assert unquote(mail.get_attribute("href")) == "mailto:" + email
        expect(card.locator('a[href^="https://t.me/"]')).to_have_attribute("href", telegram)
        return card

    def check_layout(page, name):
        for width in (360, 768, 1440):
            page.set_viewport_size({"width": width, "height": 900})
            page.evaluate("document.fonts.ready")
            page.locator(section).evaluate("card => card.scrollIntoView({behavior:'instant',block:'start'})")
            page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            if output:
                output.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=output / f"{name}-{width}.png", animations="disabled")

    def save(page, form, rpc):
        button = form.get_by_role("button", name="Сохранить", exact=True)
        expect(button).to_be_enabled()
        with page.expect_response(lambda r: r.url.endswith("/rpc/" + rpc) and r.request.method == "POST") as write:
            button.press("Enter")
        assert write.value.ok, write.value.status
        return write.value.request.post_data_json

    try:
        login_email = fx.account("student", role="student")
        with sync_playwright() as playwright:
            browser = launch_browser(playwright)
            session, _, errors, mail_calls = browser_tools(fx, browser)

            owner = session("student")
            owner.goto(fx.site + "/students/profile/edit/")
            form = owner.locator("form#student-editor")
            tel = form.locator("[name=phone]")
            mail = form.locator("[name=contact_email]")
            expect(mail).to_have_value("")
            expect(tel).to_have_value("")
            expect(mail).to_have_attribute("type", "email")
            expect(tel).to_have_attribute("type", "tel")
            form.locator("[name=full_name]").fill(name)
            form.locator('[name=course][value="2"]').check()
            form.locator("[name=telegram]").fill(telegram)
            mail.fill(email)
            tel.fill("12")
            form.get_by_role("button", name="Сохранить", exact=True).press("Enter")
            expect(tel).to_have_attribute("aria-invalid", "true")
            expect(mail).to_have_value(email)
            tel.fill(phone)
            mail.fill("ошибка")
            form.get_by_role("button", name="Сохранить", exact=True).press("Enter")
            expect(mail).to_have_attribute("aria-invalid", "true")
            expect(tel).to_have_value(phone)
            mail.fill(email)
            save(owner, form, "tn_save_student")
            contact_links(owner)
            assert state() == {"phone": phone, "contact_email": email, "telegram": telegram}
            owner.context.close()

            owner = session("student")
            owner.goto(fx.site + "/students/profile/")
            card = contact_links(owner)
            pencil = card.locator("[data-edit-section=contacts]")
            pencil.press("Enter")
            inline = card.locator("[data-inline-editor] form")
            tel, mail = inline.locator("[name=phone]"), inline.locator("[name=contact_email]")
            expect(tel).to_have_value(phone)
            expect(mail).to_have_value(email)
            tel.fill("+1 (202) 555-0193")
            mail.fill("temporary@example.org")
            inline.get_by_role("button", name="Отмена").press("Enter")
            expect(pencil).to_be_focused()
            assert state()["phone"] == phone and state()["contact_email"] == email
            contact_links(owner)
            pencil.press("Enter")
            tel.fill("bad+")
            inline.get_by_role("button", name="Сохранить", exact=True).press("Enter")
            expect(tel).to_have_attribute("aria-invalid", "true")
            tel.fill(phone)
            mail.fill("invalid")
            inline.get_by_role("button", name="Сохранить", exact=True).press("Enter")
            expect(mail).to_have_attribute("aria-invalid", "true")
            mail.fill(email)
            inline.scroll_into_view_if_needed()
            check_layout(owner, "contacts-inline")
            inline.get_by_role("button", name="Отмена").press("Enter")

            share = owner.get_by_role("switch")
            share.click()
            public_url = owner.get_by_label("Публичная ссылка").input_value()
            guest = session()
            guest.goto(fx.site + "/students/catalog/" + fx.accounts["student"]["id"] + "/")
            expect(guest.get_by_role("heading", name="Портфолио недоступно")).to_be_visible()
            expect(guest.locator(section)).to_have_count(0)
            expect(guest.locator("main")).not_to_contain_text(phone)
            guest.goto(public_url)
            contact_links(guest)
            expect(guest.locator("main")).not_to_contain_text(login_email)
            expect(guest.locator("[data-edit-section]")).to_have_count(0)
            guest.locator(section).scroll_into_view_if_needed()
            check_layout(guest, "contacts-public")
            share.click()
            expect(share).to_have_attribute("aria-checked", "false")
            guest.reload()
            expect(guest.get_by_role("heading", name="Портфолио недоступно")).to_be_visible()
            expect(guest.locator("main")).not_to_contain_text(email)
            expect(guest.locator("main")).not_to_contain_text(phone)

            pencil.press("Enter")
            mail.fill("updated@example.org")
            save(owner, inline, "tn_update_profile_section")
            expect(pencil).to_be_visible()
            assert state() == {"phone": phone, "contact_email": "updated@example.org", "telegram": telegram}
            pencil.press("Enter")
            tel.fill("")
            mail.fill("")
            save(owner, inline, "tn_update_profile_section")
            owner.reload()
            expect(owner.locator(section).locator('a[href^="tel:"],a[href^="mailto:"]')).to_have_count(0)
            expect(owner.locator(section).locator('a[href^="https://t.me/"]')).to_have_attribute("href", telegram)
            assert state() == {"phone": "", "contact_email": "", "telegram": telegram}
            assert fx.db("select email from auth.users where id={}", fx.accounts["student"]["id"])[0]["email"] == login_email
            # The open full editor predates a card edit and a CV import.
            owner.goto(fx.site + "/students/profile/edit/")
            full = owner.locator("#student-editor")
            expect(full.locator("[name=phone]")).to_have_value("")
            other = session("student")
            other.goto(fx.site + "/students/profile/")
            other.locator(section).locator("[data-edit-section=contacts]").press("Enter")
            other_inline = other.locator(section).locator("[data-inline-editor] form")
            updated_telegram = "https://t.me/talant_updated"
            other_inline.locator("[name=telegram]").fill(updated_telegram)
            save(other, other_inline, "tn_update_profile_section")
            skill = fx.db("select id::text as id,name from public.tn_skills order by id limit 1")[0]
            imported = fx.rpc("student", "tn_import_resume",
                              p_data={"contacts": {"phone": phone, "contact_email": email}, "skills": [skill["name"]]})
            assert set(imported["added_contacts"]) == {"phone", "contact_email"} and len(imported["added_skills"]) == 1
            bio = "Проверка сохранения личных контактов."
            full.locator("[name=bio]").fill(bio)
            submitted = save(owner, full, "tn_save_student")
            assert submitted == {"p_data": {"bio": bio}, "p_skills": None}, submitted
            expect(owner.locator(section).locator('a[href^="tel:"]')).to_contain_text(phone)
            owner.reload()
            expect(owner.locator(section).locator('a[href^="mailto:"]')).to_contain_text(email)
            expect(owner.locator(section).locator('a[href^="https://t.me/"]')).to_have_attribute("href", updated_telegram)
            reloaded = fx.rpc("student", "tn_student_profile")
            assert reloaded["bio"] == bio and reloaded["manual_skills"] == [skill["id"]]
            assert state() == {"phone": phone, "contact_email": email, "telegram": updated_telegram}
            owner.goto(fx.site + "/students/profile/edit/")
            full.get_by_role("button", name="Убрать навык", exact=False).press("Enter")
            assert save(owner, full, "tn_save_student") == {"p_data": {}, "p_skills": []}
            assert fx.rpc("student", "tn_student_profile")["manual_skills"] == []
            assert not mail_calls and not errors, (mail_calls, errors)
            browser.close()
        print("PASS: full form, keyboard edits, inline validation/cancel/clear, real DB and fresh login,"
              " tel/mailto, private login email, public link and revocation, concurrent edit, 360/768/1440.", flush=True)
    finally:
        fx.cleanup()
        if "student" in fx.accounts:
            assert not fx.db("select id from public.tn_students where id={}", fx.accounts["student"]["id"])
        print("Synthetic account and profile cleanup verified.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--site", default="http://127.0.0.1:8788")
    parser.add_argument("--env", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    run(local_fixture(args), args.output)
