from django import forms
from django.contrib.auth.password_validation import validate_password

from .handles import normalize_handle
from .models import User


class HandleField(forms.CharField):
    def to_python(self, value: object) -> str:
        entered = super().to_python(value)
        return normalize_handle(entered) if entered else ""


class HandleForm(forms.Form):
    handle = HandleField(
        label="Никнейм",
        help_text="От 3 до 24 латинских букв, цифр или знаков подчёркивания.",
        widget=forms.TextInput(
            attrs={
                "placeholder": "@aigerim",
                "autocapitalize": "none",
                "spellcheck": "false",
                "maxlength": 25,
            }
        ),
    )

    def __init__(self, *args, owner: User | None = None, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.owner = owner

    def clean_handle(self) -> str:
        handle = self.cleaned_data["handle"]
        accounts = User.objects.filter(handle__iexact=handle)
        if self.owner:
            accounts = accounts.exclude(pk=self.owner.pk)
        if handle and accounts.exists():
            raise forms.ValidationError("Этот никнейм уже занят. Выберите другой.")
        return handle


class EmailForm(forms.Form):
    email = forms.EmailField(
        label="Электронная почта", widget=forms.EmailInput(attrs={"autocomplete": "email"})
    )

    def clean_email(self) -> str:
        return self.cleaned_data["email"].strip().lower()


class PasswordForm(forms.Form):
    password = forms.CharField(
        label="Пароль",
        strip=False,
        max_length=128,
        widget=forms.PasswordInput(attrs={"autocomplete": "new-password"}),
        validators=[validate_password],
        help_text="Не менее 8 символов. Используйте буквы и цифры.",
    )


class RegisterForm(EmailForm, PasswordForm, HandleForm):
    role = forms.ChoiceField(
        label="Тип аккаунта",
        choices=[("student", "Студент"), ("company", "Компания")],
        widget=forms.RadioSelect,
    )
    field_order = ["role", "email", "password", "handle"]

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.fields["handle"].required = False
        self.fields["handle"].help_text += " Если оставить пустым, Talant предложит свободный никнейм."
        company = self["role"].value() == "company"
        self.fields["email"].help_text = (
            "Укажите рабочую почту компании." if company else "Используйте университетскую почту @narxoz.kz."
        )

    def clean(self) -> dict:
        cleaned = super().clean()
        if (
            cleaned.get("role") == "student"
            and "email" in cleaned
            and cleaned["email"].rsplit("@", 1)[1] != "narxoz.kz"
        ):
            self.add_error("email", "Для регистрации студента нужен адрес с доменом @narxoz.kz.")
        return cleaned


class LoginForm(EmailForm):
    password = forms.CharField(
        label="Пароль",
        strip=False,
        max_length=128,
        widget=forms.PasswordInput(attrs={"autocomplete": "current-password"}),
    )
