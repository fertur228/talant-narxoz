from __future__ import annotations

from datetime import date, timedelta
from email.message import Message
from unittest import TestCase
from unittest.mock import MagicMock, patch

from .github_calendar import (
    MAX_BYTES,
    MONTHS,
    AccountNotFound,
    CalendarUnavailable,
    fetch_calendar,
    github_login,
    parse_calendar,
)


def calendar_markup() -> str:
    first = date(2025, 1, 1)
    cells = []
    tips = []
    for i in range(365):
        day = first + timedelta(days=i)
        key = f"contribution-day-component-{i}"
        level = i % 5
        text = (
            "No contributions",
            "1 contribution",
            "15 contributions",
            "123 contributions",
            "1,230 contributions",
        )[level]
        cells.append(
            f'<td class="ContributionCalendar-day" data-date="{day}" id="{key}" data-level="{level}"></td>'
        )
        suffix = "th" if 11 <= day.day <= 13 else {1: "st", 2: "nd", 3: "rd"}.get(day.day % 10, "th")
        tips.append(f'<tool-tip for="{key}">{text} on {MONTHS[day.month - 1]} {day.day}{suffix}.</tool-tip>')
    # The real grid is in weekday order. Connecting adjacent nodes or array indices is incorrect.
    return (
        '<div class="js-calendar-graph" data-from="2025-01-01 00:00:00 UTC" data-to="2025-12-31 23:59:59 UTC">'
        + "".join(reversed(cells))
        + "".join(tips)
        + "</div>"
    )


class GithubURLTests(TestCase):
    def test_extract_login_from_profile(self) -> None:
        for url, expected in [
            ("https://github.com/Octo-Cat/", "Octo-Cat"),
            ("http://www.GitHub.COM/octocat?tab=repositories#top", "octocat"),
            ("https://github.com/managed_org", "managed_org"),
            ("https://github.com/3", "3"),
        ]:
            with self.subTest(url=url):
                self.assertEqual(github_login(url), expected)

    def test_reject_non_profile_urls(self) -> None:
        for url in [
            "",
            "//github.com/user",
            "https://github.com/",
            "https://github.com/user/repo",
            "https://github.com.example.org/user",
            "https://github.com@other.example/user",
            "https://other@github.com/user",
            "file://github.com/user",
            "https://github.com:9000/user",
            "https://github.com/%2f",
            "https://github.com/-user",
            "https://github.com/a--b",
            "https://github.com/" + "a" * 40,
        ]:
            with self.subTest(url=url):
                self.assertIsNone(github_login(url))

    def test_raw_login_validated_before_connection(self) -> None:
        with patch("students.github_calendar.HTTPSConnection") as client:
            with self.assertRaises(AccountNotFound):
                fetch_calendar("https://example.org/foo")
            client.assert_not_called()


class CalendarParsingTests(TestCase):
    def test_dates_counts_levels_and_order(self) -> None:
        days = parse_calendar(calendar_markup())
        self.assertEqual(len(days), 365)
        self.assertEqual(days[0], {"date": "2025-01-01", "level": 0, "count": 0})
        self.assertEqual(days[1], {"date": "2025-01-02", "level": 1, "count": 1})
        self.assertEqual(days[-1], {"date": "2025-12-31", "level": 4, "count": 1230})

    def test_incomplete_or_ambiguous_data_never_becomes_zero_activity(self) -> None:
        original = calendar_markup()
        for invalid in [
            "<html>Service unavailable</html>",
            original.replace('data-date="2025-12-31"', 'data-date="2025-02-30"'),
            original.replace('data-date="2025-01-02"', 'data-date="2025-01-03"'),
            original.replace('class="ContributionCalendar-day"', 'class="missing"', 1),
            original.replace('<tool-tip for="contribution-day-component-8">', '<tool-tip for="missing">'),
            original.replace('for="contribution-day-component-8"', 'for="contribution-day-component-9"'),
            original.replace('data-level="4"', 'data-level="8"', 1),
            original.replace("1 contribution on January 2nd.", "1 contribution on January 20th."),
            original.replace("1 contribution on January 2nd.", "No contributions on January 2nd."),
            original.replace("1,230 contributions", "Private activity", 1),
            original.replace("2025-01-01 00:00:00 UTC", "2025-01-02 00:00:00 UTC"),
        ]:
            with self.subTest(representation=invalid[:50]), self.assertRaises(CalendarUnavailable):
                parse_calendar(invalid)


class GithubTransportTests(TestCase):
    def response(self, status: int, body: bytes = b"", content_type: str = "text/html") -> MagicMock:
        response = MagicMock()
        response.__enter__.return_value = response
        response.status = status
        response.headers = Message()
        response.headers["Content-Type"] = content_type
        response.read.return_value = body
        return response

    def test_uses_fixed_origin_finite_timeout_and_bounded_response(self) -> None:
        with patch("students.github_calendar.HTTPSConnection") as client:
            connection = client.return_value
            resp = self.response(200, calendar_markup().encode())
            connection.getresponse.return_value = resp
            self.assertEqual(len(fetch_calendar("Octo-Cat")), 365)
            self.assertEqual(client.call_args.args, ("github.com",))
            self.assertGreater(client.call_args.kwargs["timeout"], 0)
            self.assertEqual(connection.request.call_args.args, ("GET", "/users/Octo-Cat/contributions"))
            resp.read.assert_called_once_with(MAX_BYTES + 1)
            connection.close.assert_called_once()

    def test_redirects_and_error_responses(self) -> None:
        for status in [301, 302, 307, 401, 403, 404, 410, 429, 500]:
            with self.subTest(status=status), patch("students.github_calendar.HTTPSConnection") as client:
                resp = self.response(status)
                resp.headers["Location"] = "https://example.org/moved"
                connection = client.return_value
                connection.getresponse.return_value = resp
                with self.assertRaises(CalendarUnavailable) as caught:
                    fetch_calendar("example")
                self.assertEqual(isinstance(caught.exception, AccountNotFound), status in (404, 410))
                connection.request.assert_called_once()
                resp.read.assert_not_called()
                connection.close.assert_called_once()

    def test_transport_or_payload_failure(self) -> None:
        for response in [
            self.response(200, b"payload", "application/json"),
            self.response(200, b"\xff"),
            self.response(200, b"X" * (MAX_BYTES + 1)),
            TimeoutError("Timeout"),
        ]:
            with (
                self.subTest(response=type(response)),
                patch("students.github_calendar.HTTPSConnection") as client,
            ):
                connection = client.return_value
                if isinstance(response, TimeoutError):
                    connection.getresponse.side_effect = response
                else:
                    connection.getresponse.return_value = response
                with self.assertRaises(CalendarUnavailable):
                    fetch_calendar("example")
                connection.close.assert_called_once()
