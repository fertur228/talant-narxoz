from datetime import timedelta
from io import BytesIO
from typing import Any

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone
from PIL import Image, ImageDraw

from jobs.models import Employer, Vacancy, default_deadline
from skills.services import resolve_skill

# Fictional partners for the local demonstration. Contacts use the reserved .example domain.
JOBS = [
    (
        "Qanat Digital",
        "Стажёр продуктовой аналитики",
        "internship",
        "hybrid",
        "Алматы",
        ["SQL", "Python", "Excel"],
        "Изучать поведение пользователей, собирать отчёты и проверять гипотезы вместе с продуктовой командой.",
        "Базовые запросы SQL, понимание статистики и внимание к качеству данных.",
        "150 000–200 000 ₸",
    ),
    (
        "Orta Studio",
        "Дизайнер интерфейсов",
        "job",
        "remote",
        "",
        ["Figma", "UI/UX", "Прототипирование"],
        "Проектировать сценарии для мобильных приложений, готовить прототипы и обсуждать их с разработчиками.",
        "Портфолио учебных или коммерческих работ и опыт работы с компонентами Figma.",
        "250 000–350 000 ₸",
    ),
    (
        "Tumar Labs",
        "Младший Python-разработчик",
        "job",
        "office",
        "Алматы",
        ["Python", "Django", "Git"],
        "Разрабатывать внутренние сервисы, писать тесты и участвовать в проверках кода.",
        "Знание Python и Git, опыт создания небольшого веб-проекта.",
        "от 300 000 ₸",
    ),
    (
        "Aspan Finance",
        "Стажёр финансового отдела",
        "internship",
        "office",
        "Астана",
        ["Excel", "Финансовый анализ"],
        "Сверять отчётность, готовить еженедельные обзоры и помогать с планированием бюджета.",
        "Уверенная работа с таблицами, знание принципов финансового учёта.",
        "от 140 000 ₸",
    ),
    (
        "Nomad Media",
        "Специалист по маркетингу",
        "job",
        "hybrid",
        "Алматы",
        ["SMM", "Копирайтинг", "Аналитика"],
        "Готовить контент-планы, редактировать публикации и оценивать результаты кампаний.",
        "Грамотный русский язык, интерес к цифровым медиа и умение работать в команде.",
        "220 000–280 000 ₸",
    ),
    (
        "Forma Bureau",
        "Ассистент менеджера проектов",
        "internship",
        "remote",
        "",
        ["Планирование", "Notion", "Agile"],
        "Поддерживать календарь проекта, фиксировать решения встреч и собирать материалы у участников.",
        "Аккуратность, опыт командных проектов и готовность к частичной занятости.",
        "120 000–160 000 ₸",
    ),
]


def brand_logo(index: int) -> ContentFile:
    colors = [
        ("#194e47", "#a9e8a8"),
        ("#f0ceff", "#662f8c"),
        ("#234b99", "#c7deff"),
        ("#153b31", "#fae9ab"),
        ("#ffc9b4", "#aa392d"),
        ("#dce3ff", "#3c56a3"),
    ]
    background, ink = colors[index]
    image = Image.new("RGB", (96, 96), background)
    draw = ImageDraw.Draw(image)
    if index == 0:  # Two folded wings
        draw.polygon([(16, 38), (58, 19), (49, 46), (27, 64)], fill=ink)
        draw.polygon([(40, 62), (79, 31), (65, 70), (44, 76)], fill=ink)
    elif index == 1:
        for x, y in [(36, 36), (60, 36), (36, 60), (60, 60)]:
            draw.ellipse((x - 15, y - 15, x + 15, y + 15), fill=ink)
        draw.ellipse((40, 40, 56, 56), fill=background)
    elif index == 2:
        draw.polygon([(48, 15), (80, 69), (16, 69)], fill=ink)
        draw.polygon([(48, 38), (63, 61), (33, 61)], fill=background)
    elif index == 3:
        for x, h in [(20, 21), (39, 34), (58, 49)]:
            draw.rounded_rectangle((x, 72 - h, x + 13, 72), radius=5, fill=ink)
    elif index == 4:
        draw.line([(18, 67), (33, 32), (49, 62), (65, 29), (78, 50)], fill=ink, width=8)
    else:
        draw.rectangle((25, 22, 70, 34), fill=ink)
        draw.rectangle((25, 41, 58, 53), fill=ink)
        draw.rectangle((25, 60, 39, 73), fill=ink)
    stream = BytesIO()
    image.save(stream, "PNG")
    return ContentFile(stream.getvalue())


class Command(BaseCommand):
    help = "Загрузить шесть демонстрационных вакансий после создания демонстрационных пользователей."

    @transaction.atomic
    def handle(self, *args: Any, **options: Any) -> None:
        if not settings.DEVELOPMENT:
            raise CommandError("Демонстрационные данные разрешены только в среде разработки.")
        users = get_user_model().objects
        company = users.filter(email="company@example.test", role="company").first()
        staff = users.filter(email="staff@narxoz.kz", role="university").first()
        if not company or not staff:
            raise CommandError("Сначала выполните команду seed_demo.")
        for index, (name, title, kind, mode, city, names, tasks, requirements, salary) in enumerate(JOBS):
            owner = company if index == 0 else None
            lookup = {"representative": owner} if owner else {"representative": None, "name": name}
            employer, created = Employer.objects.get_or_create(
                **lookup,
                defaults={
                    "name": name,
                    "approval": Employer.Approval.APPROVED,
                    "description": {
                        0: "Студия цифровых продуктов для образования и бизнеса.",
                        1: "Команда дизайнеров цифровых сервисов.",
                        2: "Лаборатория прикладной разработки.",
                        3: "Команда финансового планирования для малого бизнеса.",
                        4: "Независимая редакция и агентство коммуникаций.",
                        5: "Бюро управления цифровыми проектами.",
                    }[index],
                    "contact": "careers@talant.example",
                },
            )
            if created:
                employer.logo.save("logo.png", brand_logo(index), save=True)
            vacancy, created = Vacancy.objects.get_or_create(
                title=title,
                employer=employer,
                author=owner or staff,
                defaults={
                    "tasks": tasks,
                    "requirements": requirements,
                    "kind": kind,
                    "employment": "part" if kind == "internship" else "full",
                    "work_format": mode,
                    "city": city,
                    "salary": salary,
                    "channel": "email",
                    "destination": "careers@talant.example",
                    "state": Vacancy.State.PUBLISHED,
                    "deadline": default_deadline(),
                    "published_at": timezone.now() - timedelta(days=index),
                },
            )
            if created:
                vacancy.skills.set([resolve_skill(name) for name in names])
        self.stdout.write(self.style.SUCCESS("Демонстрационные вакансии готовы."))
