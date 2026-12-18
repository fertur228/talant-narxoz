from __future__ import annotations

from dataclasses import dataclass

from django.db.models import QuerySet
from django.http import Http404, QueryDict
from django.urls import reverse

from .models import PortfolioEntry, StudentProfile


@dataclass(frozen=True)
class Collection:
    title: str
    all_label: str
    empty: str
    add_label: str
    kind: str = ""

    def records(self, person: StudentProfile) -> QuerySet:
        return person.recent_entries(self.kind) if self.kind else person.all_skills()


COLLECTIONS = {
    "projects": Collection(
        "Проекты",
        "Показать все проекты",
        "Проектов пока нет.",
        "Добавить проект",
        PortfolioEntry.Kind.PROJECT,
    ),
    "certificates": Collection(
        "Сертификаты",
        "Показать все сертификаты",
        "Сертификатов пока нет.",
        "Добавить сертификат",
        PortfolioEntry.Kind.CERTIFICATE,
    ),
    "skills": Collection("Навыки", "Показать все навыки", "Навыки пока не указаны.", "Редактировать навыки"),
}


def collection_context(
    person: StudentProfile, *, owner: bool, token: str, catalog_query: str | None, section: str
) -> dict:
    if token:
        route, args = "shared", [token]
    elif owner:
        route, args = "profile", []
    else:
        route, args = "detail", [person.pk]
    query = QueryDict(catalog_query or "")
    names = [section] if section else COLLECTIONS
    context = {}
    for slug in names:
        if slug not in COLLECTIONS:
            raise Http404
        definition = COLLECTIONS[slug]
        records = definition.records(person)
        if section:
            items = list(records)
            count = len(items)
        else:
            count = records.count()
            items = list(records[:1]) if count else []
        item = {
            "slug": slug,
            "definition": definition,
            "items": items,
            "count": count,
            "url": reverse("students:" + route + "_collection", args=[*args, slug], query=query),
        }
        if section:
            return {
                "section": item,
                "portfolio_url": reverse("students:" + route, args=args, query=query, fragment=slug),
            }
        context[slug] = item
    return context
