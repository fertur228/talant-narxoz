from __future__ import annotations

import re
from pathlib import Path
from uuid import uuid4

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models.functions import Coalesce, TruncDate, TruncMonth
from django.utils import timezone

from skills.models import Skill


def private_upload(instance: models.Model, filename: str) -> str:
    return f"portfolio/{uuid4().hex}{Path(filename).suffix.lower()}"


def validate_contact_phone(value: str) -> None:
    if not re.fullmatch(r"\+?[0-9 ()-]+", value) or not 7 <= len(re.findall(r"[0-9]", value)) <= 15:
        raise ValidationError("Введите номер с 7–15 цифрами, например +7 700 123 45 67.")


def validate_contact_email(value: str) -> None:
    atom = r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+"
    label = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    local, _, domain = value.partition("@")
    if (
        len(local) > 64
        or not re.fullmatch(rf"{atom}(?:\.{atom})*", local)
        or not re.fullmatch(rf"{label}(?:\.{label})+", domain)
        or re.search(r"%0[ad]", local, re.I)
    ):
        raise ValidationError("Введите электронную почту в формате name@example.com.")


class Course(models.Model):
    number = models.PositiveSmallIntegerField(unique=True)

    class Meta:
        ordering = ["number"]

    def __str__(self) -> str:
        return f"{self.number} курс"


class Faculty(models.Model):
    name = models.CharField(max_length=100, unique=True)

    def __str__(self) -> str:
        return self.name


class Specialty(models.Model):
    DIGITAL_SCHOOL = "ШЦТ"

    faculty = models.ForeignKey(Faculty, on_delete=models.PROTECT, related_name="specialties")
    name = models.CharField("Специальность", max_length=160)

    class Meta:
        ordering = ["name"]
        constraints = [models.UniqueConstraint(fields=["faculty", "name"], name="unique_faculty_specialty")]

    def __str__(self) -> str:
        return self.name

    @classmethod
    def digital_school_programs(cls) -> models.QuerySet[Specialty]:
        return cls.objects.filter(faculty__name=cls.DIGITAL_SCHOOL)


class StudentProfile(models.Model):
    class AvatarFrame(models.TextChoices):
        NONE = "none", "Без ободка"
        JOB = "job", "Ищу работу"
        INTERNSHIP = "internship", "Ищу стажировку"
        WORKING = "working", "Работаю"

    class Status(models.TextChoices):
        JOB = "job", "Ищу работу"
        INTERNSHIP = "internship", "Ищу стажировку"
        NONE = "none", "Пока не ищу"

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="student_profile"
    )
    full_name = models.CharField("ФИО", max_length=160)
    search_name = models.CharField(max_length=320, editable=False, db_index=True)
    course = models.ForeignKey(Course, on_delete=models.PROTECT, verbose_name="Курс")
    faculty = models.ForeignKey(Faculty, on_delete=models.PROTECT, verbose_name="Факультет")
    specialty = models.ForeignKey(
        Specialty, on_delete=models.PROTECT, verbose_name="Специальность", null=True, blank=True
    )
    bio = models.CharField("О себе", max_length=300, blank=True)
    photo = models.FileField("Фото", upload_to=private_upload, blank=True)
    avatar_frame = models.CharField(
        "Ободок аватара", choices=AvatarFrame, default=AvatarFrame.NONE, max_length=12
    )
    skills = models.ManyToManyField(
        Skill, through="ProfileSkill", related_name="student_profiles", blank=True
    )
    linkedin = models.URLField("LinkedIn", blank=True, max_length=500)
    telegram = models.URLField("Telegram", blank=True, max_length=500)
    github = models.URLField("GitHub", blank=True, max_length=500)
    phone = models.CharField("Телефон", blank=True, max_length=40, validators=[validate_contact_phone])
    contact_email = models.CharField(
        "Электронная почта", blank=True, max_length=254, validators=[validate_contact_email]
    )
    search_status = models.CharField("Статус поиска", max_length=15, choices=Status, default=Status.NONE)
    open_projects = models.BooleanField("Открыт к университетским проектам и соревнованиям", default=False)
    share_token = models.CharField(max_length=80, editable=False, null=True, unique=True)

    class Meta:
        ordering = ["search_name", "pk"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(avatar_frame="none")
                | models.Q(avatar_frame="job", search_status="job")
                | models.Q(avatar_frame="internship", search_status="internship")
                | models.Q(avatar_frame="working", search_status="none"),
                name="student_frame_matches_search_status",
            )
        ]

    def save(self, *args, **kwargs) -> None:
        self.search_name = " ".join(self.full_name.casefold().split())
        super().save(*args, **kwargs)

    @property
    def initials(self) -> str:
        return "".join(word[0].upper() for word in self.full_name.split()[:2])

    @property
    def dial_number(self) -> str:
        return self.phone.translate(str.maketrans("", "", " ()-"))

    def all_skills(self) -> models.QuerySet[Skill]:
        manual = ProfileSkill.objects.filter(studentprofile=self)
        entries = EntrySkill.objects.filter(portfolioentry__profile=self)

        # Scope both source queries to this student's links, even for widely used skills.
        def last_link(links: models.QuerySet) -> models.Subquery:
            return models.Subquery(
                links.filter(skill_id=models.OuterRef("pk"))
                .order_by(models.F("added_at").desc(nulls_last=True))
                .values("added_at")[:1]
            )

        return (
            Skill.objects.filter(pk__in=manual.values("skill_id").union(entries.values("skill_id")))
            .alias(manual_date=last_link(manual), entry_date=last_link(entries))
            .alias(
                latest=models.Case(
                    models.When(manual_date__isnull=True, then="entry_date"),
                    models.When(entry_date__gt=models.F("manual_date"), then="entry_date"),
                    default="manual_date",
                )
            )
            .order_by(models.F("latest").desc(nulls_last=True), "key", "pk")
        )

    def recent_entries(self, kind: str) -> models.QuerySet[PortfolioEntry]:
        recent = self.entries.filter(kind=kind).prefetch_related("skills")
        added = models.F("added_at").desc(nulls_last=True)
        if kind == PortfolioEntry.Kind.CERTIFICATE:
            recent = recent.alias(certificate_date=Coalesce("issued_on", TruncDate("added_at")))
            return recent.order_by(models.F("certificate_date").desc(nulls_last=True), added, "-pk")
        return recent.order_by(added, "-pk")


class PortfolioEntry(models.Model):
    class Kind(models.TextChoices):
        PROJECT = "project", "Проект"
        CERTIFICATE = "certificate", "Сертификат"

    class Status(models.TextChoices):
        ACTIVE = "active", "В работе"
        DONE = "done", "Завершён"

    profile = models.ForeignKey(StudentProfile, related_name="entries", on_delete=models.CASCADE)
    kind = models.CharField(max_length=16, choices=Kind)
    added_at = models.DateTimeField(default=timezone.now, null=True, editable=False)
    submission_key = models.UUIDField(editable=False, null=True)
    title = models.CharField("Название", max_length=200)
    description = models.TextField("О проекте и вашем вкладе", blank=True, max_length=3000)
    status = models.CharField("Статус проекта", choices=Status, max_length=8, blank=True)
    started_on = models.DateField("Дата начала", blank=True, null=True)
    ended_on = models.DateField("Дата окончания", blank=True, null=True)
    issuer = models.CharField("Организация, выдавшая сертификат", max_length=200, blank=True)
    issued_on = models.DateField("Дата выдачи", blank=True, null=True)
    expires_on = models.DateField("Дата истечения срока действия", blank=True, null=True)
    skills = models.ManyToManyField(Skill, through="EntrySkill", related_name="portfolio_entries", blank=True)
    file = models.FileField("Загрузить файл", upload_to=private_upload, blank=True)
    external_url = models.URLField("Внешняя ссылка", max_length=1000, blank=True)

    @property
    def is_pdf(self) -> bool:
        return Path(self.file.name or "").suffix.lower() == ".pdf"

    class Meta:
        ordering = ["-pk"]
        constraints = [
            models.UniqueConstraint(
                fields=("profile", "kind", "submission_key"), name="portfolio_submission_once"
            ),
            models.CheckConstraint(
                condition=models.Q(ended_on__gte=TruncMonth("started_on")),
                name="portfolio_project_months_ordered",
            ),
            models.CheckConstraint(
                condition=models.Q(expires_on__gte=TruncMonth("issued_on")),
                name="portfolio_certificate_months_ordered",
            ),
            models.CheckConstraint(
                condition=models.Q(file="") | models.Q(external_url=""), name="portfolio_one_medium"
            ),
            models.CheckConstraint(
                condition=(models.Q(kind="certificate") & ~models.Q(issuer=""))
                | models.Q(kind="project", status__in=["active", "done"]),
                name="portfolio_required_fields",
            ),
        ]


class ProfileSkill(models.Model):
    studentprofile = models.ForeignKey(StudentProfile, on_delete=models.CASCADE)
    skill = models.ForeignKey(Skill, on_delete=models.CASCADE)
    added_at = models.DateTimeField(default=timezone.now, null=True, editable=False)

    class Meta:
        db_table = "students_studentprofile_skills"
        unique_together = [("studentprofile", "skill")]


class EntrySkill(models.Model):
    portfolioentry = models.ForeignKey(PortfolioEntry, on_delete=models.CASCADE)
    skill = models.ForeignKey(Skill, on_delete=models.CASCADE)
    added_at = models.DateTimeField(default=timezone.now, null=True, editable=False)

    class Meta:
        db_table = "students_portfolioentry_skills"
        unique_together = [("portfolioentry", "skill")]
