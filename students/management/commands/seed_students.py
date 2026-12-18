from datetime import date

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from skills.services import resolve_skill
from students.models import Course, Faculty, PortfolioEntry, Specialty, StudentProfile


class Command(BaseCommand):
    help = "Добавляет демонстрационное портфолио локального студента"

    @transaction.atomic
    def handle(self, *args, **options) -> None:
        if not settings.DEVELOPMENT:
            raise CommandError("Демонстрационное портфолио доступно только в режиме разработки.")
        user = get_user_model().objects.filter(email="student@narxoz.kz", role="student").first()
        if user is None:
            raise CommandError("Сначала создайте локальные аккаунты командой seed_demo.")
        person, created = StudentProfile.objects.get_or_create(
            user=user,
            defaults={
                "full_name": "Алина Нурбекова",
                "course": Course.objects.get(number=3),
                "faculty": Faculty.objects.get(name="ШЦТ"),
                "specialty": Specialty.objects.get(faculty__name="ШЦТ", name="Digital Management and Design"),
                "search_status": "internship",
                "open_projects": True,
                "bio": "Учусь на третьем курсе ШЦТ. Разрабатываю интерфейсы и исследую, как студенты используют цифровые сервисы университета.",
            },
        )
        if created:
            person.skills.add(resolve_skill("Figma"), resolve_skill("UX research"))
            project = PortfolioEntry.objects.create(
                profile=person,
                kind="project",
                title="Навигатор по студенческим клубам",
                description="Провела интервью с первокурсниками и собрала прототип каталога клубов для учебного проекта.",
                status="done",
            )
            project.skills.add(resolve_skill("Figma"))
            cert = PortfolioEntry.objects.create(
                profile=person,
                kind="certificate",
                title="Основы анализа данных",
                issuer="Школа цифровых технологий",
                issued_on=date(2025, 6, 12),
            )
            cert.skills.add(resolve_skill("SQL"))
        self.stdout.write("Демонстрационное портфолио готово.")
