from __future__ import annotations

import io
import tempfile
from datetime import date
from typing import Any
from urllib.parse import urlencode

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, transaction
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from PIL import Image
from pypdf import PdfWriter

from jobs.models import Employer
from skills.models import Skill

from .models import Course, Faculty, PortfolioEntry, Specialty, StudentProfile


def make_pdf(name: str = "report.pdf") -> SimpleUploadedFile:
    stream = io.BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.write(stream)
    return SimpleUploadedFile(name, stream.getvalue(), content_type="application/pdf")


def make_image(extension: str = "png") -> SimpleUploadedFile:
    stream = io.BytesIO()
    Image.new("RGB", (10, 10), "white").save(stream, extension)
    return SimpleUploadedFile("photo." + extension, stream.getvalue(), content_type=f"image/{extension}")


class PortfolioTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        user = get_user_model().objects.create_user
        cls.owner = user("own@narxoz.kz", role="student")
        cls.other = user("other@narxoz.kz", role="student")
        cls.company = user("hr@example.org", role="company")
        cls.staff = user("univ@narxoz.kz", role="university")
        cls.course = Course.objects.get(number=2)
        cls.faculty = Faculty.objects.get(name="ШЦТ")

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.enterContext(override_settings(MEDIA_ROOT=folder.name))
        self.client.force_login(self.owner)
        self.person = StudentProfile.objects.create(
            user=self.owner, full_name="Алина Нурбекова", course=self.course, faculty=self.faculty
        )
        self.edit_data = {
            "full_name": self.person.full_name,
            "course": self.course.pk,
            "faculty": self.faculty.pk,
        }

    def view(self, name: str, *args: Any) -> str:
        return reverse("students:" + name, args=args)

    def create_project(self, **kwargs: Any) -> PortfolioEntry:
        payload = {"title": "Проект", "status": "done", **kwargs}
        self.assertEqual(self.client.post(self.view("entry_new", "project"), payload).status_code, 302)
        return self.person.entries.latest("pk")

    def test_contacts_round_trip_and_older_forms(self):
        edit = self.view("edit")
        section = self.view("inline_section", "contacts")
        contacts = {"phone": "+7 (700) 123-45-67", "contact_email": "portfolio+jobs@example.org"}
        self.assertEqual(self.client.post(edit, {**self.edit_data, **contacts}).status_code, 302)
        self.assertEqual(self.client.post(edit, self.edit_data).status_code, 302)
        for url in [self.view("profile"), section, edit]:
            response = self.client.get(url)
            for value in contacts.values():
                self.assertContains(response, value)
        for invalid in ("+123", "12+345678", "1234567890123456", "+7 700 ext 01"):
            res = self.client.post(section, {"phone": invalid, "contact_email": "jobs@example.org"})
            self.assertEqual(res.status_code, 422)
            self.assertIn("phone", res.json()["errors"])
        for invalid in ("bad", "someone@localhost", "a%0D%0A@example.org", "a@x.org?cc=z"):
            res = self.client.post(section, {"contact_email": invalid})
            self.assertEqual(res.status_code, 422)
            self.assertIn("contact_email", res.json()["errors"])
        self.assertEqual(self.client.post(section, {"github": ""}).status_code, 200)
        self.person.refresh_from_db()
        self.assertEqual((self.person.phone, self.person.contact_email), tuple(contacts.values()))
        self.assertEqual(self.client.post(section, {"contact_email": ""}).status_code, 200)
        self.person.refresh_from_db()
        self.assertEqual(self.person.phone, contacts["phone"])
        self.assertEqual(self.person.contact_email, "")
        self.assertEqual(self.owner.email, self.person.user.email)

    def test_contact_links_follow_sharing_and_keep_login_email_private(self):
        self.client.post(self.view("inline_section", "contacts"), {
            "phone": "+7 (700) 123-45-67", "contact_email": "career?jobs@example.org",
        })
        self.client.post(self.view("sharing"), {"enabled": "1"})
        self.person.refresh_from_db()
        shared = self.view("shared", self.person.share_token)
        company = Client()
        company.force_login(self.company)
        for page in (Client().get(shared), company.get(self.view("detail", self.person.pk))):
            self.assertContains(page, 'href="tel:+77001234567"')
            self.assertContains(page, 'href="mailto:career%3Fjobs@example.org"')
            self.assertNotContains(page, self.owner.email)
        self.client.post(self.view("sharing"), {})
        self.assertEqual(Client().get(shared).status_code, 404)

    def test_portfolio_month_inputs_and_ranges(self):
        project = self.create_project(started_on_month="05", started_on_year="2024",
                                      ended_on_month="05", ended_on_year="2025")
        self.assertEqual((project.started_on, project.ended_on), (date(2024, 5, 1), date(2025, 5, 1)))
        url = self.view("entry_edit", "project", project.pk)
        response = self.client.get(url, HTTP_X_TALANT_INLINE="1")
        self.assertContains(response, 'name="started_on_month"')
        self.assertContains(response, 'name="ended_on_year"')
        self.assertContains(response, '<option value="05" selected>Май</option>', count=2, html=True)
        payload = {"title": "Поиск аудиторий", "status": "done"}
        for ending in ({"ended_on_month": "04", "ended_on_year": "2024"},
                       {"ended_on_month": "", "ended_on_year": "2025"}):
            result = self.client.post(url, {**payload, **ending}, HTTP_X_TALANT_INLINE="1")
            self.assertEqual(result.status_code, 422)
            self.assertIn("ended_on", result.json()["errors"])
        result = self.client.post(url, {**payload, "ended_on_month": "", "ended_on_year": ""})
        self.assertEqual(result.status_code, 302)
        project.refresh_from_db()
        self.assertEqual(project.started_on, date(2024, 5, 1))
        self.assertIsNone(project.ended_on)

    def test_certificate_precision_survives_edit_and_legacy_submission(self):
        data = {"issuer": "Школа", "title": "Анализ данных"}
        entry = self.person.entries.create(**data, kind="certificate", issued_on=date(2024, 3, 22))
        url = self.view("entry_edit", "certificate", entry.pk)
        for dates in ({"issued_on_year": "2024", "issued_on_month": "03", "expires_on": "2024-03"}, {}):
            self.assertEqual(self.client.post(url, {**data, **dates}).status_code, 302)
            entry.refresh_from_db()
            self.assertEqual(entry.issued_on, date(2024, 3, 22))
            self.assertEqual(entry.expires_on, date(2024, 3, 1))
        page = self.client.get(self.view("profile_collection", "certificates"))
        self.assertContains(page, "Действителен до марта 2024")
        self.assertEqual(self.client.post(url, {**data, "issued_on": "2024-02-20"}).status_code, 302)
        entry.refresh_from_db()
        self.assertEqual(entry.issued_on, date(2024, 2, 20))

    def test_profile_required_fields_and_optional_data(self):
        self.client.force_login(self.other)
        response = self.client.post(self.view("edit"), {})
        for field in ("full_name", "course", "faculty"):
            self.assertIn(field, response.context["form"].errors)
        self.assertEqual(self.client.post(self.view("edit"), self.edit_data).status_code, 302)
        person = StudentProfile.objects.get(user=self.other)
        self.assertEqual(person.search_status, StudentProfile.Status.NONE)
        self.assertIsNone(person.share_token)
        invalid = {**self.edit_data, "bio": "я" * 301, "github": "https://example.org/user"}
        form = self.client.post(self.view("edit"), invalid).context["form"]
        self.assertIn("bio", form.errors)
        self.assertIn("github", form.errors)

    def test_specialty_and_working_frame_survive_legacy_edits(self):
        programs = Specialty.objects.filter(faculty=self.faculty)
        self.assertEqual(programs.count(), 5)
        program = programs.get(name="Cybersecurity")
        self.assertIsNone(self.person.specialty)
        self.assertEqual(self.person.avatar_frame, "none")
        edit = self.view("edit")
        self.assertEqual(
            self.client.post(edit, {**self.edit_data, "specialty": "", "bio": "Обновлено"}).status_code, 302
        )
        self.person.refresh_from_db()
        self.assertIsNone(self.person.specialty)
        self.assertEqual(self.person.bio, "Обновлено")
        form = self.client.post(edit, {**self.edit_data, "specialty": "9999"}).context["form"]
        self.assertIn("specialty", form.errors)
        foreign = Specialty.objects.create(
            faculty=Faculty.objects.create(name="Другой факультет"), name="Другая"
        )
        self.assertNotContains(self.client.get(edit), f">{foreign.name}</option>")
        foreign_submission = self.client.post(
            edit, {**self.edit_data, "faculty": foreign.faculty_id, "specialty": foreign.pk}
        )
        self.assertIn("specialty", foreign_submission.context["form"].errors)
        form = self.client.post(
            edit, {**self.edit_data, "specialty": foreign.pk, "avatar_frame": "bad"}
        ).context["form"]
        self.assertIn("specialty", form.errors)
        self.assertIn("avatar_frame", form.errors)
        submitted = {
            **self.edit_data,
            "specialty": program.pk,
            "avatar_frame": "working",
            "search_status": "none",
        }
        self.assertEqual(self.client.post(edit, {**submitted, "photo": make_image()}).status_code, 302)
        self.person.refresh_from_db()
        photo = self.person.photo.name
        self.assertEqual(self.client.post(edit, self.edit_data).status_code, 302)
        self.person.refresh_from_db()
        self.assertEqual(
            (self.person.specialty, self.person.avatar_frame, self.person.search_status),
            (program, "working", "none"),
        )
        self.assertEqual(self.person.photo.name, photo)
        self.client.post(self.view("sharing"), {"enabled": "1"})
        self.person.refresh_from_db()
        public = Client().get(self.view("shared", self.person.share_token))
        for response in [public, self.client.get(self.view("profile"))]:
            self.assertContains(response, 'data-avatar-frame="working"')
            self.assertContains(response, "Работаю")
            self.assertContains(response, "Cybersecurity")
        self.client.force_login(self.staff)
        filtered = self.client.get(self.view("catalog"), {"specialty": program.pk})
        self.assertEqual(filtered.context["page"].paginator.count, 1)
        self.assertContains(filtered, 'data-avatar-frame="working"')
        self.assertEqual(
            self.client.get(self.view("catalog"), {"specialty": "invalid"}).context["page"].paginator.count, 0
        )
        self.assertEqual(
            self.client.get(self.view("catalog"), {"specialty": foreign.pk}).context["page"].paginator.count,
            0,
        )
        self.client.force_login(self.owner)
        self.assertEqual(self.client.post(edit, {**self.edit_data, "specialty": ""}).status_code, 302)
        self.person.refresh_from_db()
        self.assertIsNone(self.person.specialty)
        self.assertEqual(self.person.avatar_frame, "working")

    def test_frame_status_updates_remain_consistent_for_legacy_forms_and_retries(self):
        for changes, expected in (
            ({"search_status": "job"}, ("none", "job")),
            ({"avatar_frame": "internship"}, ("internship", "internship")),
            ({"search_status": "none"}, ("working", "none")),
            ({"avatar_frame": "working", "search_status": "job"}, ("job", "job")),
            ({"avatar_frame": "working", "search_status": "job"}, ("job", "job")),
            ({"avatar_frame": "none"}, ("none", "job")),
            ({"search_status": "internship"}, ("none", "internship")),
        ):
            with self.subTest(changes=changes):
                self.assertEqual(self.client.post(self.view("edit"), {**self.edit_data, **changes}).status_code, 302)
                self.person.refresh_from_db()
                self.assertEqual((self.person.avatar_frame, self.person.search_status), expected)
        with self.assertRaises(IntegrityError), transaction.atomic():
            StudentProfile.objects.filter(pk=self.person.pk).update(avatar_frame="working")

    def test_private_portfolio_files_and_scoped_mutations(self):
        self.client.post(self.view("edit"), {**self.edit_data, "photo": make_image()})
        entry = self.create_project(file=make_pdf())
        detail = self.view("detail", self.person.pk)
        asset = self.view("asset", self.person.pk, "entry", entry.pk)
        photo = self.view("asset", self.person.pk, "photo", 0)
        for url in (asset, photo):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200)
            self.assertIn("no-store", response.headers["Cache-Control"])
            self.assertTrue(b"".join(response))
        self.client.logout()
        for url in (asset, photo):
            self.assertEqual(self.client.get(url).status_code, 404)
        self.assertEqual(self.client.get(detail).status_code, 302)
        self.client.force_login(self.other)
        self.assertEqual(self.client.get(self.view("catalog")).status_code, 403)
        self.assertEqual(self.client.get(detail).status_code, 403)
        for url in (asset, photo):
            self.assertEqual(self.client.get(url).status_code, 404)
        self.client.post(self.view("edit"), {**self.edit_data, "full_name": "Другой", "user": self.owner.pk})
        self.assertEqual(self.client.post(self.view("entry_delete", entry.pk)).status_code, 404)
        self.assertEqual(
            self.client.post(self.view("entry_edit", "project", entry.pk), {"title": "Чужой"}).status_code,
            404,
        )
        self.person.refresh_from_db()
        self.assertEqual(self.person.full_name, self.edit_data["full_name"])
        self.client.force_login(self.staff)
        detail_response = self.client.get(detail)
        self.assertContains(detail_response, self.person.full_name)
        self.assertContains(detail_response, self.owner.email)
        self.assertEqual(self.client.get(asset).status_code, 200)
        self.assertEqual(self.client.post(self.view("entry_delete", entry.pk)).status_code, 403)

    def test_verified_company_can_read_catalog_before_and_after_moderation(self):
        self.client.post(self.view("edit"), {**self.edit_data, "photo": make_image()})
        entry = self.create_project(file=make_pdf())
        detail = self.view("detail", self.person.pk)
        assets = [
            self.view("asset", self.person.pk, kind, entry.pk)
            for kind in ("entry", "entry-preview", "entry-view")
        ]
        assets.append(self.view("asset", self.person.pk, "photo", 0))
        self.client.force_login(self.company)
        for approval in (None, *Employer.Approval.values):
            with self.subTest(approval=approval):
                if approval:
                    Employer.objects.update_or_create(
                        representative=self.company, defaults={"name": "Компания", "approval": approval}
                    )
                catalog = self.client.get(self.view("catalog"), {"name": "Нурбекова"})
                self.assertContains(catalog, self.person.full_name)
                self.assertNotContains(catalog, self.owner.email)
                response = self.client.get(detail)
                self.assertContains(response, "К каталогу студентов")
                self.assertNotContains(response, self.owner.email)
                self.assertNotContains(response, self.view("entry_edit", "project", entry.pk))
                for url in assets:
                    downloaded = self.client.get(url)
                    self.assertEqual(downloaded.status_code, 200)
                    self.assertIn("no-store", downloaded["Cache-Control"])
                    self.assertTrue(b"".join(downloaded))
        for url in (
            self.view("edit"),
            self.view("entry_delete", entry.pk),
            reverse("jobs:companies"),
            reverse("jobs:partner_create"),
        ):
            self.assertEqual(self.client.post(url).status_code, 403)
        self.company.is_active = False
        self.company.save(update_fields=["is_active"])
        self.assertEqual(self.client.get(detail).status_code, 302)
        self.assertEqual(self.client.get(self.view("catalog")).status_code, 302)
        for url in assets:
            self.assertEqual(self.client.get(url).status_code, 404)

    def test_public_link_revokes_portfolio_and_materials_and_rotates(self):
        entry = self.create_project(file=make_pdf())
        self.client.post(
            self.view("edit"), {**self.edit_data, "photo": make_image(), "github": "https://github.com/alina"}
        )
        sharing = self.view("sharing")
        self.client.post(sharing, {"enabled": "1"})
        self.person.refresh_from_db()
        old_token = self.person.share_token
        public = Client()
        old_urls = [
            self.view("shared", old_token),
            self.view("shared_asset", old_token, self.person.pk, "entry", entry.pk),
            self.view("shared_asset", old_token, self.person.pk, "photo", 0),
        ]
        response = public.get(old_urls[0])
        self.assertContains(response, "https://github.com/alina")
        self.assertNotContains(response, self.owner.email)
        self.assertIn("noindex", response.headers["X-Robots-Tag"])
        for url in old_urls:
            response = public.get(url)
            self.assertEqual(response.status_code, 200)
            self.assertIn("no-store", response.headers["Cache-Control"])
            self.assertTrue(b"".join(response))
        self.client.post(sharing, {"enabled": "0"})
        for url in old_urls:
            self.assertEqual(public.get(url).status_code, 404)
        self.client.post(sharing, {"enabled": "1"})
        self.person.refresh_from_db()
        self.assertNotEqual(old_token, self.person.share_token)
        for url in old_urls:
            self.assertEqual(public.get(url).status_code, 404)

    def test_resource_validation_replacement_clear_and_cleanup(self):
        payload = {"title": "Новый курс", "issuer": "Нархоз", "issued_on": "2025-06-06"}
        new = self.view("entry_new", "certificate")
        for extra, field in (
            ({"file": make_pdf(), "external_url": "https://example.org/view"}, "external_url"),
            ({"file": SimpleUploadedFile("bad.jpg", b"binary")}, "file"),
            ({"file": SimpleUploadedFile("bad.pdf", b"%PDF-1.7\nnot a PDF\n%%EOF")}, "file"),
            ({"file": SimpleUploadedFile("large.pdf", b"0" * (10 * 1024 * 1024 + 1))}, "file"),
            ({"file": [make_pdf(), make_pdf()]}, "file"),
            ({"issuer": ""}, "issuer"),
        ):
            self.assertIn(field, self.client.post(new, {**payload, **extra}).context["form"].errors)
        self.assertEqual(self.person.entries.count(), 0)
        self.assertEqual(self.client.post(new, {**payload, "file": make_pdf()}).status_code, 302)
        entry = self.person.entries.get()
        edit = self.view("entry_edit", "certificate", entry.pk)
        first = entry.file.name
        storage = entry.file.storage
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.post(edit, {**payload, "file": make_image("webp")}).status_code, 302)
        self.assertFalse(storage.exists(first))
        entry.refresh_from_db()
        second = entry.file.name
        url = "https://example.org/proof"
        self.assertIn(
            "external_url", self.client.post(edit, {**payload, "external_url": url}).context["form"].errors
        )
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(
                self.client.post(edit, {**payload, "remove_file": "on", "external_url": url}).status_code, 302
            )
        entry.refresh_from_db()
        self.assertFalse(storage.exists(second))
        self.assertFalse(entry.file)
        self.assertEqual(entry.external_url, url)
        self.assertEqual(self.client.post(edit, payload).status_code, 302)
        entry.refresh_from_db()
        self.assertEqual(entry.external_url, "")
        self.assertEqual(self.client.post(self.view("entry_delete", entry.pk)).status_code, 302)
        self.assertFalse(self.person.entries.exists())

    def test_union_of_skills_and_filtered_catalog(self):
        common = Skill.objects.create(name="Статистика")
        project_only = Skill.objects.create(name="Python")
        self.person.skills.add(common)
        project = self.create_project(skills=[common.pk, project_only.pk])
        self.client.post(
            self.view("entry_new", "certificate"), {"title": "Курс", "issuer": "ШЦТ", "skills": [common.pk]}
        )
        self.assertSetEqual(set(self.person.all_skills()), {common, project_only})
        self.client.force_login(self.staff)
        response = self.client.get(
            self.view("catalog"),
            {"name": "НУРБЕКОВА", "skill": "python", "course": self.course.pk, "status": "none"},
        )
        self.assertContains(response, self.person.full_name)
        self.assertEqual(response.context["count_label"], "1 студент")
        self.assertEqual(response.context["filter_count"], 2)
        skill_chip = next(chip for chip in response.context["chips"] if chip["label"] == "Навык: python")
        self.assertEqual(
            skill_chip["query"],
            urlencode({"name": "НУРБЕКОВА", "course": self.course.pk, "status": "none"}),
        )
        self.assertNotContains(
            self.client.get(self.view("catalog"), {"projects": "1"}), self.person.full_name
        )
        self.client.force_login(self.owner)
        self.client.post(self.view("entry_delete", project.pk))
        self.assertSetEqual(set(self.person.all_skills()), {common})
        self.person.skills.clear()
        self.assertSetEqual(set(self.person.all_skills()), {common})

    def test_catalog_detail_preserves_filters_page_and_card_anchor(self):
        self.client.force_login(self.company)
        skill = Skill.objects.create(name="Дизайн")
        self.person.skills.add(skill)
        peers = get_user_model().objects.bulk_create(
            [get_user_model()(email=f"peer{i}@narxoz.kz", role="student") for i in range(24)]
        )
        people = StudentProfile.objects.bulk_create(
            [
                StudentProfile(
                    user=user,
                    full_name=f"Алина {i}",
                    search_name=f"алина {i}",
                    course=self.course,
                    faculty=self.faculty,
                )
                for i, user in enumerate(peers)
            ]
        )
        for person in people:
            person.skills.add(skill)
        query = {
            "name": "Алина",
            "skill": "дизайн",
            "course": str(self.course.pk),
            "status": "none",
            "page": "2",
        }
        encoded = urlencode(query)
        catalog = self.view("catalog")
        result = self.client.get(catalog, query)
        self.assertEqual(result.context["catalog_query"], encoded)
        person = list(result.context["page"])[0]
        detail = self.view("detail", person.pk)
        self.assertIn(detail + "?" + encoded.replace("&", "&amp;"), result.content.decode())
        back = self.client.get(detail, query).content.decode()
        self.assertIn(f'href="{catalog}?{encoded.replace("&", "&amp;")}#student-{person.pk}"', back)

    def test_retried_portfolio_create_reuses_saved_entry_and_file(self):
        for kind, payload in [
            ("project", {"title": "Проект", "status": "done"}),
            ("certificate", {"title": "Курс", "issuer": "ШЦТ"}),
        ]:
            path = self.view("entry_new", kind)
            submission = self.client.get(path).context["form"]["submission"].value()
            for _ in range(2):
                self.assertRedirects(
                    self.client.post(path, {**payload, "submission": str(submission), "file": make_pdf()}),
                    self.view("profile"),
                    fetch_redirect_response=False,
                )
            entry = self.person.entries.get(kind=kind)
            self.assertTrue(entry.file.storage.exists(entry.file.name))
        _, stored_files = entry.file.storage.listdir("portfolio")
        self.assertEqual(len(stored_files), 2)
