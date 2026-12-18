from __future__ import annotations

from django.db import models
from django.db.models import Case, IntegerField, Q, Value, When


def clean_label(value: str) -> str:
    return " ".join(value.split())


def normalize(value: str) -> str:
    return clean_label(value).casefold()


class SkillQuerySet(models.QuerySet):
    def search(self, query: str) -> SkillQuerySet:
        key = normalize(query)
        if not key:
            return self.order_by("key")
        alias_ids = SkillAlias.objects.filter(key__contains=key).values("skill_id")
        return (
            self.filter(Q(key__contains=key) | Q(localized_key__contains=key) | Q(pk__in=alias_ids))
            .annotate(
                relevance=Case(
                    When(
                        Q(key=key)
                        | Q(localized_key=key)
                        | Q(pk__in=SkillAlias.objects.filter(key=key).values("skill_id")),
                        then=Value(0),
                    ),
                    When(Q(key__startswith=key) | Q(localized_key__startswith=key), then=Value(1)),
                    default=Value(2),
                    output_field=IntegerField(),
                )
            )
            .order_by("relevance", "key")
        )


class Skill(models.Model):
    name = models.CharField("Название", max_length=255)
    key = models.CharField(max_length=765, unique=True, editable=False)
    localized_name = models.CharField("Название на русском", max_length=255, blank=True)
    localized_key = models.CharField(max_length=765, editable=False, blank=True, db_index=True)

    objects = SkillQuerySet.as_manager()

    def save(self, *args, **kwargs) -> None:
        self.name = clean_label(self.name)
        self.key = normalize(self.name)
        self.localized_name = clean_label(self.localized_name)
        self.localized_key = normalize(self.localized_name)
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.localized_name or self.name


class SkillAlias(models.Model):
    skill = models.ForeignKey(Skill, related_name="aliases", on_delete=models.CASCADE)
    name = models.CharField(max_length=255)
    key = models.CharField(max_length=765, db_index=True, editable=False)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("skill", "key"), name="skill_alias_unique")]

    def save(self, *args, **kwargs) -> None:
        self.name = clean_label(self.name)
        self.key = normalize(self.name)
        super().save(*args, **kwargs)


class EscoConcept(models.Model):
    # More than one URI may refer to a single locally curated skill after a merge.
    uri = models.URLField(unique=True)
    original_label = models.CharField(max_length=255)
    skill = models.ForeignKey(Skill, related_name="esco_concepts", on_delete=models.PROTECT)
