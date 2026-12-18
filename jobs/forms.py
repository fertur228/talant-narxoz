from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from io import BytesIO
from urllib.parse import urlparse
from uuid import uuid4

from django import forms
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.validators import URLValidator, validate_email
from django.db.models.fields.files import FieldFile
from django.utils import timezone
from PIL import Image

from skills.forms import SkillMultipleChoiceField

from .models import Employer, Vacancy, employer_name_key


def web_url(value: str) -> str:
    URLValidator(schemes=["https", "http"])(value)
    return value


class CurrentFileInput(forms.ClearableFileInput):
    # The storage URL is deliberately private. Show the saved logo through its access-controlled route.
    template_name = "jobs/logo_input.html"

    def is_initial(self, value: FieldFile | None) -> bool:
        return bool(value and value.name)


class EmployerForm(forms.ModelForm):
    description = forms.CharField(
        label="Краткое описание", max_length=2000, widget=forms.Textarea(attrs={"rows": 4})
    )
    contact = forms.CharField(
        label="Контакт представителя", max_length=250, help_text="Доступен сотрудникам университета."
    )
    logo = forms.ImageField(
        label="Логотип",
        required=False,
        widget=CurrentFileInput(attrs={"accept": "image/jpeg,image/png,image/webp"}),
        help_text="JPEG, PNG или WebP, до 10 МБ.",
    )

    class Meta:
        model = Employer
        fields = ["name", "description", "website", "logo", "contact"]

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        if self.instance._state.adding:
            return
        if self.is_bound:
            self.data = self.data.copy()
        for key in ("name", "description", "website", "contact"):
            # Representatives and staff can edit the same company in separate tabs.
            self.fields[key].show_hidden_initial = True
            original, submitted = self.add_initial_prefix(key), self.add_prefix(key)
            if self.is_bound and original in self.data and self.data.get(submitted) == self.data[original]:
                self.data[original] = self.data[submitted] = getattr(self.instance, key)

    def clean_website(self) -> str:
        value = self.cleaned_data["website"]
        return web_url(value) if value else value

    def clean_name(self) -> str:
        value = self.cleaned_data["name"]
        if self.instance.pk and self.instance.created_from_vacancy:
            if (
                Employer.objects.filter(name_key=employer_name_key(value), created_from_vacancy=True)
                .exclude(pk=self.instance.pk)
                .exists()
            ):
                raise ValidationError(
                    "Карточка работодателя с таким названием уже есть. Проверьте название компании."
                )
        return value

    def clean_logo(self):
        value = self.cleaned_data.get("logo")
        if not self.files.get("logo") or not value:
            return value
        if value.size > 10 * 1024 * 1024:
            raise ValidationError("Размер логотипа превышает 10 МБ.")
        try:
            with Image.open(value) as image:
                if image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 32_000_000:
                    raise ValidationError("Загрузите JPEG, PNG или WebP размером до 32 мегапикселей.")
                image.thumbnail((512, 512))
                stream = BytesIO()
                image.convert("RGBA").save(stream, format="PNG")
        except (ValueError, OSError, Image.DecompressionBombError) as exc:
            raise ValidationError("Не удалось прочитать изображение.") from exc
        return SimpleUploadedFile("logo.png", stream.getvalue(), content_type="image/png")


class StaffEmployerForm(EmployerForm):
    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.fields["description"].required = False
        self.fields["contact"].required = False
        if self.is_bound:
            self.data = self.data.copy()
            for key in ("name", "description", "website", "contact"):
                self.data.setdefault(self.add_prefix(key), getattr(self.instance, key))


class PartnerForm(EmployerForm):
    request_key = forms.UUIDField(initial=uuid4, widget=forms.HiddenInput)

    def clean(self) -> dict:
        data = super().clean()
        if "request_key" not in data:
            raise ValidationError("Откройте форму создания партнёра заново.")
        return data


class VacancyForm(forms.ModelForm):
    request_key = forms.UUIDField(required=False, initial=uuid4, widget=forms.HiddenInput)
    skills = SkillMultipleChoiceField(required=False, label="Навыки")
    employer = forms.ModelChoiceField(
        Employer.objects.all(), required=False, widget=forms.HiddenInput(attrs={"data-employer-id": ""})
    )
    new_employer = forms.CharField(
        label="Компания",
        max_length=150,
        required=False,
        widget=forms.TextInput(attrs={"data-employer-name": "", "autocomplete": "off", "required": True}),
        help_text="Можно указать компанию без аккаунта Talant.",
    )

    class Meta:
        model = Vacancy
        fields = [
            "title",
            "employer",
            "new_employer",
            "intro",
            "company_about",
            "tasks",
            "requirements",
            "skills",
            "kind",
            "employment",
            "work_format",
            "city",
            "salary",
            "conditions",
            "channel",
            "destination",
            "application_notes",
            "deadline",
        ]
        widgets = {
            "intro": forms.Textarea(attrs={"rows": 2}),
            "company_about": forms.Textarea(attrs={"rows": 3}),
            "tasks": forms.Textarea(attrs={"rows": 4}),
            "requirements": forms.Textarea(attrs={"rows": 4}),
            "conditions": forms.Textarea(attrs={"rows": 3}),
            "application_notes": forms.Textarea(attrs={"rows": 2}),
            "deadline": forms.DateInput(format="%Y-%m-%d", attrs={"type": "date"}),
        }
        help_texts = {
            "intro": "В одном-двух предложениях опишите, чем интересна эта работа.",
            "company_about": "Если оставить поле пустым, появится описание из профиля компании.",
            "conditions": "Например, часы работы, премии, опционы или переход на полную занятость.",
            "application_notes": "Укажите, что подготовить, на каком языке отвечать и сколько времени займёт отклик.",
            "destination": "Введите @имя в Telegram, email или полный адрес формы согласно выбранному способу отклика.",
        }

    def __init__(self, *args, university: bool, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.university = university
        for key, empty_label in (
            ("kind", "Выберите тип"),
            ("employment", "Выберите занятость"),
            ("work_format", "Выберите формат"),
            ("channel", "Выберите способ"),
        ):
            choices = self.fields[key].choices
            self.fields[key].choices = [("", empty_label), *((v, label) for v, label in choices if v)]
        if self.instance.pk:
            self.fields.pop("request_key")
            original = {
                key: self.initial.get(key)
                for key in self.Meta.fields
                if key not in ("new_employer", "skills")
            }
            original["skills"] = sorted(skill.pk for skill in self.initial["skills"])
            version = hashlib.sha256(json.dumps(original, sort_keys=True, default=str).encode()).hexdigest()
            self.fields["revision"] = forms.CharField(required=False, widget=forms.HiddenInput, max_length=64)
            self.initial["revision"] = version
        if university and self.instance.pk:
            self.initial["new_employer"] = self.instance.employer.name
        self.selected_employer = (
            self.instance.employer if university and self.instance.pk and not self.is_bound else None
        )
        self.employer_choices = []
        if self.selected_employer:
            homonyms = Employer.objects.filter(name_key=self.selected_employer.name_key).order_by("pk")
            if homonyms.exclude(pk=self.selected_employer.pk).exists():
                self.employer_choices = homonyms
        if not university:
            self.fields.pop("new_employer")
            self.fields.pop("employer")

    def _resolve_employer(self, data: dict) -> None:
        selected = data.get("employer")
        typed = " ".join(data.get("new_employer", "").split())
        key = employer_name_key(typed)
        # Older forms submitted just the selected ID.
        choice = self.data.get(self.add_prefix("employer_choice"), "")
        if (
            not choice
            and selected
            and (self.add_prefix("new_employer") not in self.data or selected.name_key == key)
        ):
            self.selected_employer = selected
            return
        data["employer"] = None
        data["new_employer"] = typed
        if not typed:
            if not self.has_error("new_employer"):
                self.add_error("new_employer", "Введите название работодателя.")
            return
        matches = Employer.objects.filter(name_key=key).order_by("pk")
        if choice:
            if choice.isascii() and choice.isdigit() and len(choice) <= 18:
                self.selected_employer = matches.filter(pk=int(choice)).first()
            if not self.selected_employer:
                self.add_error(
                    "new_employer", "Выберите компанию, которая соответствует введённому названию."
                )
        else:
            first_two = list(matches[:2])
            if len(first_two) == 1:
                self.selected_employer = first_two[0]
            elif first_two:
                self.add_error("new_employer", "У нескольких компаний такое название. Уточните работодателя.")
        if self.has_error("new_employer"):
            self.employer_choices = matches
        data["employer"] = self.selected_employer

    def clean(self) -> dict:
        data = super().clean()
        if data.get("revision") and data["revision"] != self.initial.get("revision"):
            self.conflict = True
            self.add_error(
                None,
                "Вакансия изменилась после открытия. Ваши правки остались в форме. "
                "Сверьте их с актуальной версией в новой вкладке.",
            )
        if self.university:
            if self.has_error("employer"):
                self.add_error("new_employer", "Работодатель не найден. Выберите компанию ещё раз.")
            else:
                self._resolve_employer(data)
        if data.get("work_format") in {"office", "hybrid"} and not data.get("city"):
            self.add_error("city", "Укажите город для работы в офисе или гибридного формата.")
        dest = data.get("destination")
        if not dest:
            return data
        channel = data.get("channel")
        if channel == "telegram":
            handle = re.fullmatch(r"(?:@|https://t\.me/)([a-zA-Z][a-zA-Z0-9_]{3,31})/?", dest)
            if handle:
                data["destination"] = f"https://t.me/{handle.group(1)}"
            else:
                self.add_error("destination", "Введите @имя или ссылку https://t.me/имя.")
        elif channel == "email":
            try:
                validate_email(dest)
            except ValidationError:
                self.add_error("destination", "Введите действительный адрес электронной почты.")
        elif channel == "form":
            try:
                web_url(dest)
                if urlparse(dest).username is not None:
                    raise ValidationError("Недопустимые данные.")
            except ValidationError:
                self.add_error("destination", "Укажите полный адрес формы с https:// или http://.")
        return data


class ExtensionForm(forms.Form):
    original_deadline = forms.DateField(required=False, widget=forms.HiddenInput)
    deadline = forms.DateField(
        label="Новая дата окончания", widget=forms.DateInput(format="%Y-%m-%d", attrs={"type": "date"})
    )

    def __init__(self, *args, previous: date, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.previous = previous
        self.initial["original_deadline"] = previous

    def clean_deadline(self) -> date:
        value = self.cleaned_data["deadline"]
        original = self.cleaned_data.get("original_deadline")
        if original and original < self.previous == value and value >= timezone.localdate():
            return value
        if value <= self.previous or value < timezone.localdate():
            raise ValidationError("Укажите будущую дату позднее прежнего срока.")
        return value
