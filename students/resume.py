from __future__ import annotations

import json
import re
from uuid import UUID

from django.core.exceptions import ValidationError
from django.db import transaction
from django.http import HttpRequest, JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from skills.models import Skill, SkillAlias
from skills.services import resolve_skill, validate_label

from .forms import EntryForm
from .models import PortfolioEntry, StudentProfile
from .views import student_required

CONTACT_URLS = {
    "github": re.compile(r"https://github\.com/[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?/?", re.I | re.ASCII),
    "linkedin": re.compile(r"https://(?:www\.)?linkedin\.com/in/[\w.%~-]+/?", re.I),
    "telegram": re.compile(r"https://t\.me/[a-z][a-z0-9_]{0,31}/?", re.I | re.ASCII),
}
CONTACT_FIELDS = (*CONTACT_URLS, "phone", "contact_email")
MAX_SKILLS = 100
MAX_BODY = 131072


@never_cache
@student_required
@require_GET
def dictionary(request: HttpRequest) -> JsonResponse:
    rows = {
        pk: [name, *([localized] if localized else [])]
        for pk, name, localized in Skill.objects.values_list("pk", "name", "localized_name")
    }
    for skill_id, label in SkillAlias.objects.values_list("skill_id", "name"):
        if skill_id in rows:
            rows[skill_id].append(label)
    return JsonResponse(
        list(rows.values()), safe=False, json_dumps_params={"ensure_ascii": False, "separators": (",", ":")}
    )


def _skill_labels(skills: object) -> list[str]:
    if not isinstance(skills, list) or len(skills) > MAX_SKILLS:
        raise ValidationError("Выберите не более 100 навыков.")
    if not all(isinstance(label, str) for label in skills):
        raise ValidationError("Передайте названия выбранных навыков.")
    return [validate_label(label) for label in skills]


def _validate_selection(payload: object) -> tuple[list[str], dict[str, str]]:
    if not isinstance(payload, dict) or payload.keys() - {"skills", "contacts"}:
        raise ValidationError("Передайте только выбранные навыки и контакты.")
    labels = _skill_labels(payload.get("skills", []))
    contacts = payload.get("contacts", {})
    if not isinstance(contacts, dict) or contacts.keys() - set(CONTACT_FIELDS):
        raise ValidationError("Выберите поддерживаемый контакт из резюме.")
    for field, value in contacts.items():
        if not isinstance(value, str) or not value.strip():
            raise ValidationError("Выберите непустое значение контакта.")
        if field in ("phone", "contact_email"):
            contacts[field] = StudentProfile._meta.get_field(field).clean(value.strip(), None)
        elif len(value) > 500 or not CONTACT_URLS[field].fullmatch(value):
            raise ValidationError(f"Проверьте ссылку на профиль {field}.")
    if "github" in contacts:
        contacts["github"] = contacts["github"].rstrip("/")
    if not labels and not contacts:
        raise ValidationError("Выберите хотя бы один навык или контакт.")
    return labels, contacts


@transaction.atomic
def _add_selection(user, labels: list[str], contacts: dict[str, str]) -> dict[str, list[str]]:
    profile = StudentProfile.objects.select_for_update().get(user=user)
    existing = set(profile.all_skills().order_by().values_list("pk", flat=True))
    additions = []
    result: dict[str, list[str]] = {
        "added_skills": [],
        "skipped_skills": [],
        "added_contacts": [],
        "skipped_contacts": [],
    }
    for label in labels:
        skill = resolve_skill(label)
        if skill.pk in existing:
            result["skipped_skills"].append(str(skill))
        else:
            existing.add(skill.pk)
            additions.append(skill)
            result["added_skills"].append(str(skill))
    if additions:
        if profile.skills.count() + len(additions) > MAX_SKILLS:
            raise ValidationError("В профиле можно указать до 100 навыков вручную. Выберите меньше навыков.")
        profile.skills.add(*additions)
    for field, value in contacts.items():
        if getattr(profile, field):
            result["skipped_contacts"].append(field)
        else:
            setattr(profile, field, value)
            result["added_contacts"].append(field)
    if result["added_contacts"]:
        profile.save(update_fields=result["added_contacts"])
    return result


@never_cache
@student_required
@require_http_methods(["GET", "POST"])
def import_selection(request: HttpRequest) -> JsonResponse:
    try:
        if request.method == "GET":
            profile = StudentProfile.objects.get(user=request.user)
            skills = profile.all_skills().order_by().values_list("name", "localized_name")
            return JsonResponse(
                {
                    "bio": profile.bio,
                    "skills": sorted({label for names in skills for label in names if label}),
                    "contacts": {field: getattr(profile, field) for field in CONTACT_FIELDS},
                }
            )
        if request.content_type != "application/json":
            return JsonResponse({"error": "Передайте выбранные данные в формате JSON."}, status=415)
        if int(request.META.get("CONTENT_LENGTH") or 0) > MAX_BODY or len(request.body) > MAX_BODY:
            return JsonResponse({"error": "Выберите меньше данных для импорта."}, status=413)
        labels, contacts = _validate_selection(json.loads(request.body))
        return JsonResponse(_add_selection(request.user, labels, contacts))
    except StudentProfile.DoesNotExist:
        return JsonResponse({"error": "Сначала заполните основные данные профиля."}, status=404)
    except ValidationError as error:
        return JsonResponse({"error": " ".join(error.messages)}, status=400)
    except (ValueError, RecursionError):
        return JsonResponse({"error": "Проверьте формат переданных данных."}, status=400)


@transaction.atomic
def _add_entry(user, payload: object) -> dict:
    if not isinstance(payload, dict) or payload.keys() != {"request_id", "entry"}:
        raise ValidationError("Передайте одну проверенную запись.")
    try:
        key = UUID(str(payload["request_id"]))
    except ValueError:
        raise ValidationError("Откройте запись из резюме ещё раз.") from None
    reviewed = payload["entry"]
    if not isinstance(reviewed, dict) or reviewed.get("kind") not in PortfolioEntry.Kind.values:
        raise ValidationError("Выберите проект или сертификат.")
    kind = reviewed["kind"]
    text_fields = {
        "title", "description", "status", "issuer", "external_url", "started_on", "ended_on", "issued_on", "expires_on"
    }
    if reviewed.keys() - text_fields - {"kind", "skills"}:
        raise ValidationError("Передайте только поля проверенной записи.")
    profile = StudentProfile.objects.select_for_update().get(user=user)
    existing = profile.entries.filter(submission_key=key).first()
    if existing:
        if existing.kind != kind:
            raise ValidationError("Этот запрос уже использован для другой записи.")
        return {"id": existing.pk, "kind": kind, "created": False}
    data = {}
    for field in text_fields:
        value = reviewed.get(field)
        if value is not None and not isinstance(value, str):
            raise ValidationError({field: "Проверьте значение поля."})
        data[field] = (value or "").strip()
    if data["external_url"] and not re.fullmatch(
        r"https?://[^/\s@?#\\]+(?:[/?#][^\s\\]*)?", data["external_url"], re.I
    ):
        raise ValidationError({"external_url": "Введите ссылку с http или https."})
    try:
        data["skills"] = [resolve_skill(label).pk for label in _skill_labels(reviewed.get("skills", []))]
    except ValidationError as error:
        raise ValidationError({"skills": error.messages}) from error
    entry = PortfolioEntry(profile=profile, kind=kind, submission_key=key)
    form = EntryForm(data, kind=kind, instance=entry)
    if not form.is_valid():
        raise ValidationError(dict(form.errors))
    form.save()
    return {"id": entry.pk, "kind": kind, "created": True}


@never_cache
@student_required
@require_POST
def import_entry(request: HttpRequest) -> JsonResponse:
    if request.content_type != "application/json":
        return JsonResponse({"error": "Передайте запись в формате JSON."}, status=415)
    try:
        if int(request.META.get("CONTENT_LENGTH") or 0) > MAX_BODY or len(request.body) > MAX_BODY:
            return JsonResponse({"error": "Сократите текст записи."}, status=413)
        return JsonResponse(_add_entry(request.user, json.loads(request.body)))
    except StudentProfile.DoesNotExist:
        return JsonResponse({"error": "Сначала заполните основные данные профиля."}, status=404)
    except ValidationError as error:
        return JsonResponse(
            {"error": " ".join(error.messages), "errors": getattr(error, "message_dict", {})},
            status=400,
        )
    except (ValueError, RecursionError):
        return JsonResponse({"error": "Проверьте формат переданных данных."}, status=400)


@never_cache
@student_required
@require_POST
@transaction.atomic
def import_about(request: HttpRequest) -> JsonResponse:
    if request.content_type != "application/json":
        return JsonResponse({"error": "Передайте описание в формате JSON."}, status=415)
    if len(request.body) > MAX_BODY:
        return JsonResponse({"error": "Сократите текст описания."}, status=413)
    try:
        data = json.loads(request.body)
    except (ValueError, RecursionError):
        data = None
    if (
        not isinstance(data, dict)
        or data.keys() != {"bio", "expected"}
        or not all(isinstance(v, str) for v in data.values())
    ):
        return JsonResponse({"error": "Передайте проверенное описание и его исходную версию."}, status=400)
    bio = data["bio"].strip()
    if not 1 <= len(bio) <= 300 or len(data["expected"]) > 300:
        return JsonResponse({"error": "Введите описание длиной от 1 до 300 символов."}, status=400)
    profile = StudentProfile.objects.select_for_update().filter(user=request.user).first()
    if profile is None:
        return JsonResponse({"error": "Сначала заполните основные данные профиля."}, status=404)
    if profile.bio != bio:
        if profile.bio != data["expected"]:
            return JsonResponse(
                {
                    "error": "Описание в профиле изменилось. Сверьте текст и подтвердите замену.",
                    "current": profile.bio,
                },
                status=409,
            )
        profile.bio = bio
        profile.save(update_fields=["bio"])
    return JsonResponse({"kind": "about", "bio": bio})
