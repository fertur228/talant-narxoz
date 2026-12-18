from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase
from django.urls import reverse

from jobs.models import Employer, Vacancy
from students.models import Course, Faculty, PortfolioEntry, StudentProfile

from .forms import SkillMultipleChoiceField
from .models import EscoConcept, Skill, SkillAlias
from .services import resolve_skill


class SkillTests(TestCase):
    @classmethod
    def setUpTestData(cls) -> None:
        user = get_user_model()
        cls.student = user.objects.create_user("student@narxoz.kz", role="student")
        cls.staff = user.objects.create_user("staff@narxoz.kz", role="university")
        cls.profile = StudentProfile.objects.create(
            user=cls.student,
            full_name="Имя Фамилия",
            course=Course.objects.get_or_create(number=1)[0],
            faculty=Faculty.objects.get_or_create(name="ШЦТ")[0],
        )

    def test_custom_skills_aliases_and_cyrillic(self) -> None:
        create = reverse("skills:create")
        search = reverse("skills:search")
        self.assertEqual(self.client.post(create, {"name": "Проектирование"}).status_code, 403)
        self.client.force_login(self.student)
        value = self.client.post(create, {"name": " Анализ  данных "}).json()
        self.assertEqual(self.client.post(create, {"name": "анализ ДАННЫХ"}).json(), value)
        distinct = self.client.post(create, {"name": "Анализ больших данных"}).json()
        self.assertNotEqual(value["id"], distinct["id"])
        self.assertIn(value, self.client.get(search, {"q": "аНалИЗ дАн"}).json()["results"])
        self.assertEqual(self.client.post(create, {"name": " " * 8}).status_code, 400)
        formfield = SkillMultipleChoiceField(required=False)
        self.profile.skills.set(formfield.clean([value["id"]]))
        self.assertEqual(self.profile.skills.get().pk, value["id"])
        self.assertContainsPickerWithoutCatalog(formfield, value, distinct)
        self.assertEqual(self.client.get(reverse("skills:manage")).status_code, 403)
        self.assertEqual(
            self.client.post(reverse("skills:edit", args=[value["id"]]), {"name": "Новое"}).status_code, 403
        )
        self.client.force_login(self.staff)
        url = reverse("skills:edit", args=[value["id"]])
        response = self.client.post(
            url, {"name": "Data analysis", "localized_name": "Анализ данных", "alias_list": "DA\nДА"}
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn(value, self.client.get(search, {"q": "да"}).json()["results"])
        self.assertEqual(self.client.post(create, {"name": "dA"}).json(), value)
        self.assertEqual(self.client.post(create, {"name": "аНализ  данных"}).json(), value)

    def assertContainsPickerWithoutCatalog(self, field, selected, unselected) -> None:
        widget = field.widget.render("skills", [selected["id"]], attrs={"id": "id_skills"})
        self.assertIn(selected["name"], widget)
        self.assertNotIn(unselected["name"], widget)

    def test_merge_preserves_each_source_and_repeat_import(self) -> None:
        with TemporaryDirectory() as directory:
            file = Path(directory) / "skills.csv"
            file.write_text(
                "conceptUri,preferredLabel\nhttp://data.europa.eu/esco/skill/test,Python language\n"
            )
            call_command("import_skills", file=file, stdout=StringIO())
            source = Skill.objects.get(name="Python language")
            target = resolve_skill("Python")
            SkillAlias.objects.create(name="Пайтон", skill=source)
            self.profile.skills.add(source, target)
            project = PortfolioEntry.objects.create(
                profile=self.profile, title="Личный проект", kind="project", status="active"
            )
            certificate = PortfolioEntry.objects.create(
                profile=self.profile, title="Курс", kind="certificate", issuer="Нархоз"
            )
            project.skills.add(source)
            certificate.skills.add(source, target)
            vacancy = Vacancy.objects.create(
                title="Аналитик",
                employer=Employer.objects.create(name="Компания"),
                author=self.staff,
                tasks="Анализировать данные",
                requirements="Python",
                kind="job",
                employment="full",
                work_format="office",
                channel="email",
                destination="jobs@example.org",
            )
            vacancy.skills.add(source)
            self.client.force_login(self.staff)
            self.assertEqual(
                self.client.post(
                    reverse("skills:edit", args=[source.pk]), {"action": "merge", "target": target.pk}
                ).status_code,
                302,
            )
            for owner in (vacancy, project, certificate, self.profile):
                self.assertEqual(list(owner.skills.all()), [target])
            self.assertFalse(Skill.objects.filter(pk=source.pk).exists())
            self.assertEqual(resolve_skill("Пайтон"), target)
            self.assertEqual(resolve_skill("python language"), target)
            self.assertEqual(EscoConcept.objects.get().skill, target)
            call_command("import_skills", file=file, stdout=StringIO())
            self.assertEqual(Skill.objects.count(), 1)
            project.delete()
            self.assertEqual(list(self.profile.all_skills()), [target])
            self.assertEqual(list(certificate.skills.all()), [target])

    def test_editor_preserves_filtered_page_and_row(self) -> None:
        self.client.force_login(self.staff)
        source = resolve_skill("Учебный проект")
        target = resolve_skill("Командный проект")
        state = {"q": "проект", "page": "2", "row": "6"}
        edit_url = reverse("skills:edit", args=[source.pk], query=state)
        expected_back = reverse("skills:manage", query={"q": "проект", "page": "2"}, fragment="entry-6")
        response = self.client.post(
            edit_url, {"name": source.name, "alias_list": "Проект команды"}, follow=True
        )
        self.assertEqual(response.context["back_url"], expected_back)
        response = self.client.post(edit_url, {"action": "merge", "target": target.pk}, follow=True)
        self.assertEqual(response.context["skill"], target)
        self.assertEqual(response.context["back_url"], expected_back)

    def test_full_snapshot_offline_idempotent(self) -> None:
        call_command("import_skills", stdout=StringIO())
        self.assertEqual(Skill.objects.count(), 13939)
        data = list(EscoConcept.objects.order_by("pk").values_list("skill_id", flat=True))
        call_command("import_skills", stdout=StringIO())
        self.assertEqual(Skill.objects.count(), 13939)
        self.assertEqual(data, list(EscoConcept.objects.order_by("pk").values_list("skill_id", flat=True)))
