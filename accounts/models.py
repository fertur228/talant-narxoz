import hashlib
import secrets
from datetime import timedelta
from typing import Any

from django.contrib.auth.models import AbstractUser, BaseUserManager
from django.db import models, transaction
from django.db.models.functions import Lower
from django.utils import timezone

from .handles import new_handle, normalize_handle, validate_handle


class UserManager(BaseUserManager):
    def create_user(self, email: str, password: str | None = None, **extra: Any) -> "User":
        user = self.model(email=email.strip().lower(), **extra)
        user.set_password(password)
        user.save(using=self._db)
        return user


class User(AbstractUser):
    class Role(models.TextChoices):
        STUDENT = "student", "Студент"
        COMPANY = "company", "Компания"
        UNIVERSITY = "university", "Университет"

    username = None
    handle = models.CharField("Никнейм", max_length=24, default=new_handle, validators=[validate_handle])
    email = models.EmailField("Электронная почта", unique=True)
    role = models.CharField(max_length=15, choices=Role, default=Role.STUDENT)
    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = []
    objects = UserManager()

    class Meta(AbstractUser.Meta):
        constraints = [
            models.UniqueConstraint(Lower("handle"), name="accounts_unique_handle_ci"),
            models.CheckConstraint(condition=~models.Q(handle=""), name="accounts_handle_not_empty"),
        ]

    def save(self, *args: Any, **kwargs: Any) -> None:
        if kwargs.get("update_fields") is None or "handle" in kwargs["update_fields"]:
            self.handle = normalize_handle(self.handle)
        super().save(*args, **kwargs)


class MailToken(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    purpose = models.CharField(max_length=10)
    digest = models.CharField(max_length=64, unique=True)
    expires = models.DateTimeField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "purpose"], name="one_current_mail_token")]

    @staticmethod
    def hash(raw: str) -> str:
        return hashlib.sha256(raw.encode()).hexdigest()

    @classmethod
    def issue(cls, user: User, purpose: str) -> str:
        raw = secrets.token_urlsafe(32)
        ttl = timedelta(hours=24 if purpose == "verify" else 1)
        with transaction.atomic():
            cls.objects.update_or_create(
                user=user,
                purpose=purpose,
                defaults={
                    "digest": cls.hash(raw),
                    "expires": timezone.now() + ttl,
                },
            )
        return raw


class RequestLimit(models.Model):
    key = models.CharField(max_length=64, primary_key=True)
    started = models.DateTimeField()
    hits = models.PositiveIntegerField(default=0)
