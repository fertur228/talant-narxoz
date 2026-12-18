"""HTTP-level checks for the contribution calendar, including previously cached data."""

from __future__ import annotations

from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.http import HttpResponse
from django.test import Client, TestCase, override_settings
from django.urls import reverse

from .models import Course, Faculty, StudentProfile


@override_settings(
    CACHES={
        "default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "calendar-tests"}
    }
)
class GithubActivityAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls) -> None:
        create_user = get_user_model().objects.create_user
        cls.student = create_user("calendar-owner@narxoz.kz", role="student")
        cls.classmate = create_user("classmate@narxoz.kz", role="student")
        cls.staff = create_user("calendar-staff@narxoz.kz", role="university")
        cls.representative = create_user("calendar-company@example.org", role="company")
        cls.profile = StudentProfile.objects.create(
            user=cls.student,
            full_name="Алия Кадырова",
            course=Course.objects.get(number=2),
            faculty=Faculty.objects.get(name="ШЦТ"),
            github="https://github.com/aliya-student",
        )

    def setUp(self) -> None:
        cache.clear()
        self.addCleanup(cache.clear)
        self.provider = self.enterContext(patch("students.github_activity.fetch_calendar", autospec=True))
        self.provider.return_value = [{"date": "2026-05-08", "count": 9, "level": 3}]
        self.owner = Client()
        self.owner.force_login(self.student)
        self.private_url = reverse("students:github_activity", args=[self.profile.pk])

    def share(self, enabled: bool) -> str | None:
        result = self.owner.post(reverse("students:sharing"), {"enabled": "1" if enabled else "0"})
        self.assertEqual(result.status_code, 302)
        self.profile.refresh_from_db()
        return self.profile.share_token

    def change_github(self, url: str) -> None:
        response = self.owner.post(
            reverse("students:edit"),
            {
                "full_name": self.profile.full_name,
                "course": self.profile.course_id,
                "faculty": self.profile.faculty_id,
                "github": url,
            },
        )
        self.assertEqual(response.status_code, 302)
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.github, url)

    def assert_private_json(self, response: HttpResponse, status: int) -> None:
        self.assertEqual(response.status_code, status)
        self.assertEqual(response.headers["Content-Type"].split(";")[0], "application/json")
        directives = {item.strip().lower() for item in response.headers["Cache-Control"].split(",")}
        self.assertIn("private", directives)
        self.assertIn("no-store", directives)
        self.assertIn("noindex", response.headers["X-Robots-Tag"].lower())
        self.assertNotIn(self.student.email, response.content.decode())

    def test_private_access_is_checked_before_warm_cache(self) -> None:
        owner_page = self.owner.get(reverse("students:profile"))
        self.assertEqual(owner_page.context["github_activity_url"], self.private_url)
        self.assertEqual(owner_page.context["github_login"], "aliya-student")
        self.provider.assert_not_called()

        ready = self.owner.get(self.private_url)
        self.assert_private_json(ready, 200)
        self.assertEqual(ready.json()["state"], "ready")
        self.provider.assert_called_once_with("aliya-student")
        for user in [None, self.classmate, self.representative, self.staff]:
            with self.subTest(user=user):
                viewer = Client()
                if user:
                    viewer.force_login(user)
                reply = viewer.get(self.private_url)
                authorized = user in (self.staff, self.representative)
                self.assert_private_json(reply, 200 if authorized else 404)
                if authorized:
                    self.assertEqual(reply.json(), ready.json())
        self.assertEqual(self.provider.call_count, 1)

    def test_public_grant_revokes_cached_calendar_immediately(self) -> None:
        token = self.share(True)
        public_url = reverse("students:shared_github_activity", args=[token])
        public_page = self.client.get(reverse("students:shared", args=[token]))
        self.assertEqual(public_page.context["github_activity_url"], public_url)
        self.assertContains(public_page, public_url)
        self.assertNotContains(public_page, self.student.email)
        self.assertNotContains(public_page, self.private_url)
        self.assertEqual(self.client.get(public_url).json()["state"], "ready")
        self.client.force_login(self.representative)
        self.assert_private_json(self.client.get(public_url), 200)
        self.assert_private_json(self.client.get(self.private_url), 200)
        self.share(False)
        self.assert_private_json(self.client.get(public_url), 404)
        self.client.logout()
        self.assert_private_json(self.client.get(public_url), 404)
        new_token = self.share(True)
        self.assertNotEqual(new_token, token)
        self.assert_private_json(self.client.get(public_url), 404)
        self.assert_private_json(
            self.client.get(reverse("students:shared_github_activity", args=[new_token])), 200
        )
        self.provider.assert_called_once_with("aliya-student")

    def test_revocation_during_provider_request_suppresses_response(self) -> None:
        public_url = reverse("students:shared_github_activity", args=[self.share(True)])

        def delayed_calendar(login: str) -> list[dict]:
            self.assertEqual(login, "aliya-student")
            self.share(False)
            return [{"date": "2026-05-08", "count": 73, "level": 4}]

        self.provider.side_effect = delayed_calendar
        reply = self.client.get(public_url)
        self.assert_private_json(reply, 404)
        self.assertNotIn("days", reply.json())
        self.assert_private_json(self.client.get(public_url), 404)
        self.provider.assert_called_once_with("aliya-student")

    def test_account_deactivation_revokes_both_routes(self) -> None:
        public_url = reverse("students:shared_github_activity", args=[self.share(True)])
        self.assert_private_json(self.client.get(public_url), 200)
        self.student.is_active = False
        self.student.save(update_fields=["is_active"])
        self.client.force_login(self.staff)
        self.assert_private_json(self.client.get(public_url), 404)
        self.assert_private_json(self.client.get(self.private_url), 404)
        self.assertEqual(self.provider.call_count, 1)

    def test_only_the_saved_contact_selects_a_calendar(self) -> None:
        token = self.share(True)
        public_url = reverse("students:shared_github_activity", args=[token])
        initial = self.client.get(public_url, {"login": "different-person"})
        self.assertEqual(initial.json()["state"], "ready")
        self.provider.assert_called_once_with("aliya-student")
        self.change_github("https://github.com/aliya-projects")
        self.provider.return_value = [{"date": "2026-05-08", "count": 34, "level": 4}]
        updated = self.client.get(public_url, {"login": "aliya-student"})
        self.assert_private_json(updated, 200)
        self.provider.assert_called_with("aliya-projects")
        self.assertNotEqual(initial.json(), updated.json())
        self.change_github("")
        self.assert_private_json(self.client.get(public_url), 404)
        self.assert_private_json(self.owner.get(self.private_url), 404)
        self.assertFalse(
            self.client.get(reverse("students:shared", args=[token])).context["github_activity_url"]
        )
        self.assertEqual(self.provider.call_count, 2)

    def test_saving_profile_url_opens_calendar_without_waiting_for_github(self) -> None:
        fields = {
            "full_name": self.profile.full_name,
            "course": self.profile.course_id,
            "faculty": self.profile.faculty_id,
        }
        edit = reverse("students:edit")
        fields["github"] = "https://github.com/new-user/project"
        invalid = self.owner.post(edit, fields)
        self.assertIn("github", invalid.context["form"].errors)
        fields["github"] = "https://www.github.com/new-user/?tab=repositories"
        saved = self.owner.post(edit, fields)
        self.assertEqual(saved["Location"], reverse("students:profile", fragment="github-activity-heading"))
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.github, "https://github.com/new-user")
        self.provider.assert_not_called()

    def test_unsupported_preexisting_contact_skips_calendar_fetch(self) -> None:
        legacy_link = "https://github.com/aliya-student/portfolio"
        StudentProfile.objects.filter(pk=self.profile.pk).update(github=legacy_link)
        response = self.owner.get(reverse("students:profile"))
        self.assertContains(response, legacy_link)
        self.assertFalse(response.context["github_activity_url"])
        self.assert_private_json(self.owner.get(self.private_url), 404)
        self.provider.assert_not_called()

    def test_eviction_fetches_again_and_failure_states_are_not_empty_activity(self) -> None:
        from .github_calendar import AccountNotFound, CalendarUnavailable

        self.assertEqual(self.owner.get(self.private_url).json()["state"], "ready")
        for error, expected in [(CalendarUnavailable(), "unavailable"), (AccountNotFound(), "not_found")]:
            with self.subTest(state=expected):
                cache.clear()
                self.provider.side_effect = error
                response = self.owner.get(self.private_url)
                self.assert_private_json(response, 200)
                self.assertEqual(response.json()["state"], expected)
        cache.clear()
        self.provider.side_effect = None
        recovered = self.owner.get(self.private_url)
        self.assertEqual(recovered.json()["state"], "ready")
        self.assertEqual(self.provider.call_count, 4)

    def test_stale_fallback_is_scoped_to_same_login(self) -> None:
        from .github_calendar import AccountNotFound, CalendarUnavailable

        self.enterContext(patch("students.github_activity.RETRY_SECONDS", 0))
        with patch("students.github_activity.FRESH_SECONDS", 0):
            original = self.owner.get(self.private_url).json()
        self.assertEqual(original["state"], "ready")
        self.assertFalse(original["stale"])
        self.provider.side_effect = CalendarUnavailable()
        fallback = self.owner.get(self.private_url).json()
        self.assertEqual(fallback["state"], "ready")
        self.assertTrue(fallback["stale"])
        self.assertEqual(fallback["days"], original["days"])
        self.assertEqual(fallback["updated_at"], original["updated_at"])
        self.assertEqual(self.provider.call_count, 2)
        self.change_github("https://github.com/another-student")
        self.assertEqual(self.owner.get(self.private_url).json()["state"], "unavailable")
        self.provider.assert_called_with("another-student")
        self.provider.side_effect = AccountNotFound()
        self.change_github("https://github.com/aliya-student")
        response = self.owner.get(self.private_url)
        self.assert_private_json(response, 200)
        self.assertEqual(response.json()["state"], "not_found")
        # Once GitHub confirms disappearance, a later outage must not resurrect old activity.
        self.provider.side_effect = CalendarUnavailable()
        self.assertEqual(self.owner.get(self.private_url).json()["state"], "unavailable")
