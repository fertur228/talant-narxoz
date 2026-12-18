from datetime import date, timedelta

from django.contrib.auth import get_user_model
from django.test import Client, TestCase
from django.urls import reverse
from django.utils import timezone

from skills.models import Skill
from skills.services import merge_skills

from .models import Course, EntrySkill, Faculty, ProfileSkill, StudentProfile


class CollectionTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        create = get_user_model().objects.create_user
        cls.owner = create("viewer@narxoz.kz", role="student")
        cls.other = create("other-student@narxoz.kz", role="student")
        cls.staff = create("university@narxoz.kz", role="university")
        cls.company = create("hr@example.test", role="company")
        cls.person = StudentProfile.objects.create(
            user=cls.owner,
            full_name="Сауле Алиева",
            faculty=Faculty.objects.get(name="ШЦТ"),
            course=Course.objects.first(),
            share_token="example-grant",
        )

    def test_inline_bio_patch_only_updates_owner_and_selected_fields(self):
        url = reverse("students:inline_section", args=["about"])
        self.client.force_login(self.staff)
        self.assertEqual(self.client.post(url, {"bio": "test"}).status_code, 403)
        self.client.force_login(self.other)
        self.assertEqual(self.client.post(url, {"bio": "test", "pk": self.person.pk}).status_code, 404)
        self.client.force_login(self.owner)
        response = self.client.post(url, {"bio": "Обновлено", "full_name": "Лишнее", "share_token": "x"})
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "Обновлено")
        self.assertEqual(self.client.post(url, {"bio": "я" * 301}).status_code, 422)
        self.person.refresh_from_db()
        self.assertEqual(self.person.bio, "Обновлено")
        self.assertEqual(self.person.full_name, "Сауле Алиева")
        self.assertEqual(self.person.share_token, "example-grant")

    def test_inline_skills_preserves_entry_source(self):
        skill = Skill.objects.create(name="Git")
        record = self.person.entries.create(kind="project", title="Сайт", status="active")
        record.skills.add(skill)
        self.person.skills.add(skill)
        self.client.force_login(self.owner)
        url = reverse("students:inline_section", args=["skills"])
        self.assertEqual(self.client.post(url, {}).status_code, 200)
        self.assertFalse(self.person.skills.exists())
        self.assertEqual(list(self.person.all_skills()), [skill])

    def test_summary_counts_preview_and_certificate_dates(self):
        self.client.force_login(self.owner)
        url = reverse("students:profile")
        self.assertNotContains(self.client.get(url), "Показать все")
        older = self.person.entries.create(kind="project", title="Старый проект", status="done")
        latest = self.person.entries.create(kind="project", title="Новый проект", status="active")
        old_certificate = self.person.entries.create(
            kind="certificate", title="Прошлый сертификат", issuer="Школа", issued_on=date(2000, 1, 1)
        )
        undated = self.person.entries.create(kind="certificate", title="Без даты выдачи", issuer="Школа")
        self.person.entries.create(
            kind="certificate",
            title="Добавлен позже, выдан раньше",
            issuer="Школа",
            issued_on=date(2001, 1, 1),
        )
        response = self.client.get(url)
        self.assertEqual(response.context["projects"]["count"], 2)
        self.assertEqual(response.context["certificates"]["count"], 3)
        self.assertContains(response, latest.title)
        self.assertNotContains(response, older.title)
        self.assertContains(response, undated.title)
        self.assertNotContains(response, old_certificate.title)
        for key in ("projects", "certificates"):
            complete = self.client.get(response.context[key]["url"])
            self.assertEqual(len(complete.context["section"]["items"]), complete.context["section"]["count"])
            self.assertContains(complete, reverse("students:profile") + "#" + key)
            self.assertContains(complete, "?from=" + key)

    def test_skill_attachment_time_is_per_source_and_survives_merge(self):
        common = Skill.objects.create(name="Alpha")
        newer = Skill.objects.create(name="Beta")
        self.person.skills.add(common)
        project = self.person.entries.create(kind="project", title="Первый", status="active")
        cert = self.person.entries.create(kind="certificate", title="Первый", issuer="Школа")
        now = timezone.now()
        project.skills.add(newer)
        project.skills.add(common)
        cert.skills.add(common)
        manual = ProfileSkill.objects.get(studentprofile=self.person, skill=common)
        project_common = EntrySkill.objects.get(portfolioentry=project, skill=common)
        recent = EntrySkill.objects.get(portfolioentry=project, skill=newer)
        self.assertIsNotNone(recent.added_at)
        ProfileSkill.objects.filter(pk=manual.pk).update(added_at=None)
        EntrySkill.objects.filter(pk=project_common.pk).update(added_at=now - timedelta(days=2))
        EntrySkill.objects.filter(pk=recent.pk).update(added_at=now - timedelta(days=1))
        EntrySkill.objects.filter(portfolioentry=cert).update(added_at=now)
        self.assertEqual(list(self.person.all_skills()), [common, newer])
        cert.delete()
        self.assertEqual(list(self.person.all_skills()), [newer, common])
        merge_skills(newer.pk, common.pk)
        project_common.refresh_from_db()
        self.assertEqual(project_common.added_at, now - timedelta(days=1))
        self.assertEqual(list(self.person.all_skills()), [common])
        project.skills.remove(common)
        manual.refresh_from_db()
        self.assertIsNone(manual.added_at)
        self.assertEqual(list(self.person.all_skills()), [common])

    def test_same_grants_headers_and_context_as_portfolio(self):
        project = self.person.entries.create(kind="project", title="Один проект", status="done")
        skill = Skill.objects.create(name="Test skill")
        self.person.skills.add(skill)
        visitor = Client()
        public_pages = []
        for key in ("projects", "certificates", "skills"):
            public = reverse("students:shared_collection", args=[self.person.share_token, key])
            detail = reverse("students:detail_collection", args=[self.person.pk, key])
            public_pages.append(public)
            response = visitor.get(public)
            self.assertEqual(response.status_code, 200)
            self.assertIn("no-store", response.headers["Cache-Control"])
            self.assertIn("noindex", response.headers["X-Robots-Tag"])
            self.assertNotContains(response, self.owner.email)
            self.assertNotContains(
                response, 'href="' + reverse("students:entry_edit", args=["project", project.pk])
            )
            self.assertEqual(visitor.get(detail).status_code, 302)
            self.client.force_login(self.other)
            self.assertEqual(self.client.get(detail).status_code, 403)
            for account in (self.company, self.staff):
                self.client.force_login(account)
                response = self.client.get(detail, {"name": "Алиева", "page": 2, "rogue": "bad"})
                self.assertEqual(response.status_code, 200)
                self.assertIn("page=2", response.context["portfolio_url"])
                self.assertNotIn("rogue", response.context["portfolio_url"])
            if key != "certificates":
                self.assertContains(
                    visitor.get(reverse("students:shared", args=[self.person.share_token])), public
                )
        self.client.force_login(self.owner)
        response = self.client.post(reverse("students:entry_delete", args=[project.pk]) + "?from=projects")
        self.assertRedirects(response, reverse("students:profile_collection", args=["projects"]))
        self.client.post(reverse("students:sharing"), {"enabled": "0"})
        for page in public_pages:
            self.assertEqual(visitor.get(page).status_code, 404)
        self.assertEqual(
            self.client.get(reverse("students:profile_collection", args=["random"])).status_code, 404
        )
