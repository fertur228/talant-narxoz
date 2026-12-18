from __future__ import annotations

from uuid import uuid4

from django.contrib.auth import get_user_model
from django.test import Client, TestCase
from django.urls import reverse

from skills.models import Skill, SkillAlias

from .models import Course, Faculty, PortfolioEntry, StudentProfile


class ResumeImportTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        create = get_user_model().objects.create_user
        cls.owner = create("owner@narxoz.kz", role="student")
        cls.other = create("other@narxoz.kz", role="student")
        cls.company = create("hr@example.org", role="company")
        cls.profile = StudentProfile.objects.create(
            user=cls.owner,
            full_name="Айдана",
            course=Course.objects.first(),
            faculty=Faculty.objects.first(),
            github="https://github.com/original",
        )
        cls.url = reverse("students:resume_import")
        cls.dictionary_url = reverse("students:resume_dictionary")
        cls.localized = Skill.objects.create(name="analyse data", localized_name="Анализ данных")
        SkillAlias.objects.create(skill=cls.localized, name="аналитика данных")

    def setUp(self):
        self.client.force_login(self.owner)

    def post(self, payload):
        return self.client.post(self.url, payload, content_type="application/json")

    def test_open_profile_form_cannot_revert_new_resume_data(self):
        url = reverse("students:edit")
        old_revision = self.client.get(url).context["form"]["profile_revision"].value()
        self.post({"skills": ["Rust"], "contacts": {"phone": "+7 701 123 45 67"}})
        payload = {
            "profile_revision": old_revision,
            "full_name": self.profile.full_name,
            "faculty": self.profile.faculty_id,
            "course": self.profile.course_id,
            "github": self.profile.github,
            "bio": "Новое описание",
            "phone": "",
        }
        stale = self.client.post(url, payload)
        self.assertFormError(
            stale.context["form"],
            None,
            "Профиль изменился в другой вкладке. Откройте форму заново, чтобы увидеть сохранённые изменения.",
        )
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.bio, "")
        self.assertEqual(self.profile.phone, "+7 701 123 45 67")
        rust = self.profile.skills.get(name="Rust")
        fresh = self.client.get(url).context["form"]
        saved = self.client.post(
            url,
            dict(
                payload,
                profile_revision=fresh["profile_revision"].value(),
                skills=[rust.pk],
                phone=self.profile.phone,
            ),
        )
        self.assertEqual(saved.status_code, 302)
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.bio, "Новое описание")
        self.assertEqual(self.profile.skills.get().pk, rust.pk)

    def test_dictionary_and_additive_import_across_sources(self):
        self.assertIn(
            ["analyse data", "Анализ данных", "аналитика данных"], self.client.get(self.dictionary_url).json()
        )
        manual = Skill.objects.create(name="SQL")
        from_entry = Skill.objects.create(name="Python")
        self.profile.skills.add(manual)
        entry = PortfolioEntry.objects.create(
            profile=self.profile, title="Сервис", kind="project", status="active"
        )
        entry.skills.add(from_entry)
        self.assertCountEqual(self.client.get(self.url).json()["skills"], ["SQL", "Python"])
        payload = {
            "skills": ["  sql  ", "python", "аналитика данных", "Rust"],
            "contacts": {
                "github": "https://github.com/attempted-replacement",
                "telegram": "https://t.me/aidana",
                "linkedin": "https://www.linkedin.com/in/aidana/",
            },
        }
        result = self.post(payload).json()
        self.assertCountEqual(result["added_skills"], ["Анализ данных", "Rust"])
        self.assertCountEqual(result["skipped_skills"], ["SQL", "Python"])
        self.assertCountEqual(result["added_contacts"], ["telegram", "linkedin"])
        self.assertEqual(result["skipped_contacts"], ["github"])
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.github, "https://github.com/original")
        self.assertEqual(self.profile.telegram, "https://t.me/aidana")
        self.assertFalse(self.profile.skills.filter(pk=from_entry.pk).exists())
        self.assertTrue(entry.skills.filter(pk=from_entry.pk).exists())
        repeated = self.post(payload).json()
        self.assertEqual(repeated["added_skills"], [])
        self.assertEqual(repeated["added_contacts"], [])
        state = self.client.get(self.url)
        self.assertIn("no-store", state.headers["Cache-Control"])
        self.assertCountEqual(
            state.json()["skills"], ["SQL", "Python", "analyse data", "Анализ данных", "Rust"]
        )

    def test_invalid_selections_are_atomic(self):
        for payload in (
            {},
            {"skills": ["Rust"] * 101},
            {"skills": [None]},
            {"skills": ["Rust", " "]},
            {"skills": ["Rust"], "user_id": self.other.pk},
            {"contacts": {"github": None}},
            {"contacts": {"github": "https://github.com.evil.example/in/user"}},
            {"contacts": {"telegram": "https://t.me/foo/bar"}},
            {"contacts": {"email": "private@example.org"}},
            {"skills": ["Rust"], "contacts": {"phone": "+77", "contact_email": "private@example.org"}},
            {"skills": ["Rust"], "contacts": {"phone": "+7 701 123 45 67", "contact_email": "broken@"}},
            {"contacts": {"contact_email": ""}},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(self.post(payload).status_code, 400)
        self.profile.refresh_from_db()
        self.assertEqual((self.profile.phone, self.profile.contact_email), ("", ""))
        self.assertFalse(self.profile.skills.exists())
        self.assertFalse(Skill.objects.filter(name="Rust").exists())
        for i in range(100):
            self.profile.skills.add(Skill.objects.create(name=f"Умение {i}"))
        self.assertEqual(
            self.post({"skills": ["Rust"], "contacts": {"telegram": "https://t.me/aidana"}}).status_code, 400
        )
        self.assertFalse(Skill.objects.filter(name="Rust").exists())
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.telegram, "")
        self.assertEqual(
            self.post({"skills": ["Умение 1"], "contacts": {"telegram": "https://t.me/aidana"}}).status_code,
            200,
        )

    def test_import_contact_choice_and_intervening_profile_edits(self):
        state = self.client.get(self.url).json()["contacts"]
        self.assertEqual((state["phone"], state["contact_email"]), ("", ""))
        phone = "+7 (701) 123-45-67"
        self.assertEqual(self.post({"contacts": {"phone": phone}}).json()["added_contacts"], ["phone"])
        self.profile.refresh_from_db()
        self.assertEqual((self.profile.phone, self.profile.contact_email), (phone, ""))
        self.profile.phone = "+995 555 123456"
        self.profile.save(update_fields=["phone"])
        selection = {"contacts": {"phone": phone, "contact_email": "Job+cv@example.org"}}
        result = self.post(selection).json()
        self.assertEqual(result["skipped_contacts"], ["phone"])
        self.assertEqual(result["added_contacts"], ["contact_email"])
        self.assertEqual(self.post(selection).json()["added_contacts"], [])
        self.profile.refresh_from_db()
        self.assertEqual((self.profile.phone, self.profile.contact_email), ("+995 555 123456", "Job+cv@example.org"))
        self.assertEqual(self.client.get(self.url).json()["contacts"]["contact_email"], self.profile.contact_email)
        self.assertEqual(self.owner.email, "owner@narxoz.kz")

    def test_role_ownership_and_csrf(self):
        csrf_client = Client(enforce_csrf_checks=True)
        csrf_client.force_login(self.owner)
        self.assertEqual(
            csrf_client.post(self.url, {"skills": ["Rust"]}, content_type="application/json").status_code, 403
        )
        self.assertEqual(self.client.post(self.url, {"skills": "Rust"}).status_code, 415)
        self.client.force_login(self.other)
        self.assertEqual(self.post({"skills": ["Rust"]}).status_code, 404)
        self.assertFalse(self.profile.skills.exists())
        self.client.force_login(self.company)
        self.assertEqual(self.post({"skills": ["Rust"]}).status_code, 403)
        self.assertEqual(self.client.get(self.dictionary_url).status_code, 403)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.client.logout()
        self.assertEqual(self.post({"skills": ["Rust"]}).status_code, 302)

    def entry(self, data, key=None, client=None):
        return (client or self.client).post(
            reverse("students:resume_entry"),
            {"entry": data, "request_id": str(key or uuid4())},
            content_type="application/json",
        )

    def test_confirmed_entries_are_separate_editable_records(self):
        key = uuid4()
        project = {
            "kind": "project",
            "title": "Первый проект",
            "description": "Вклад студента",
            "status": "done",
            "started_on": "2025-01",
            "ended_on": "2025-03",
            "skills": ["аналитика данных", "analyse data"],
            "external_url": "https://example.org/project",
        }
        created = self.entry(project, key).json()
        self.assertTrue(created["created"])
        obj = self.profile.entries.get(pk=created["id"])
        self.assertEqual(obj.kind, "project")
        self.assertEqual(obj.description, project["description"])
        self.assertEqual((obj.started_on.isoformat(), obj.ended_on.isoformat()), ("2025-01-01", "2025-03-01"))
        self.assertEqual(obj.external_url, project["external_url"])
        self.assertEqual(list(obj.skills.all()), [self.localized])
        self.assertFalse(self.profile.skills.exists())

        obj.title = "Уже отредактировано в профиле"
        obj.save(update_fields=["title"])
        replay = self.entry(dict(project, title="Опоздавший повтор", skills=["Do not add"]), key).json()
        self.assertEqual(replay, dict(created, created=False))
        obj.refresh_from_db()
        self.assertEqual(obj.title, "Уже отредактировано в профиле")
        self.assertFalse(Skill.objects.filter(name="Do not add").exists())

        cert = {
            "kind": "certificate",
            "title": "Первый проект",
            "issuer": "Университет",
            "issued_on": "2025-11-03",
            "expires_on": "2026-11",
            "skills": ["analyse data"],
        }
        self.assertEqual(self.entry(cert, key).status_code, 400)
        other = self.entry(cert).json()
        self.assertNotEqual(other["id"], created["id"])
        obj2 = self.profile.entries.get(pk=other["id"])
        self.assertEqual((obj2.issuer, obj2.issued_on.isoformat()), ("Университет", "2025-11-03"))
        self.assertEqual(obj2.expires_on.isoformat(), "2026-11-01")
        obj.delete()
        self.assertIn(self.localized, self.profile.all_skills())
        self.assertEqual(self.profile.entries.count(), 1)

    def test_entry_requires_fields_and_permissions(self):
        good = {
            "kind": "certificate",
            "title": "Моделирование",
            "issuer": "Организация",
            "skills": ["Rollback Name"],
        }
        errors = [
            ({"title": ""}, "title"),
            ({"issuer": ""}, "issuer"),
            ({"title": "a" * 201}, "title"),
            ({"issued_on": "2025-02-31"}, "issued_on"),
            ({"issued_on": "2025-02", "expires_on": "2025-01"}, "expires_on"),
            ({"kind": "project", "status": "done", "started_on": "2025-08", "ended_on": "2025-07"}, "ended_on"),
            ({"external_url": "javascript:alert(1)"}, "external_url"),
            ({"external_url": "https://other@site.example"}, "external_url"),
            ({"skills": [""]}, "skills"),
            ({"skills": [None]}, "skills"),
            ({"kind": "project", "status": "invalid"}, "status"),
            ({"kind": "project", "status": "done", "description": "x" * 3001}, "description"),
        ]
        for extra, field in errors:
            with self.subTest(field=field):
                response = self.entry(dict(good, **extra))
                self.assertEqual(response.status_code, 400)
                self.assertIn(field, response.json()["errors"])
        for extra in ({"profile": 1}, {"file_id": "foreign"}, {"id": 1}, {"sourceText": "private"}):
            self.assertEqual(self.entry(dict(good, **extra)).status_code, 400)
        self.assertEqual(self.entry(good, "invalid").status_code, 400)
        self.assertFalse(PortfolioEntry.objects.exists())
        self.assertFalse(Skill.objects.filter(name="Rollback Name").exists())
        strict_client = Client(enforce_csrf_checks=True)
        strict_client.force_login(self.owner)
        self.assertEqual(self.entry(good, client=strict_client).status_code, 403)
        key = uuid4()
        mine = self.entry(good, key).json()
        self.client.force_login(self.other)
        self.assertEqual(self.entry(good, key).status_code, 404)
        other_profile = StudentProfile.objects.create(
            user=self.other,
            full_name="Другой студент",
            course=Course.objects.first(),
            faculty=Faculty.objects.first(),
        )
        theirs = self.entry(good, key).json()
        self.assertNotEqual(mine["id"], theirs["id"])
        self.assertTrue(other_profile.entries.filter(pk=theirs["id"]).exists())
        self.client.force_login(self.company)
        self.assertEqual(self.entry(good).status_code, 403)
        self.client.logout()
        self.assertEqual(self.entry(good).status_code, 302)

    def test_bio_confirmation_protects_intervening_changes(self):
        url = reverse("students:resume_about")

        def submit(value, expected):
            return self.client.post(
                url, {"bio": value, "expected": expected}, content_type="application/json"
            )

        self.assertEqual(self.client.get(self.url).json()["bio"], "")
        original = "Исходная биография"
        self.profile.bio = original
        self.profile.save(update_fields=["bio"])
        conflict = submit("Новый текст", "")
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["current"], original)
        self.assertEqual(self.client.get(self.url).json()["bio"], original)
        for invalid in (" ", "ё" * 301, None, {}):
            self.assertEqual(submit(invalid, original).status_code, 400)
        result = submit(" Новый текст ", original)
        self.assertEqual(result.json(), {"kind": "about", "bio": "Новый текст"})
        self.assertEqual(submit("Новый текст", original).json(), result.json())
        self.assertEqual(self.client.get(self.url).json()["bio"], "Новый текст")
        self.client.force_login(self.other)
        self.assertEqual(submit("Новый текст", original).status_code, 404)
        self.client.force_login(self.company)
        self.assertEqual(submit("Новый текст", original).status_code, 403)
        self.client.logout()
        self.assertEqual(submit("Новый текст", original).status_code, 302)
