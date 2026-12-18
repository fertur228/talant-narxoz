"""Cache only anonymous GitHub data. Portfolio grants are evaluated on each request."""

from typing import Literal, TypedDict

from django.core.cache import cache
from django.utils import timezone

from .github_calendar import AccountNotFound, CalendarUnavailable, ContributionDay, fetch_calendar

FRESH_SECONDS = 60 * 60
STALE_SECONDS = 7 * 24 * 60 * 60
RETRY_SECONDS = 60


class Activity(TypedDict):
    state: Literal["ready", "not_found", "unavailable"]
    days: list[ContributionDay]
    updated_at: str | None
    stale: bool


def read_activity(login: str) -> Activity:
    key = f"github:calendar:v1:{login.lower()}"
    result = cache.get(key)
    if result is not None:
        return result

    last_success = key + ":last-success"
    try:
        days = fetch_calendar(login)
    except AccountNotFound:
        cache.delete(last_success)
        result = Activity(state="not_found", days=[], updated_at=None, stale=False)
    except CalendarUnavailable:
        previous = cache.get(last_success)
        if previous is None:
            result = Activity(state="unavailable", days=[], updated_at=None, stale=False)
        else:
            result = previous.copy()
            result["stale"] = True
    else:
        result = Activity(state="ready", days=days, updated_at=timezone.now().isoformat(), stale=False)
        cache.set(last_success, result, STALE_SECONDS)
        cache.set(key, result, FRESH_SECONDS)
        return result

    cache.set(key, result, RETRY_SECONDS)
    return result
