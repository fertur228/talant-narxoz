from django.conf import settings
from django.core.management import call_command
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from accounts.models import User


class Command(BaseCommand):
    help = "Добавить демонстрационные аккаунты и данные в локальную базу."

    @transaction.atomic
    def handle(self, **options: object) -> None:
        if settings.ENVIRONMENT != "development":
            raise CommandError("Демонстрационные данные доступны только в development.")
        for role, email in [
            ("student", "student@narxoz.kz"),
            ("company", "company@example.test"),
            ("university", "staff@narxoz.kz"),
        ]:
            if not User.objects.filter(email=email).exists():
                User.objects.create_user(email, "Talant-Demo-2026!", role=role)
            elif not User.objects.filter(email=email, role=role, is_active=True).exists():
                raise CommandError(f"Адрес {email} уже используется другим аккаунтом.")
        call_command("seed_students")
        call_command("seed_jobs")
        self.stdout.write("Демонстрационные аккаунты готовы.")
