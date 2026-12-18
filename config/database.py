from __future__ import annotations

from pathlib import Path

from django.core.exceptions import ImproperlyConfigured
from django.db.backends.base.base import BaseDatabaseWrapper
from django.db.backends.signals import connection_created


def private_schema(connection: BaseDatabaseWrapper, **kwargs: object) -> None:
    # Use a session command so direct connections and session poolers behave alike.
    # An absent schema then fails migration instead of creating tables in public.
    if connection.vendor == "postgresql" and connection.alias == "default":
        with connection.cursor() as cursor:
            cursor.execute("SET search_path TO talant")


def database_settings(url: str, data_dir: Path) -> dict:
    if not url:
        return {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": data_dir / "talant.sqlite3",
            "OPTIONS": {"timeout": 30, "transaction_mode": "IMMEDIATE"},
        }

    from psycopg import ProgrammingError
    from psycopg.conninfo import conninfo_to_dict

    if not url.startswith(("postgres://", "postgresql://")):
        raise ImproperlyConfigured("Для DATABASE_URL требуется адрес PostgreSQL.")
    try:
        params = conninfo_to_dict(url)
    except (ProgrammingError, UnicodeError):
        raise ImproperlyConfigured("Проверьте формат DATABASE_URL и экранирование пароля.") from None
    allowed = {"host", "port", "user", "password", "dbname", "sslmode", "sslrootcert"}
    if params.keys() - allowed:
        raise ImproperlyConfigured("В DATABASE_URL допустимы параметры sslmode и sslrootcert.")
    host = params.get("host", "")
    if not host or "," in host or host.startswith("/") or not params.get("user") or not params.get("dbname"):
        raise ImproperlyConfigured("В DATABASE_URL нужны имя пользователя, один хост и база данных.")
    port = params.get("port", "5432")
    if not (port.isascii() and port.isdigit() and len(port) <= 5 and 0 < int(port) <= 65535):
        raise ImproperlyConfigured("Проверьте номер порта в DATABASE_URL.")
    sslmode = params.get("sslmode", "require")
    local = host.casefold() in {"localhost", "127.0.0.1", "::1"}
    if sslmode not in {"require", "verify-ca", "verify-full"} and not (local and sslmode == "disable"):
        raise ImproperlyConfigured("Для внешнего PostgreSQL обязательно защищённое соединение SSL.")
    options = {"sslmode": sslmode, "connect_timeout": 10}
    if "sslrootcert" in params:
        options["sslrootcert"] = params["sslrootcert"]
    connection_created.connect(private_schema, dispatch_uid="talant.private_schema")
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": params["dbname"],
        "USER": params["user"],
        "PASSWORD": params.get("password", ""),
        "HOST": host,
        "PORT": port,
        "OPTIONS": options,
    }
