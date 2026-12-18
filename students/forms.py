from __future__ import annotations

import json
import warnings
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

from django import forms
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import UploadedFile
from django.utils.crypto import salted_hmac
from django.utils.dates import MONTHS
from django.utils.text import capfirst
from django.utils.timezone import localdate
from PIL import Image
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from skills.forms import SkillMultipleChoiceField

from .github_calendar import github_login
from .models import Course, PortfolioEntry, Specialty, StudentProfile


def validate_upload(file: UploadedFile, *, image_only: bool = False) -> UploadedFile:
    if file.size > 10 * 1024 * 1024:
        raise ValidationError("Размер файла должен быть не больше 10 МБ.")
    extension = Path(file.name).suffix.lower()
    if extension == ".pdf" and not image_only:
        try:
            reader = PdfReader(file, strict=True)
            if "/Root" not in reader.trailer:
                raise ValueError("Missing document catalog")
            if not reader.is_encrypted and reader.root_object["/Pages"]["/Type"] != "/Pages":
                raise ValueError("Invalid page tree")
        except (PyPdfError, ValueError, TypeError, OSError, KeyError, IndexError, RecursionError) as error:
            raise ValidationError("Не удалось прочитать PDF. Проверьте файл.") from error
        finally:
            file.seek(0)
        return file
    formats = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".webp": "WEBP"}
    if extension not in formats:
        allowed = "JPEG, PNG или WebP" if image_only else "JPEG, PNG, WebP или PDF"
        raise ValidationError(f"Выберите файл в формате {allowed}.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(file) as image:
                if image.format != formats[extension]:
                    raise ValidationError("Формат изображения не совпадает с расширением.")
                image.verify()
    except (
        OSError,
        ValueError,
        SyntaxError,
        Image.DecompressionBombWarning,
        Image.DecompressionBombError,
    ) as exc:
        raise ValidationError("Не удалось прочитать изображение. Выберите другой файл.") from exc
    finally:
        file.seek(0)
    return file


def guard_editor_revision(form: forms.ModelForm, kind: str, identity: Any, message: str) -> None:
    """Compare the rendered editor with the instance locked for this submission."""
    values = {
        name: form.fields[name].prepare_value(form.initial.get(name))
        for name in form.Meta.fields
        if name in form.fields
    }
    values["skills"] = sorted(str(pk) for pk in (values["skills"] or []))
    revision = salted_hmac(
        f"students.{kind}-editor", json.dumps([identity, values], default=str, sort_keys=True)
    ).hexdigest()
    key = f"{kind}_revision"
    form.fields[key] = forms.CharField(required=False, widget=forms.HiddenInput, initial=revision)
    # Forms opened before this version do not have a revision.
    if form.is_bound and key in form.data and form.data[key] != revision:
        form.add_error(None, message)


class ProfileForm(forms.ModelForm):
    skills = SkillMultipleChoiceField(required=False, label="Навыки")
    course = forms.ModelChoiceField(
        queryset=Course.objects.all(), label="Курс", widget=forms.RadioSelect, empty_label=None
    )
    specialty = forms.ModelChoiceField(
        queryset=Specialty.digital_school_programs(),
        label="Специальность",
        empty_label="Не указана",
        required=False,
    )
    search_status = forms.ChoiceField(
        choices=StudentProfile.Status.choices, widget=forms.RadioSelect, label="Статус поиска", required=False
    )
    bio = forms.CharField(
        label="Короткое описание",
        max_length=300,
        required=False,
        widget=forms.Textarea(attrs={"rows": 3, "aria-describedby": "bio-count"}),
    )
    remove_photo = forms.BooleanField(label="Удалить текущее фото", required=False)

    class Meta:
        model = StudentProfile
        fields = [
            "full_name",
            "course",
            "faculty",
            "specialty",
            "bio",
            "photo",
            "avatar_frame",
            "skills",
            "linkedin",
            "telegram",
            "github",
            "phone",
            "contact_email",
            "search_status",
            "open_projects",
        ]
        widgets = {
            "photo": forms.FileInput(attrs={"accept": "image/jpeg,image/png,image/webp"}),
            "full_name": forms.TextInput(attrs={"autocomplete": "name"}),
            "phone": forms.TextInput(
                attrs={"type": "tel", "autocomplete": "tel", "placeholder": "+7 700 123 45 67"}
            ),
            "contact_email": forms.EmailInput(
                attrs={"autocomplete": "email", "placeholder": "name@example.com"}
            ),
        }
        help_texts = {
            "photo": "JPEG, PNG или WebP до 10 МБ.",
            "avatar_frame": "Рамка связана со статусом поиска. Можно оставить аватар без рамки.",
            "github": "После сохранения в портфолио появится календарь активности из вашего профиля GitHub.",
            "contact_email": "Укажите адрес, по которому с вами можно связаться. Он будет виден читателям профиля.",
        }

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.fields["avatar_frame"].required = False
        # Forms already open before the upgrade omit both fields. Preserve the saved values on submit.
        if self.is_bound:
            for field in ("specialty", "avatar_frame"):
                key = self.add_prefix(field)
                if key not in self.data:
                    self.data = self.data.copy()
                    self.data[key] = self.initial.get(field) or ""
        if not self.instance.photo:
            del self.fields["remove_photo"]
        self.order_fields(
            [
                "full_name",
                "course",
                "faculty",
                "specialty",
                "bio",
                "photo",
                "avatar_frame",
                "remove_photo",
                "skills",
                "linkedin",
                "telegram",
                "github",
                "phone",
                "contact_email",
                "search_status",
                "open_projects",
            ]
        )
        for name, placeholder in {
            "linkedin": "https://www.linkedin.com/in/…",
            "telegram": "https://t.me/…",
            "github": "https://github.com/…",
        }.items():
            self.fields[name].widget.attrs["placeholder"] = placeholder

    @property
    def frame_label(self) -> str:
        return dict(StudentProfile.AvatarFrame.choices).get(self["avatar_frame"].value(), "")

    def guard_against_stale_profile(self) -> None:
        """An older full editor must not undo an import or a card edit in another tab."""
        guard_editor_revision(
            self,
            "profile",
            self.instance.user_id,
            "Профиль изменился в другой вкладке. Откройте форму заново, чтобы увидеть сохранённые изменения.",
        )

    def clean_avatar_frame(self) -> str:
        return self.cleaned_data["avatar_frame"] or StudentProfile.AvatarFrame.NONE

    def clean_github(self) -> str:
        value = self.cleaned_data["github"]
        if not value or value == self.instance.github:
            return value
        login = github_login(value)
        if not login:
            raise ValidationError("Укажите ссылку на профиль в формате https://github.com/username.")
        return f"https://github.com/{login}"

    def clean(self) -> dict[str, Any]:
        data = super().clean()
        # A profile form opened before these fields were added can still be submitted.
        for field in ("phone", "contact_email"):
            if field in self.fields and self.add_prefix(field) not in self.data:
                data[field] = self.initial.get(field, "")
        specialty = data.get("specialty")
        if specialty and data.get("faculty") and specialty.faculty_id != data["faculty"].pk:
            self.add_error("specialty", "Выберите специальность вашего факультета.")
        if "search_status" in data:
            supplied_status = data["search_status"]
            status = supplied_status or self.instance.search_status
            frame = data.get("avatar_frame")
            if frame and frame != StudentProfile.AvatarFrame.NONE:
                # Explicit status wins for legacy conflicting payloads, including on retries.
                if not supplied_status:
                    status = (
                        StudentProfile.Status.NONE if frame == StudentProfile.AvatarFrame.WORKING else frame
                    )
                else:
                    data["avatar_frame"] = (
                        StudentProfile.AvatarFrame.WORKING if status == StudentProfile.Status.NONE else status
                    )
            data["search_status"] = status
        photo = self.files.get("photo") if "photo" in self.fields else None
        if photo:
            try:
                validate_upload(photo, image_only=True)
            except ValidationError as error:
                self.add_error("photo", error)
        if data.get("remove_photo"):
            if photo:
                self.add_error("remove_photo", "Выберите замену или удаление фото.")
            else:
                data["photo"] = False
        for field, host in {"linkedin": "linkedin.com", "telegram": "t.me"}.items():
            if data.get(field):
                parts = urlsplit(data[field])
                if (
                    parts.scheme not in ("https", "http")
                    or parts.hostname not in (host, "www." + host)
                    or parts.username
                    or parts.password
                    or not parts.path.strip("/")
                ):
                    self.add_error(field, f"Введите ссылку на профиль на {host}.")
        return data


class SharingForm(forms.Form):
    enabled = forms.BooleanField(label="Разрешить просмотр по ссылке", required=False)


class ProfileSectionForm(ProfileForm):
    sections = {
        "about": ("О себе", ("bio",)),
        "contacts": ("Контакты", ("linkedin", "telegram", "github", "phone", "contact_email")),
        "github": ("Активность на GitHub", ("github",)),
        "skills": ("Навыки", ("skills",)),
    }

    def __init__(self, *args, section: str, **kwargs):
        super().__init__(*args, **kwargs)
        allowed = self.sections[section][1]
        if self.is_bound and section in ("contacts", "github"):
            allowed = [name for name in allowed if self.add_prefix(name) in self.data]
        self.fields = {name: self.fields[name] for name in allowed}
        if "bio" in self.fields:
            self.fields["bio"].widget.attrs.pop("aria-describedby", None)

    def save_section(self) -> None:
        if "skills" in self.fields:
            self.instance.skills.set(self.cleaned_data["skills"])
        else:
            self.instance.save(update_fields=list(self.fields))


class MonthYearWidget(forms.MultiWidget):
    template_name = "students/month_year_widget.html"

    def __init__(self, attrs=None):
        months = [("", "Выбрать"), *((f"{n:02}", capfirst(label)) for n, label in MONTHS.items())]
        super().__init__({"month": forms.Select(choices=months), "year": forms.Select()}, attrs)

    def decompress(self, value):
        if isinstance(value, date):
            return [f"{value.month:02}", str(value.year)]
        year, _, rest = str(value or "").partition("-")
        return [rest[:2], year]

    def get_context(self, name, value, attrs):
        _, year = self.decompress(value)
        years = set(range(1900, localdate().year + 31))
        if year.isascii() and year.isdigit() and len(year) == 4 and int(year) > 0:
            years.add(int(year))
        self.widgets[1].choices = [
            ("", "Выбрать"),
            *((f"{n:04}", str(n)) for n in sorted(years, reverse=True)),
        ]
        return super().get_context(name, value, attrs)

    def value_from_datadict(self, data, files, name):
        if not super().value_omitted_from_data(data, files, name):
            month, year = super().value_from_datadict(data, files, name)
            return f"{year or ''}-{month or ''}" if month or year else ""
        # Older forms submit the complete date under a single field name.
        return data.get(name)

    def value_omitted_from_data(self, data, files, name):
        return name not in data and super().value_omitted_from_data(data, files, name)


class MonthYearField(forms.DateField):
    widget = MonthYearWidget
    input_formats = ("%Y-%m", "%Y-%m-%d")
    default_error_messages = {"invalid": "Выберите месяц и год или очистите оба поля."}

    def to_python(self, value):
        if isinstance(value, str) and value.count("-") == 1:
            year, month = value.split("-")
            if month and not year:
                raise ValidationError("Выберите год или очистите месяц.")
            if year and not month:
                raise ValidationError("Выберите месяц или очистите год.")
        return super().to_python(value)


class EntryForm(forms.ModelForm):
    status = forms.ChoiceField(
        choices=PortfolioEntry.Status.choices, widget=forms.RadioSelect, label="Статус проекта"
    )
    submission = forms.UUIDField(required=False, initial=uuid4, widget=forms.HiddenInput)
    skills = SkillMultipleChoiceField(required=False, label="Связанные навыки")
    remove_file = forms.BooleanField(label="Удалить загруженный файл", required=False)

    class Meta:
        model = PortfolioEntry
        fields = [
            "title",
            "description",
            "status",
            "started_on",
            "ended_on",
            "issuer",
            "issued_on",
            "expires_on",
            "skills",
            "file",
            "external_url",
        ]
        field_classes = dict.fromkeys(("started_on", "ended_on", "issued_on", "expires_on"), MonthYearField)
        widgets = {
            "description": forms.Textarea(attrs={"rows": 4}),
            "file": forms.FileInput(attrs={"accept": "image/jpeg,image/png,image/webp,application/pdf"}),
        }
        help_texts = {"file": "Один файл до 10 МБ (JPEG, PNG, WebP или PDF) либо одна внешняя ссылка."}

    def __init__(self, *args: Any, kind: str, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        if self.instance.pk:
            del self.fields["submission"]
        if kind == PortfolioEntry.Kind.PROJECT:
            del self.fields["issuer"], self.fields["issued_on"], self.fields["expires_on"]
            self.date_pair = ("started_on", "ended_on")
            if not self.instance.pk and not self.initial.get("status"):
                self.initial["status"] = PortfolioEntry.Status.ACTIVE
        else:
            del (
                self.fields["status"],
                self.fields["description"],
                self.fields["started_on"],
                self.fields["ended_on"],
            )
            self.date_pair = ("issued_on", "expires_on")
            self.fields["issuer"].required = True
        if not self.instance.file:
            del self.fields["remove_file"]
        if self.instance.pk:
            guard_editor_revision(
                self,
                "entry",
                self.instance.pk,
                "Запись изменилась в другой вкладке. Откройте её заново, чтобы увидеть сохранённые изменения.",
            )

    def clean(self) -> dict[str, Any]:
        data = super().clean()
        for name in self.date_pair:
            if name not in data:
                continue
            old_date = getattr(self.instance, name)
            raw = self[name].data
            if old_date and (raw is None or raw == old_date.isoformat()[:7]):
                data[name] = old_date
        first_name, last_name = self.date_pair
        first, last = data.get(first_name), data.get(last_name)
        if first and last and last.replace(day=1) < first.replace(day=1):
            message = (
                "Дата окончания не может быть раньше даты начала."
                if first_name == "started_on"
                else "Срок действия не может закончиться раньше даты выдачи."
            )
            self.add_error(last_name, message)
        if len(self.files.getlist("file")) > 1:
            self.add_error("file", "Можно загрузить только один файл.")
        upload = self.files.get("file")
        if upload:
            try:
                validate_upload(upload)
            except ValidationError as error:
                self.add_error("file", error)
        if data.get("remove_file"):
            if upload:
                self.add_error("remove_file", "Выберите замену или удаление файла.")
            else:
                data["file"] = False
        url = data.get("external_url")
        if url and urlsplit(url).scheme not in ("https", "http"):
            self.add_error("external_url", "Введите адрес с http или https.")
        if url and data.get("file"):
            self.add_error("external_url", "Можно указать один файл или одну ссылку. Удалите лишний ресурс.")
        return data
