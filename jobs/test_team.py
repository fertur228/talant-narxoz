from io import BytesIO
from tempfile import TemporaryDirectory

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse
from PIL import Image

from .models import Employer, EmployerInvitation, EmployerMembership, Vacancy, default_deadline


class CompanyTeamTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        user = get_user_model().objects.create_user
        cls.staff = user("staff@narxoz.kz", role="university")
        cls.owner = user("owner@example.org", role="company")
        cls.member = user("rep@example.org", role="company")
        cls.outsider = user("other@example.org", role="company")
        cls.student = user("student@narxoz.kz", role="student")
        cls.company = Employer.objects.create(name="Студия", representative=cls.owner)
        cls.partner = Employer.objects.create(
            name="Oki", created_from_vacancy=True, partner_created_by=cls.staff, approval="approved"
        )

    def invite(self, company, email):
        self.client.force_login(self.staff)
        response = self.client.post(reverse("jobs:representatives", args=[company.pk]), {"email": email})
        self.assertEqual(response.status_code, 302)
        return EmployerInvitation.objects.get(employer=company, email=email.lower(), status="pending")

    def accept(self, invite, user):
        self.client.force_login(user)
        return self.client.post(reverse("jobs:accept_invitation", args=[invite.pk]))

    def vacancy(self, company, author, title="Дизайнер"):
        return Vacancy.objects.create(
            employer=company,
            author=author,
            title=title,
            tasks="Работа в команде",
            requirements="Дизайн",
            kind="job",
            employment="full",
            work_format="remote",
            channel="email",
            destination="jobs@example.org",
        )

    def payload(self, **kwargs):
        return {
            "title": "Редактор",
            "tasks": "Редактировать",
            "requirements": "Языки",
            "kind": "job",
            "employment": "full",
            "work_format": "remote",
            "channel": "email",
            "destination": "jobs@example.org",
            "deadline": str(default_deadline()),
            **kwargs,
        }

    def test_invite_before_registration_exact_owner_and_no_role_escalation(self):
        count = get_user_model().objects.count()
        invite = self.invite(self.partner, "Future@Example.org")
        self.assertEqual(get_user_model().objects.count(), count)
        self.assertEqual(self.accept(invite, self.outsider).status_code, 404)
        self.assertEqual(self.accept(invite, self.student).status_code, 403)
        future = get_user_model().objects.create_user("future@example.org", role="company", is_active=False)
        self.assertEqual(self.accept(invite, future).status_code, 302)
        self.assertFalse(EmployerMembership.objects.filter(user=future).exists())
        future.is_active = True
        future.save(update_fields=["is_active"])
        # Registering and signing in alone do not grant team membership.
        self.client.force_login(future)
        self.assertContains(self.client.get(reverse("jobs:company_profile")), "Принять приглашение")
        self.assertFalse(EmployerMembership.objects.filter(user=future).exists())
        self.assertEqual(self.accept(invite, future).status_code, 302)
        self.assertEqual(self.accept(invite, future).status_code, 302)
        self.assertEqual(EmployerMembership.objects.filter(user=future, removed_at=None).count(), 1)
        self.partner.refresh_from_db()
        self.assertEqual(self.partner.approval, "approved")
        self.assertIsNone(self.partner.representative_id)

    def test_company_team_permission_lifecycle(self):
        own = self.vacancy(self.company, self.owner)
        by_staff = self.vacancy(self.company, self.staff, "Публикация университета")
        unrelated = self.vacancy(self.partner, self.staff)
        invite = self.invite(self.company, self.member.email)
        self.accept(invite, self.member)
        self.assertEqual(self.client.get(reverse("jobs:detail", args=[by_staff.pk])).status_code, 200)
        for job in [by_staff, unrelated]:
            self.assertEqual(
                self.client.post(reverse("jobs:edit", args=[job.pk]), self.payload()).status_code, 403
            )
            self.assertEqual(
                self.client.post(reverse("jobs:action", args=[job.pk, "publish"])).status_code, 403
            )
        self.assertEqual(self.client.get(reverse("jobs:detail", args=[unrelated.pk])).status_code, 404)
        edit = reverse("jobs:edit", args=[own.pk])
        self.assertRedirects(self.client.post(edit, self.payload()), reverse("jobs:manage"))
        own.refresh_from_db()
        self.assertEqual(own.author, self.owner)
        publishing = reverse("jobs:action", args=[own.pk, "publish"])
        self.assertEqual(self.client.post(publishing).status_code, 403)
        self.client.force_login(self.staff)
        self.client.post(reverse("jobs:review", args=[self.company.pk, "approved"]))
        self.client.force_login(self.member)
        self.assertEqual(self.client.post(publishing).status_code, 302)
        self.client.force_login(self.staff)
        self.client.post(reverse("jobs:action", args=[own.pk, "hide"]))
        m = EmployerMembership.objects.get(user=self.member, removed_at=None)
        rm = reverse("jobs:remove_member", args=[self.company.pk, m.pk])
        self.client.force_login(self.member)
        self.assertEqual(self.client.post(rm).status_code, 403)
        self.assertEqual(self.client.post(publishing).status_code, 403)
        self.client.force_login(self.staff)
        self.assertEqual(self.client.post(rm).status_code, 302)
        self.client.force_login(self.member)
        self.assertEqual(self.client.get(reverse("jobs:detail", args=[own.pk])).status_code, 404)
        self.assertEqual(self.client.post(edit, self.payload()).status_code, 403)
        self.assertEqual(
            self.client.post(
                reverse("jobs:create"), self.payload(expected_employer=self.company.pk)
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.post(
                reverse("jobs:company_profile"),
                {"expected_employer": self.company.pk, "name": "Опоздавшая правка"},
            ).status_code,
            409,
        )
        self.assertFalse(Employer.objects.filter(name="Опоздавшая правка").exists())
        m.refresh_from_db()
        self.assertIsNotNone(m.removed_at)
        self.accept(invite, self.member)
        self.assertFalse(EmployerMembership.objects.filter(user=self.member, removed_at=None).exists())
        own.refresh_from_db()
        self.assertTrue(own.hidden)
        self.assertEqual(own.author, self.owner)

    def test_pending_invites_revocation_and_one_company(self):
        invite1 = self.invite(self.partner, self.member.email)
        invite2 = self.invite(self.company, self.member.email)
        self.accept(invite1, self.member)
        self.accept(invite2, self.member)
        self.assertEqual(
            EmployerMembership.objects.get(user=self.member, removed_at=None).employer, self.partner
        )
        invite2.refresh_from_db()
        self.assertEqual(invite2.status, "pending")
        self.client.force_login(self.staff)
        self.client.post(reverse("jobs:revoke_invitation", args=[self.company.pk, invite2.pk]))
        self.accept(invite2, self.member)
        invite2.refresh_from_db()
        self.assertEqual(invite2.status, "revoked")
        self.assertEqual(EmployerMembership.objects.filter(user=self.member).count(), 1)
        self.assertEqual(
            self.client.get(reverse("jobs:representatives", args=[self.partner.pk])).status_code, 403
        )

    def test_staff_maintains_sparse_cards_and_live_company_description(self):
        edit = reverse("jobs:employer_edit", args=[self.partner.pk])
        self.client.force_login(self.owner)
        self.assertEqual(self.client.post(edit, {"name": "Другая компания"}).status_code, 403)
        self.client.force_login(self.staff)
        job = self.vacancy(self.partner, self.staff)
        custom = self.vacancy(self.partner, self.staff, "Явное описание")
        custom.company_about = "Авторский текст"
        custom.save(update_fields=["company_about"])
        with TemporaryDirectory() as root, override_settings(MEDIA_ROOT=root):
            image = BytesIO()
            Image.new("RGB", (40, 40)).save(image, format="PNG")
            upload = SimpleUploadedFile("logo.png", image.getvalue(), content_type="image/png")
            self.assertEqual(self.client.post(edit, {"logo": upload}).status_code, 302)
            self.partner.refresh_from_db()
            self.assertTrue(self.partner.logo)
            self.assertEqual(self.partner.contact, "")
            self.assertEqual(
                self.client.post(
                    edit,
                    {
                        "description": "Описание партнёра",
                        "approval": "rejected",
                        "representative": self.outsider.pk,
                    },
                ).status_code,
                302,
            )
            self.assertEqual(self.client.post(edit, {"name": "Oki Казахстан"}).status_code, 302)
        self.partner.refresh_from_db()
        self.assertEqual(self.partner.name, "Oki Казахстан")
        self.assertEqual(self.partner.description, "Описание партнёра")
        self.assertEqual(self.partner.approval, "approved")
        self.assertIsNone(self.partner.representative_id)
        draft = self.client.get(reverse("jobs:create"), {"employer": self.partner.pk})
        self.assertContains(draft, 'placeholder="Описание партнёра"')
        self.assertContains(self.client.get(reverse("jobs:detail", args=[job.pk])), "Описание партнёра")
        self.assertNotContains(self.client.get(reverse("jobs:detail", args=[custom.pk])), "Описание партнёра")
        self.assertContains(self.client.get(reverse("jobs:detail", args=[custom.pk])), "Авторский текст")
        self.client.post(
            reverse("jobs:employer_edit", args=[self.company.pk]),
            {"description": "Текст университета", "approval": "approved"},
        )
        self.company.refresh_from_db()
        self.assertEqual(self.company.approval, "pending")
        self.client.force_login(self.outsider)
        missing = self.client.post(reverse("jobs:company_profile"), {"name": "Моя компания"})
        self.assertTrue(missing.context["form"].has_error("description"))
        self.assertTrue(missing.context["form"].has_error("contact"))

    def test_company_editor_keeps_concurrent_staff_edits(self):
        url = reverse("jobs:company_profile")
        self.client.force_login(self.owner)
        page = self.client.get(url)
        self.assertContains(page, 'name="initial-description"')
        fields = ("name", "description", "website", "contact")
        original = {key: page.context["form"][key].initial or "" for key in fields}
        Employer.objects.filter(pk=self.company.pk).update(
            description="Описание от университета", website="https://example.org"
        )
        posted = {**original, **{"initial-" + key: value for key, value in original.items()}}
        posted.update(contact="careers@example.org", expected_employer=self.company.pk)
        self.assertRedirects(self.client.post(url, posted), url)
        self.company.refresh_from_db()
        self.assertEqual(self.company.contact, "careers@example.org")
        self.assertEqual(self.company.description, "Описание от университета")
        self.assertEqual(self.company.website, "https://example.org")
