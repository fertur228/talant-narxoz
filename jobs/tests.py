from datetime import timedelta
from io import BytesIO
from tempfile import TemporaryDirectory

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from PIL import Image

from skills.models import Skill

from .models import Employer, Vacancy, default_deadline


class JobWorkflowTests(TestCase):
    @classmethod
    def setUpTestData(cls) -> None:
        users = get_user_model().objects
        cls.company = users.create_user("one@example.com", role="company")
        cls.second = users.create_user("two@example.com", role="company")
        cls.staff = users.create_user("staff@narxoz.kz", role="university")
        cls.other_staff = users.create_user("otherstaff@narxoz.kz", role="university")
        cls.student = users.create_user("one@narxoz.kz", role="student")
        cls.skill = Skill.objects.create(name="SQL")
        cls.employer = Employer.objects.create(
            name="Компания", representative=cls.company, contact="email", description="Описание"
        )
        cls.other = Employer.objects.create(name="Другая компания", representative=cls.second)

    def form_data(self, **overrides) -> dict:
        data = dict(
            title="Стажёр аналитики",
            tasks="Собирать данные",
            requirements="Опыт SQL",
            skills=[self.skill.pk],
            kind="internship",
            work_format="office",
            employment="part",
            city="Алматы",
            channel="email",
            destination="apply@example.org",
            deadline=str(default_deadline()),
        )
        return {**data, **overrides}

    def create(self) -> Vacancy:
        self.client.force_login(self.company)
        response = self.client.post(
            reverse("jobs:create"), self.form_data(employer=self.other.pk, state="published", hidden=False)
        )
        self.assertRedirects(response, reverse("jobs:manage"), fetch_redirect_response=False)
        job = Vacancy.objects.get()
        self.assertEqual(job.employer, self.employer)
        self.assertEqual(job.state, "draft")
        self.assertEqual(list(job.skills.all()), [self.skill])
        return job

    def action(self, job: Vacancy, action: str):
        return self.client.post(reverse("jobs:action", args=(job.pk, action)))

    def approve(self) -> None:
        self.client.force_login(self.staff)
        response = self.client.post(reverse("jobs:review", args=(self.employer.pk, "approved")))
        self.assertEqual(response.status_code, 302)
        self.client.force_login(self.company)

    def test_lifecycle_search_and_external_channels(self) -> None:
        job = self.create()
        self.assertEqual(self.action(job, "publish").status_code, 403)
        self.approve()
        self.assertEqual(self.action(job, "publish").status_code, 302)
        self.client.force_login(self.student)
        board = reverse("jobs:board")
        self.assertContains(
            self.client.get(
                board,
                {
                    "q": "СТАЖЁР",
                    "skill": "sQl",
                    "work_format": "office",
                    "employment": "part",
                    "kind": "internship",
                },
            ),
            job.title,
        )
        self.assertNotContains(self.client.get(board, {"kind": "job"}), job.title)
        self.assertNotContains(self.client.get(board, {"skill": "Python"}), job.title)
        detail = reverse("jobs:detail", args=(job.pk,))
        self.assertContains(self.client.get(detail), 'href="mailto:apply@example.org"')
        self.client.force_login(self.company)
        for channel, dest, target in [
            ("telegram", "@narxoz_jobs", "https://t.me/narxoz_jobs"),
            ("form", "https://example.com/careers", "https://example.com/careers"),
        ]:
            self.client.post(
                reverse("jobs:edit", args=(job.pk,)), self.form_data(channel=channel, destination=dest)
            )
            self.assertContains(self.client.get(detail), f'href="{target}"')
        self.action(job, "close")
        job.refresh_from_db()
        self.assertEqual(job.status_label, "Закрыта")
        self.assertFalse(Vacancy.objects.live().exists())
        self.action(job, "publish")
        Vacancy.objects.update(deadline=timezone.localdate() - timedelta(days=1))
        job.refresh_from_db()
        self.assertEqual(job.status_label, "Срок истёк")
        self.client.logout()
        self.assertEqual(self.client.get(detail).status_code, 404)
        self.client.force_login(self.company)
        self.client.post(reverse("jobs:extend", args=(job.pk,)), {"deadline": str(default_deadline())})
        self.assertTrue(Vacancy.objects.live().exists())

    def test_partner_brief_roundtrip_and_legacy_edits(self) -> None:
        self.client.force_login(self.staff)
        create = reverse("jobs:create")
        self.assertContains(self.client.get(create), "data-vacancy-paste")
        sections = {
            "intro": "Развивать сеть авторов.",
            "company_about": "Языковое приложение.",
            "conditions": "Бонусы и опционы.",
            "application_notes": "На английском, около десяти минут.",
        }
        data = self.form_data(employer=self.employer.pk)
        self.assertRedirects(self.client.post(create, {**data, **sections}), reverse("jobs:manage"))
        job = Vacancy.objects.get()
        detail = reverse("jobs:detail", args=(job.pk,))
        edit = reverse("jobs:edit", args=(job.pk,))
        draft = self.client.get(detail)
        for text in sections.values():
            self.assertContains(draft, text)
        self.assertNotContains(draft, self.employer.description)
        self.assertNotContains(draft, 'href="mailto:')
        self.assertRedirects(self.client.post(edit, data), reverse("jobs:manage"))
        job.refresh_from_db()
        for field, value in sections.items():
            self.assertEqual(getattr(job, field), value)
        # An explicit empty value clears the override and restores the company profile text.
        self.client.post(edit, {**data, "company_about": "", "conditions": ""})
        self.action(job, "publish")
        self.client.force_login(self.student)
        public = self.client.get(detail)
        self.assertContains(public, self.employer.description)
        self.assertContains(public, 'href="mailto:apply@example.org"', count=1)
        self.assertNotContains(public, sections["company_about"])
        self.assertNotContains(public, "<h2>Условия</h2>", html=True)
        self.assertNotContains(public, reverse("jobs:edit", args=(job.pk,)))

    def test_stale_vacancy_form_retains_input_and_concurrent_changes(self) -> None:
        job = self.create()
        url = reverse("jobs:edit", args=[job.pk])
        original = self.client.get(url).context["form"]["revision"].value()
        Vacancy.objects.filter(pk=job.pk).update(conditions="Новый график коллеги")
        stale = self.client.post(url, self.form_data(revision=original, title="Мои правки"))
        self.assertContains(stale, "Вакансия изменилась после открытия")
        self.assertContains(stale, "Открыть актуальную версию")
        self.assertEqual(stale.context["form"]["title"].value(), "Мои правки")
        job.refresh_from_db()
        self.assertEqual(job.conditions, "Новый график коллеги")
        self.assertNotEqual(job.title, "Мои правки")
        fresh = self.client.get(url).context["form"]["revision"].value()
        self.assertRedirects(
            self.client.post(url, self.form_data(revision=fresh, title="Мои правки")), reverse("jobs:manage")
        )

    def test_optional_section_validation_and_paste_access(self) -> None:
        self.client.force_login(self.company)
        url = reverse("jobs:create")
        self.assertNotContains(self.client.get(url), "data-vacancy-paste")
        sections = {
            "intro": "x" * 1201,
            "company_about": "x" * 2001,
            "conditions": "x" * 4001,
            "application_notes": "x" * 2001,
        }
        form = self.client.post(url, self.form_data(**sections)).context["form"]
        self.assertEqual(set(form.errors), set(sections))
        self.assertFalse(Vacancy.objects.exists())

    def test_detail_formats_pasted_lists_as_text(self) -> None:
        job = self.create()
        job.tasks = "План\nна неделю\n\n - Первая цель\n• <strong>Вторая</strong>\nУточнение"
        job.save(update_fields=["tasks"])
        page = self.client.get(reverse("jobs:detail", args=(job.pk,)))
        self.assertContains(page, "<p>План<br>на неделю</p>", html=True)
        self.assertContains(
            page, "<ul><li>Первая цель</li><li>&lt;strong&gt;Вторая&lt;/strong&gt;</li></ul>", html=True
        )
        self.assertContains(page, "<p>Уточнение</p>", html=True)

    def test_hidden_is_moderator_only(self) -> None:
        job = self.create()
        self.approve()
        self.action(job, "publish")
        self.client.force_login(self.staff)
        self.action(job, "hide")
        self.client.force_login(self.company)
        self.assertEqual(self.action(job, "publish").status_code, 403)
        self.assertEqual(self.action(job, "restore").status_code, 403)
        self.client.post(
            reverse("jobs:edit", args=(job.pk,)), self.form_data(hidden=False, state="published")
        )
        self.client.post(
            reverse("jobs:extend", args=(job.pk,)), {"deadline": str(default_deadline() + timedelta(days=12))}
        )
        self.action(job, "close")
        self.assertEqual(self.action(job, "publish").status_code, 403)
        job.refresh_from_db()
        self.assertTrue(job.hidden)
        self.assertFalse(Vacancy.objects.live().exists())
        self.client.force_login(self.staff)
        self.action(job, "restore")
        job.refresh_from_db()
        self.assertFalse(job.hidden)
        self.assertEqual(job.status_label, "Закрыта")

    def test_access_control_and_nonpublic_drafts(self) -> None:
        job = self.create()
        edit = reverse("jobs:edit", args=(job.pk,))
        for user in [self.second, self.staff, self.other_staff, self.student]:
            self.client.force_login(user)
            self.assertEqual(self.client.post(edit, self.form_data(title="Замена")).status_code, 403)
            self.assertEqual(self.action(job, "close").status_code, 403)
            self.assertEqual(
                self.client.post(
                    reverse("jobs:extend", args=(job.pk,)), {"deadline": str(default_deadline())}
                ).status_code,
                403,
            )
        for user in [self.second, self.student]:
            self.client.force_login(user)
            self.assertEqual(self.client.get(reverse("jobs:companies")).status_code, 403)
            self.assertEqual(
                self.client.post(reverse("jobs:review", args=(self.employer.pk, "approved"))).status_code, 403
            )
            self.assertEqual(self.client.get(reverse("jobs:detail", args=(job.pk,))).status_code, 404)
        self.client.logout()
        self.assertEqual(self.client.get(reverse("jobs:detail", args=(job.pk,))).status_code, 404)
        job.refresh_from_db()
        self.assertEqual(job.title, "Стажёр аналитики")

    def test_directory_combines_normalized_name_and_status_across_moderation(self) -> None:
        self.client.force_login(self.staff)
        directory = reverse("jobs:companies")
        Employer.objects.create(name="Другая компания-партнёр", partner_created_by=self.staff)
        query = "ДРУГАЯ"
        results = self.client.get(directory, {"q": query, "status": "pending"})
        self.assertEqual(list(results.context["employers"]), [self.other])
        review = self.client.post(
            reverse("jobs:review", args=(self.other.pk, "approved")),
            {"q": query, "list_status": "pending"},
            follow=True,
        )
        self.assertRedirects(review, reverse("jobs:companies", query={"q": query, "status": "pending"}))
        self.assertEqual(list(review.context["employers"]), [])
        approved = self.client.get(directory, {"q": query, "status": "approved"})
        self.assertEqual(list(approved.context["employers"]), [self.other])

    def test_university_partner_offer(self) -> None:
        self.client.force_login(self.staff)
        response = self.client.post(reverse("jobs:create"), self.form_data(new_employer="Новый партнёр"))
        self.assertEqual(response.status_code, 302)
        job = Vacancy.objects.get()
        self.assertIsNone(job.employer.representative_id)
        self.assertEqual(job.author, self.staff)
        self.action(job, "publish")
        self.assertTrue(Vacancy.objects.live().exists())
        self.client.force_login(self.other_staff)
        self.assertEqual(self.client.get(reverse("jobs:edit", args=(job.pk,))).status_code, 403)
        self.assertEqual(self.action(job, "hide").status_code, 302)
        self.assertFalse(Vacancy.objects.live().exists())

    def test_staff_partner_form_retries_without_duplicate_logo_or_account(self) -> None:
        add = reverse("jobs:partner_create")
        self.assertEqual(self.client.get(add).status_code, 302)
        for viewer in (self.student, self.company):
            self.client.force_login(viewer)
            self.assertEqual(self.client.get(add).status_code, 403)
            self.assertEqual(self.client.post(add, {"name": "Партнёр"}).status_code, 403)
        self.client.force_login(self.staff)
        self.assertContains(self.client.get(reverse("jobs:companies")), add)
        key = str(self.client.get(add).context["form"]["request_key"].value())
        data = {
            "request_key": key,
            "name": "Лаборатория проектов",
            "description": "Исследования городской среды",
            "contact": "Координатор, lab@example.org",
            "website": "https://example.org/",
            "representative": self.second.pk,
            "approval": "rejected",
        }
        invalid = self.client.post(add, {**data, "contact": "", "website": "ftp://example.org/"})
        self.assertEqual(set(invalid.context["form"].errors), {"contact", "website"})
        user_count = get_user_model().objects.count()
        image = BytesIO()
        Image.new("RGB", (8, 8), "red").save(image, "PNG")
        with TemporaryDirectory() as media, override_settings(MEDIA_ROOT=media):
            for _ in range(2):
                logo = SimpleUploadedFile("brand.png", image.getvalue(), content_type="image/png")
                response = self.client.post(add, {**data, "logo": logo})
                partner = Employer.objects.get(name=data["name"])
                self.assertRedirects(
                    response,
                    reverse("jobs:companies", query={"status": "partner"}, fragment=f"employer-{partner.pk}"),
                )
            self.assertEqual(len(partner.logo.storage.listdir("employers")[1]), 1)
            logo_response = self.client.get(reverse("jobs:logo", args=[partner.pk]))
            self.assertEqual(logo_response.status_code, 200)
            self.assertTrue(b"".join(logo_response))
        self.assertEqual(partner.partner_created_by, self.staff)
        self.assertIsNone(partner.representative)
        self.assertEqual(partner.approval, Employer.Approval.APPROVED)
        self.assertEqual(
            (partner.contact, partner.website, partner.description),
            (data["contact"], data["website"], data["description"]),
        )
        self.assertEqual(get_user_model().objects.count(), user_count)
        self.assertEqual(
            self.client.post(reverse("jobs:review", args=[partner.pk, "rejected"])).status_code, 404
        )
        lookup = self.client.get(reverse("jobs:employer_search"), {"q": data["name"]}).json()
        self.assertEqual([row["id"] for row in lookup["rows"]], [partner.pk])
        self.assertRedirects(
            self.client.post(reverse("jobs:create"), self.form_data(employer=partner.pk)),
            reverse("jobs:manage"),
        )
        self.assertEqual(Vacancy.objects.get().employer, partner)

    def test_inline_company_name_reuse_and_plain_form(self) -> None:
        self.client.force_login(self.staff)
        create = reverse("jobs:create")
        users = get_user_model().objects.count()
        for value in ("  Qaz   Студия ", "QAZ\u00a0студия"):
            self.assertRedirects(
                self.client.post(create, self.form_data(new_employer=value)), reverse("jobs:manage")
            )
        partner = Employer.objects.get(name_key="qaz студия")
        self.assertEqual(partner.name, "Qaz Студия")
        self.assertEqual(partner.partner_created_by, self.staff)
        self.assertIsNone(partner.representative_id)
        self.assertEqual(partner.vacancies.count(), 2)
        self.assertEqual(get_user_model().objects.count(), users)
        job = partner.vacancies.first()
        edit = reverse("jobs:edit", args=[job.pk])
        # A plain HTML form keeps the old hidden ID when the user types a different name.
        self.assertRedirects(
            self.client.post(edit, self.form_data(employer=partner.pk, new_employer="кОМпания")),
            reverse("jobs:manage"),
        )
        job.refresh_from_db()
        self.assertEqual(job.employer, self.employer)
        self.assertEqual(self.employer.representative_id, self.company.pk)

    def test_homonyms_require_choice_even_without_javascript(self) -> None:
        self.client.force_login(self.staff)
        duplicate = Employer.objects.create(name="КОМПАНИЯ", contact="second@example.test")
        create = reverse("jobs:create")
        data = self.form_data(new_employer="компания")
        response = self.client.post(create, data)
        self.assertContains(response, "У нескольких компаний такое название.")
        self.assertContains(response, "second@example.test")
        self.assertFalse(Vacancy.objects.exists())
        self.client.post(create, {**data, "employer_choice": self.other.pk})
        self.assertFalse(Vacancy.objects.exists())
        self.assertRedirects(
            self.client.post(create, {**data, "employer_choice": duplicate.pk}), reverse("jobs:manage")
        )
        self.assertEqual(Vacancy.objects.get().employer, duplicate)
        self.assertEqual(Employer.objects.filter(name_key="компания").count(), 2)

    def test_employer_lookup_permissions_and_complete_results(self) -> None:
        endpoint = reverse("jobs:employer_search")
        for user in (self.student, self.company):
            self.client.force_login(user)
            self.assertEqual(self.client.get(endpoint, {"q": "компания"}).status_code, 403)
        self.client.force_login(self.staff)
        for i in range(21):
            Employer.objects.create(name=f"Школа ИТ {i}")
        self.assertFalse(self.client.get(endpoint, {"q": "шКола   ИТ"}).json()["complete"])
        result = self.client.get(endpoint, {"q": "школа ИТ 20"})
        self.assertEqual(result["Cache-Control"], "private, no-store")
        self.assertTrue(result.json()["complete"])
        self.assertEqual(result.json()["rows"][0]["name"], "Школа ИТ 20")
        for i in range(23):
            Employer.objects.create(name="Школа ИТ", contact=f"Контакт {i}")
        homonyms = self.client.get(endpoint, {"q": "школа  ит"}).json()
        self.assertEqual(homonyms["exact_count"], 23)
        self.assertEqual(len(homonyms["rows"]), 23)
        self.assertFalse(homonyms["complete"])
        self.assertTrue(all(row["exact"] for row in homonyms["rows"]))

    def test_invalid_destination(self) -> None:
        self.client.force_login(self.company)
        for channel, destination in [
            ("telegram", "https://example.com/channel"),
            ("form", "file:///etc/example"),
            ("email", "not-an-email"),
        ]:
            response = self.client.post(
                reverse("jobs:create"), self.form_data(channel=channel, destination=destination)
            )
            self.assertIn("destination", response.context["form"].errors)
        self.assertFalse(Vacancy.objects.exists())

    def test_review_status_read_only_to_company(self) -> None:
        self.client.force_login(self.second)
        profile = reverse("jobs:company_profile")
        self.client.post(
            profile,
            {
                "name": "Новая",
                "description": "Описание",
                "contact": "Контакт",
                "pk": self.employer.pk,
                "approval": "approved",
                "representative": self.company.pk,
            },
        )
        self.other.refresh_from_db()
        self.employer.refresh_from_db()
        self.assertEqual(self.other.name, "Новая")
        self.assertEqual(self.other.approval, "pending")
        self.assertEqual(self.employer.name, "Компания")
        self.client.force_login(self.staff)
        self.client.post(reverse("jobs:review", args=(self.other.pk, "rejected")))
        self.client.force_login(self.second)
        self.assertContains(self.client.get(profile), "Отклонено")
        self.client.post(profile, {"name": "Новая", "description": "Исправлено", "contact": "Представитель"})
        self.other.refresh_from_db()
        self.assertEqual(self.other.approval, "pending")

    def test_company_logo(self) -> None:
        with TemporaryDirectory() as media_dir, override_settings(MEDIA_ROOT=media_dir):
            self.client.force_login(self.company)
            profile = reverse("jobs:company_profile")
            data = {"name": self.employer.name, "description": "Описание", "contact": "Контакт"}
            invalid = SimpleUploadedFile("bad.png", b"broken", content_type="image/png")
            self.assertIn("logo", self.client.post(profile, {**data, "logo": invalid}).context["form"].errors)
            image = BytesIO()
            Image.new("RGB", (25, 25)).save(image, "PNG")
            valid = SimpleUploadedFile("logo.png", image.getvalue(), content_type="image/png")
            self.assertEqual(self.client.post(profile, {**data, "logo": valid}).status_code, 302)
            logo = reverse("jobs:logo", args=(self.employer.pk,))
            self.assertEqual(self.client.get(logo).headers["Content-Type"], "image/png")
            self.client.logout()
            self.assertEqual(self.client.get(logo).status_code, 404)

    def test_return_to_filtered_board(self) -> None:
        job = self.create()
        self.approve()
        self.action(job, "publish")
        self.client.logout()
        query = {"q": "Стажёр", "kind": "internship", "employment": "part", "sort": "old"}
        listing = self.client.get(reverse("jobs:board"), query)
        self.assertContains(listing, f'id="vacancy-{job.pk}"')
        response = self.client.get(
            reverse("jobs:detail", args=[job.pk]),
            {"source": "board", "unrelated": "ignore", **query},
        )
        self.assertEqual(
            response.context["back_url"],
            reverse("jobs:board", query=query, fragment=f"vacancy-{job.pk}"),
        )

    def test_retry_create_after_lost_response(self) -> None:
        self.client.force_login(self.staff)
        endpoint = reverse("jobs:create")
        key = self.client.get(endpoint).context["form"]["request_key"].value()
        submission = self.form_data(new_employer="Партнёр для практики", request_key=key)
        for _ in range(2):
            self.assertRedirects(
                self.client.post(endpoint, submission), reverse("jobs:manage"), fetch_redirect_response=False
            )
        self.assertEqual(Employer.objects.filter(name=submission["new_employer"]).count(), 1)
        self.assertEqual(Vacancy.objects.filter(creation_key=key).count(), 1)

    def test_remove_one_active_board_filter(self) -> None:
        result = self.client.get(reverse("jobs:board"), {"q": "SQL", "employment": "part", "sort": "old"})
        conditions = dict(result.context["active_filters"])
        self.assertEqual(conditions["Поиск · SQL"], "employment=part&sort=old")
        self.assertEqual(conditions["Занятость · Частичная"], "q=SQL&sort=old")
        self.assertContains(result, 'aria-label="Снять условие «Поиск · SQL»"')

    def test_retry_extension_does_not_extend_twice(self) -> None:
        job = self.create()
        endpoint = reverse("jobs:extend", args=[job.pk])
        requested = job.deadline + timedelta(days=12)
        data = {"deadline": str(requested), "original_deadline": str(job.deadline)}
        for _ in range(2):
            self.assertEqual(self.client.post(endpoint, data).status_code, 302)
        job.refresh_from_db()
        self.assertEqual(job.deadline, requested)
        same_day = {"deadline": str(requested), "original_deadline": str(requested)}
        self.assertIn("deadline", self.client.post(endpoint, same_day).context["form"].errors)
