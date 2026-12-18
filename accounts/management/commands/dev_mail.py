from argparse import ArgumentParser
from email import policy
from email.parser import BytesParser
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Показать последнее письмо локального почтового ящика разработки."

    def add_arguments(self, parser: ArgumentParser) -> None:
        parser.add_argument("--to", default="", help="Показать последнее письмо выбранному получателю.")

    def handle(self, to: str, **options: object) -> None:
        if settings.ENVIRONMENT != "development":
            raise CommandError("Локальный ящик доступен только в development.")
        files = sorted(
            Path(settings.EMAIL_FILE_PATH).glob("*.log"), key=lambda p: p.stat().st_mtime_ns, reverse=True
        )
        for path in files:
            message = BytesParser(policy=policy.default).parsebytes(path.read_bytes())
            if not to or str(message["To"]).casefold() == to.casefold():
                self.stdout.write(f"{message['Subject']}\nКому: {message['To']}\n\n{message.get_content()}")
                return
        self.stdout.write("В локальном ящике пока нет писем для этого запроса.")
