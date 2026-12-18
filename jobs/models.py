from __future__ import annotations

import uuid
from datetime import date, timedelta
from urllib.parse import quote

from django.conf import settings
from django.db import models, transaction
from django.db.models import Q
from django.utils import timezone


def default_deadline() -> date:
    return timezone.localdate() + timedelta(days=30)


def employer_name_key(name: str) -> str:
    return " ".join(name.split()).casefold()


def logo_path(instance: Employer, filename: str) -> str:
    return f"employers/{uuid.uuid4().hex}.png"


class Employer(models.Model):
    class Approval(models.TextChoices):
        PENDING = "pending", "На рассмотрении"
        APPROVED = "approved", "Одобрено"
        REJECTED = "rejected", "Отклонено"

    representative = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="employer",
        null=True,
        blank=True,
    )
    partner_created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+", null=True, editable=False
    )
    creation_key = models.UUIDField(null=True, editable=False)
    name = models.CharField("Название компании", max_length=150)
    name_key = models.CharField(max_length=450, db_index=True, editable=False)
    created_from_vacancy = models.BooleanField(default=False, editable=False)
    description = models.TextField("Краткое описание", max_length=2000, blank=True)
    website = models.URLField("Сайт", blank=True)
    contact = models.CharField("Контакт представителя", max_length=250, blank=True)
    logo = models.ImageField("Логотип", upload_to=logo_path, blank=True)
    approval = models.CharField(max_length=12, choices=Approval.choices, default=Approval.PENDING)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name", "pk"]
        constraints = [
            models.UniqueConstraint(
                fields=("partner_created_by", "creation_key"), name="employer_unique_creation"
            ),
            models.UniqueConstraint(
                fields=("name_key",),
                condition=Q(created_from_vacancy=True),
                name="unique_vacancy_partner_name",
            ),
        ]

    def __str__(self) -> str:
        return self.name

    def save(self, *args, **kwargs):
        self.name_key = employer_name_key(self.name)
        if fields := kwargs.get("update_fields"):
            if "name" in fields:
                kwargs["update_fields"] = {*fields, "name_key"}
        if self._state.adding and self.representative_id:
            # The legacy primary contact also joins through the single membership ledger.
            with transaction.atomic():
                result = super().save(*args, **kwargs)
                EmployerMembership.objects.create(employer=self, user_id=self.representative_id)
                return result
        return super().save(*args, **kwargs)

    @property
    def initials(self) -> str:
        words = self.name.split()
        return (words[0][:1] + words[1][:1] if len(words) > 1 else self.name[:2]).upper()


class EmployerMembership(models.Model):
    employer = models.ForeignKey(Employer, on_delete=models.CASCADE, related_name="memberships")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="employer_memberships"
    )
    joined_at = models.DateTimeField(auto_now_add=True)
    removed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["user"], condition=Q(removed_at__isnull=True), name="one_active_employer_membership"
            ),
        ]


class EmployerInvitation(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Ожидает принятия"
        ACCEPTED = "accepted", "Принято"
        REVOKED = "revoked", "Отозвано"

    employer = models.ForeignKey(Employer, on_delete=models.CASCADE, related_name="invitations")
    email = models.EmailField()
    invited_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING)
    created_at = models.DateTimeField(auto_now_add=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["employer", "email"],
                condition=Q(status="pending"),
                name="unique_pending_employer_invite",
            )
        ]
        indexes = [models.Index(fields=["email", "status"])]


class VacancyQuerySet(models.QuerySet):
    def live(self) -> VacancyQuerySet:
        return self.filter(
            Q(employer__approval="approved") | Q(author__role="university"),
            state="published",
            hidden=False,
            deadline__gte=timezone.localdate(),
        )


class Vacancy(models.Model):
    class State(models.TextChoices):
        DRAFT = "draft", "Черновик"
        PUBLISHED = "published", "Опубликована"
        CLOSED = "closed", "Закрыта"

    class Kind(models.TextChoices):
        JOB = "job", "Работа"
        INTERNSHIP = "internship", "Стажировка"

    class Employment(models.TextChoices):
        FULL = "full", "Полная"
        PART = "part", "Частичная"

    class Format(models.TextChoices):
        OFFICE = "office", "Офис"
        REMOTE = "remote", "Удалённо"
        HYBRID = "hybrid", "Гибрид"

    class Channel(models.TextChoices):
        TELEGRAM = "telegram", "Telegram"
        EMAIL = "email", "Электронная почта"
        FORM = "form", "Внешняя форма"

    employer = models.ForeignKey(Employer, on_delete=models.PROTECT, related_name="vacancies")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    creation_key = models.UUIDField(null=True, editable=False)
    title = models.CharField("Должность", max_length=180)
    intro = models.TextField("Коротко о роли", max_length=1200, blank=True, default="")
    company_about = models.TextField("О компании", max_length=2000, blank=True, default="")
    tasks = models.TextField("Задачи", max_length=6000)
    requirements = models.TextField("Требования", max_length=6000)
    skills = models.ManyToManyField("skills.Skill", related_name="vacancies", blank=True)
    kind = models.CharField("Тип предложения", max_length=15, choices=Kind.choices)
    employment = models.CharField("Занятость", max_length=8, choices=Employment.choices)
    work_format = models.CharField("Формат", max_length=8, choices=Format.choices)
    city = models.CharField("Город", max_length=100, blank=True)
    salary = models.CharField("Зарплата или диапазон", max_length=100, blank=True)
    conditions = models.TextField("График и дополнительные условия", max_length=4000, blank=True, default="")
    channel = models.CharField("Способ отклика", max_length=10, choices=Channel.choices)
    destination = models.CharField("Адрес для отклика", max_length=500)
    application_notes = models.TextField("Как откликнуться", max_length=2000, blank=True, default="")
    deadline = models.DateField("Окончание публикации", default=default_deadline)
    state = models.CharField(max_length=12, choices=State.choices, default=State.DRAFT)
    hidden = models.BooleanField(default=False)
    published_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    objects = VacancyQuerySet.as_manager()

    class Meta:
        ordering = ["-published_at", "-pk"]
        indexes = [models.Index(fields=["state", "hidden", "deadline"])]
        constraints = [
            models.UniqueConstraint(fields=("author", "creation_key"), name="vacancy_unique_creation")
        ]

    def __str__(self) -> str:
        return self.title

    @property
    def status_label(self) -> str:
        if self.hidden:
            return "Скрыта университетом"
        if self.state == self.State.PUBLISHED and self.deadline < timezone.localdate():
            return "Срок истёк"
        return self.get_state_display()

    @property
    def apply_url(self) -> str:
        if self.channel == self.Channel.EMAIL:
            return "mailto:" + quote(self.destination, safe="@.+-")
        return self.destination
