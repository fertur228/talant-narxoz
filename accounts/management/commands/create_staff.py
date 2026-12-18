from argparse import ArgumentParser
from getpass import getpass

from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.core.validators import validate_email
from django.db import transaction

from accounts.models import User


class Command(BaseCommand):
    help = "Создать сотрудника университета. Только для оператора сервера."

    def add_arguments(self, parser: ArgumentParser) -> None:
        parser.add_argument("email")

    def handle(self, email: str, **options: object) -> None:
        email = email.strip().lower()
        try:
            validate_email(email)
            password = getpass("Пароль сотрудника: ")
            validate_password(password)
            if password != getpass("Повторите пароль: "):
                raise CommandError("Пароли различаются.")
        except ValidationError as error:
            raise CommandError(" ".join(error.messages)) from error
        with transaction.atomic():
            if User.objects.filter(email=email).exists():
                raise CommandError("Этот адрес уже зарегистрирован.")
            User.objects.create_user(email, password, role="university")
        self.stdout.write("Аккаунт сотрудника создан.")
