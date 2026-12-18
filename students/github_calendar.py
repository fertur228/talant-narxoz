"""Read the contribution calendar that GitHub makes visible to signed-out visitors."""

from __future__ import annotations

import re
from datetime import date
from html.parser import HTMLParser
from http.client import HTTPException, HTTPSConnection
from typing import TypedDict
from urllib.parse import urlsplit


class CalendarUnavailable(Exception):
    """GitHub did not supply a complete, readable calendar."""


class AccountNotFound(CalendarUnavailable):
    """GitHub has no public calendar endpoint for this login."""


class ContributionDay(TypedDict):
    date: str
    count: int
    level: int


# Regular usernames and enterprise-managed username_shortcode, both at most 39 characters.
LOGIN = re.compile(r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]+)?")
LABEL = re.compile(
    r"(No|[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+) contributions? on ([A-Za-z]+) ([0-9]{1,2})(?:st|nd|rd|th)\."
)
MONTHS = "January February March April May June July August September October November December".split()
MAX_BYTES = 1024 * 1024
TIMEOUT_SECONDS = 5


def valid_login(value: str) -> bool:
    return 0 < len(value) <= 39 and LOGIN.fullmatch(value) is not None


def github_login(value: str) -> str | None:
    """Extract a login from a profile URL. Query strings and fragments stay local."""
    if not value:
        return None
    try:
        parts = urlsplit(value.strip())
        if parts.scheme not in ("https", "http") or parts.netloc.lower() not in (
            "github.com",
            "www.github.com",
        ):
            return None
    except ValueError:
        return None
    login = parts.path.removeprefix("/").removesuffix("/")
    return login if valid_login(login) else None


class _CalendarParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.bounds: tuple[date, date] | None = None
        self.cells: dict[str, tuple[date, int]] = {}
        self.labels: dict[str, str] = {}
        self.tooltip: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        fields = {key: value for key, value in attrs if value is not None}
        classes = fields.get("class", "").split()
        if tag == "div" and "js-calendar-graph" in classes:
            if self.bounds:
                raise CalendarUnavailable("Неоднозначный период календаря.")
            self.bounds = (
                date.fromisoformat(fields["data-from"].split(" ", 1)[0]),
                date.fromisoformat(fields["data-to"].split(" ", 1)[0]),
            )
        elif tag == "td" and "ContributionCalendar-day" in classes:
            key = fields["id"]
            if key in self.cells or fields["data-level"] not in ("0", "1", "2", "3", "4"):
                raise CalendarUnavailable("Неожиданный формат ячеек календаря.")
            self.cells[key] = (date.fromisoformat(fields["data-date"]), int(fields["data-level"]))
        elif tag == "tool-tip" and fields.get("for", "").startswith("contribution-day-"):
            key = fields["for"]
            if key in self.labels or self.tooltip is not None:
                raise CalendarUnavailable("Неоднозначные подписи календаря.")
            self.tooltip = key
            self.labels[key] = ""

    def handle_data(self, data: str) -> None:
        if self.tooltip:
            self.labels[self.tooltip] += data

    def handle_endtag(self, tag: str) -> None:
        if tag == "tool-tip":
            self.tooltip = None

    def days(self) -> list[ContributionDay]:
        if not self.bounds or self.tooltip or self.cells.keys() != self.labels.keys():
            raise CalendarUnavailable("GitHub вернул неполный календарь.")
        first, last = self.bounds
        span = (last - first).days + 1
        dates = {day for day, _ in self.cells.values()}
        if (
            not 365 <= span <= 372
            or len(dates) != span
            or len(self.cells) != span
            or min(dates) != first
            or max(dates) != last
        ):
            raise CalendarUnavailable("Даты календаря не совпадают с годовым периодом.")
        days: list[ContributionDay] = []
        for key, (day, level) in self.cells.items():
            label = LABEL.fullmatch(" ".join(self.labels[key].split()))
            if not label or label[2] != MONTHS[day.month - 1] or int(label[3]) != day.day:
                raise CalendarUnavailable("Не удалось прочитать подпись дня.")
            count = 0 if label[1] == "No" else int(label[1].replace(",", ""))
            if (count == 0) != (level == 0):
                raise CalendarUnavailable("Количество и уровень активности расходятся.")
            days.append({"date": day.isoformat(), "count": count, "level": level})
        return sorted(days, key=lambda item: item["date"])


def parse_calendar(markup: str) -> list[ContributionDay]:
    parser = _CalendarParser()
    try:
        parser.feed(markup)
        parser.close()
        return parser.days()
    except (KeyError, ValueError, AssertionError) as error:
        raise CalendarUnavailable("GitHub изменил формат календаря.") from error


def fetch_calendar(login: str) -> list[ContributionDay]:
    if not valid_login(login):
        raise AccountNotFound("Некорректное имя пользователя GitHub.")
    # Use a direct TLS connection to a fixed host. Redirects, cookies and ambient proxies
    # are not part of the public contribution endpoint's contract.
    connection = HTTPSConnection("github.com", timeout=TIMEOUT_SECONDS)
    try:
        connection.request(
            "GET",
            f"/users/{login}/contributions",
            headers={"Accept": "text/html", "Accept-Language": "en", "User-Agent": "Talant-Narxoz/1.0"},
        )
        with connection.getresponse() as response:
            if response.status in (404, 410):
                raise AccountNotFound("Публичный аккаунт GitHub не найден.")
            if response.status != 200 or response.headers.get_content_type() != "text/html":
                raise CalendarUnavailable("GitHub не предоставил календарь.")
            markup = response.read(MAX_BYTES + 1)
            if len(markup) > MAX_BYTES:
                raise CalendarUnavailable("Ответ GitHub слишком велик.")
            return parse_calendar(markup.decode("utf-8"))
    except (OSError, HTTPException, UnicodeError) as error:
        raise CalendarUnavailable("Не удалось получить календарь GitHub.") from error
    finally:
        connection.close()
