"""Create one Talant university account using the Supabase Auth administrator API."""

import argparse
import getpass
import json
import os
import sys
import warnings
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    # Do not forward the API key or staff password to a redirected host.
    def redirect_request(self, *args):
        return None


def checked_origin(raw: str) -> str:
    parsed = urlsplit(raw)
    if (
        not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("Проверьте адрес сервиса: нужен полный origin без пути и параметров.")
    if parsed.scheme != "https" and not (
        parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1")
    ):
        raise ValueError("Для внешнего сервиса требуется HTTPS.")
    return raw.rstrip("/")


def send(root: str, key: str, path: str, body: dict) -> None:
    headers = {"apikey": key, "Content-Type": "application/json"}
    if not key.startswith("sb_secret_"):
        headers["Authorization"] = "Bearer " + key
    req = Request(root + "/auth/v1/" + path, json.dumps(body).encode(), headers)
    try:
        with build_opener(NoRedirect()).open(req, timeout=20):
            pass
    except HTTPError as error:
        code = str(json.loads(error.read() or b"{}").get("error_code", ""))
        messages = {
            "email_exists": "Этот адрес уже зарегистрирован. Существующий аккаунт не изменён.",
            "weak_password": "Выберите более надёжный пароль.",
            "over_email_send_rate_limit": "Почтовый сервис ограничил частоту писем. Повторите позже.",
        }
        raise ValueError(
            messages.get(
                code, f"Supabase Auth вернул HTTP {error.code}. Проверьте ключ, миграции и настройки Auth."
            )
        ) from None
    except URLError:
        raise ValueError("Сервис Supabase Auth недоступен. Проверьте соединение.") from None


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Создать сотрудника университета и отправить ему подтверждение почты."
    )
    parser.add_argument("email")
    parser.add_argument(
        "--resend", action="store_true", help="Повторно отправить подтверждение уже созданному сотруднику."
    )
    args = parser.parse_args()
    try:
        root = checked_origin(os.environ.get("SUPABASE_URL", ""))
        site = checked_origin(os.environ.get("TALANT_SITE_URL", ""))
        key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        if not key:
            raise ValueError("Задайте серверный SUPABASE_SERVICE_ROLE_KEY в окружении оператора.")
        email = args.email.strip()
        if email.count("@") != 1 or not all(email.split("@")) or any(char.isspace() for char in email):
            raise ValueError("Введите корректную почту сотрудника.")
        if not args.resend:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                try:
                    password = getpass.getpass("Пароль сотрудника: ")
                    repeated = getpass.getpass("Повторите пароль: ")
                except getpass.GetPassWarning:
                    raise ValueError("Запустите команду в терминале со скрытым вводом пароля.") from None
            if len(password) < 10 or password != repeated:
                raise ValueError("Введите одинаковые пароли длиной не менее 10 символов.")
            send(
                root,
                key,
                "admin/users",
                {
                    "email": email,
                    "password": password,
                    "email_confirm": False,
                    "app_metadata": {"talant_staff": True},
                },
            )
            print("Аккаунт создан. Если отправку прервёт ошибка, повторите команду с --resend.")
        send(
            root,
            key,
            "resend?" + urlencode({"redirect_to": site + "/accounts/callback/"}),
            {
                "type": "signup",
                "email": email,
            },
        )
        print("Запрос подтверждения почты принят Supabase Auth.")
    except (ValueError, OSError) as error:
        print(error, file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
