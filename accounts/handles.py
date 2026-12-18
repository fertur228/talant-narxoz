import secrets

from django.core.exceptions import ValidationError
from django.core.validators import RegexValidator

validate_handle = RegexValidator(
    r"\A[a-z0-9_]{3,24}\Z",
    "Используйте от 3 до 24 латинских букв, цифр или знаков подчёркивания.",
)


def normalize_handle(value: str) -> str:
    handle = value.strip().removeprefix("@")
    if not handle.isascii():
        raise ValidationError(validate_handle.message)
    handle = handle.lower()
    validate_handle(handle)
    return handle


def new_handle() -> str:
    # A public nickname must never reveal any part of the private sign-in address.
    return "talant_" + secrets.token_hex(6)
