from __future__ import annotations

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q

from .models import EscoConcept, Skill, SkillAlias, clean_label, normalize


def validate_label(value: str) -> str:
    label = clean_label(value)
    if not 1 <= len(label) <= 255:
        raise ValidationError("Введите название длиной от 1 до 255 символов.")
    return label


def exact_alias(key: str) -> Q:
    return Q(localized_key=key) | Q(aliases__key=key)


@transaction.atomic
def resolve_skill(value: str) -> Skill:
    label = validate_label(value)
    key = normalize(label)
    primary = Skill.objects.filter(key=key).first()
    if primary:
        return primary
    aliases = list(Skill.objects.filter(exact_alias(key)).distinct()[:2])
    if len(aliases) > 1:
        raise ValidationError("У нескольких навыков есть такое название. Выберите нужный из списка.")
    if aliases:
        return aliases[0]
    return Skill.objects.get_or_create(key=key, defaults={"name": label})[0]


@transaction.atomic
def merge_skills(source_id: int, target_id: int) -> Skill:
    if source_id == target_id:
        raise ValidationError("Для объединения выберите другой навык.")
    locked = Skill.objects.select_for_update().filter(pk__in=[source_id, target_id]).order_by("pk")
    skills = {skill.pk: skill for skill in locked}
    if len(skills) != 2:
        raise ValidationError("Запись уже изменилась. Обновите страницу.")
    source, target = skills[source_id], skills[target_id]
    # Each owner/field pair represents distinct provenance (manual, project, etc.).
    for relation in Skill._meta.related_objects:
        if relation.many_to_many:
            field = relation.field
            through = field.remote_field.through
            skill_fk = field.m2m_reverse_field_name() + "_id"
            owner_fk = field.m2m_field_name() + "_id"
            sources = through.objects.filter(**{skill_fk: source_id})
            targets = through.objects.filter(**{skill_fk: target_id})
            # Reassign existing rows to preserve their original attachment times.
            sources.exclude(**{owner_fk + "__in": targets.values(owner_fk)}).update(**{skill_fk: target_id})
            if hasattr(through, "added_at"):
                for owner_id, date in sources.exclude(added_at=None).values_list(owner_fk, "added_at"):
                    targets.filter(**{owner_fk: owner_id}).filter(
                        Q(added_at__isnull=True) | Q(added_at__lt=date)
                    ).update(added_at=date)
    for name in [source.name, source.localized_name, *source.aliases.values_list("name", flat=True)]:
        if name and normalize(name) != target.key:
            SkillAlias.objects.get_or_create(skill=target, key=normalize(name), defaults={"name": name})
    EscoConcept.objects.filter(skill=source).update(skill=target)
    source.delete()
    return target
