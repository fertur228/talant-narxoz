from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from django.core import mail
from django.core.management import CommandError, call_command
from django.test import RequestFactory, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from accounts.models import MailToken, User
from accounts.views import limit_key


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
)
class AccountsTests(TestCase):
    password = "Test-account-315!"

    def test_rate_limits_trust_only_the_configured_private_ingress(self) -> None:
        factory = RequestFactory()
        requests = [
            factory.get("/", REMOTE_ADDR="127.0.0.1", HTTP_X_TALANT_CLIENT_IP=value)
            for value in ["192.0.2.1", "192.0.2.2", "invalid", ""]
        ]
        with override_settings(TALANT_TRUST_CF_CLIENT_IP=False):
            self.assertEqual(limit_key(requests[0], "register"), limit_key(requests[1], "register"))
        with override_settings(TALANT_TRUST_CF_CLIENT_IP=True):
            self.assertNotEqual(limit_key(requests[0], "register"), limit_key(requests[1], "register"))
            self.assertEqual(limit_key(requests[2], "register"), limit_key(requests[3], "register"))

    def register(self, email: str = "Student@NARXOZ.KZ", role: str = "student"):
        return self.client.post(
            reverse("accounts:register"), {"role": role, "email": email, "password": self.password}
        )

    def link(self) -> str:
        return next(line for line in mail.outbox[-1].body.splitlines() if line.startswith("http")).split(
            "/accounts/"
        )[1]

    def test_domain_and_role_enforcement(self) -> None:
        for email in ("a@sub.narxoz.kz", "b@narxoz.kz.example", "c@notnarxoz.kz"):
            with self.subTest(email=email):
                self.assertContains(self.register(email), "нужен адрес")
        self.register("staff@narxoz.kz", "university")
        self.assertFalse(User.objects.exists())
        self.register()
        self.assertFalse(User.objects.get(email="student@narxoz.kz").is_active)
        self.assertEqual(len(mail.outbox), 1)

    def test_verification_resend_login_logout(self) -> None:
        self.register()
        original = "/accounts/" + self.link()
        credentials = {"email": "Student@Narxoz.kz", "password": self.password}
        self.assertContains(self.client.post(reverse("accounts:login"), credentials), "Не удалось войти")
        self.client.post(reverse("accounts:resend"), {"email": "student@narxoz.kz"})
        self.assertEqual(self.client.post(original).status_code, 400)
        current = "/accounts/" + self.link()
        self.assertContains(self.client.get(current), "Подтвердить почту")
        self.assertFalse(User.objects.get().is_active)
        self.assertRedirects(self.client.post(current), reverse("accounts:login"))
        self.assertEqual(self.client.post(current).status_code, 400)
        self.assertRedirects(
            self.client.post(reverse("accounts:login"), credentials),
            reverse("students:profile"),
            fetch_redirect_response=False,
        )
        self.assertIn("_auth_user_id", self.client.session)
        self.assertEqual(self.client.get(reverse("accounts:logout")).status_code, 405)
        self.client.post(reverse("accounts:logout"))
        self.assertNotIn("_auth_user_id", self.client.session)

    def test_jobs_intent_survives_registration_and_is_limited_to_students(self) -> None:
        intent = "?next=jobs"
        login_url = reverse("accounts:login")
        register_url = reverse("accounts:register")
        self.assertContains(self.client.get(login_url + intent), register_url + intent)
        email = "intent@narxoz.kz"
        credentials = {"email": email, "password": self.password}
        self.client.post(register_url + intent, {**credentials, "role": "student"})
        confirmation = "/accounts/" + self.link()
        self.assertTrue(confirmation.endswith(intent))
        self.assertRedirects(self.client.post(confirmation), login_url + intent)
        self.assertRedirects(self.client.post(login_url + intent, credentials), reverse("jobs:board"))
        self.assertRedirects(
            self.client.get(login_url + "?next=https://example.org/"), reverse("students:profile"),
            fetch_redirect_response=False,
        )
        for role, route in [("company", "jobs:company_profile"), ("university", "students:catalog")]:
            account = User.objects.create_user(f"{role}@example.org", self.password, role=role)
            self.client.force_login(account)
            self.assertRedirects(self.client.get(login_url + intent), reverse(route), fetch_redirect_response=False)

    def test_expired_verification_and_reset(self) -> None:
        self.register("rep@example.org", "company")
        MailToken.objects.update(expires=timezone.now() - timedelta(seconds=1))
        self.assertEqual(self.client.post("/accounts/" + self.link()).status_code, 400)
        self.assertFalse(User.objects.get().is_active)
        User.objects.update(is_active=True)
        address = {"email": "rep@example.org"}
        self.client.post(reverse("accounts:reset"), address)
        MailToken.objects.filter(purpose="reset").update(expires=timezone.now() - timedelta(seconds=1))
        self.assertEqual(
            self.client.post("/accounts/" + self.link(), {"password": "Password-4562"}).status_code, 400
        )
        self.client.post(reverse("accounts:reset"), address)
        url = "/accounts/" + self.link()
        self.assertContains(self.client.post(url, {"password": "1"}), "коротк")
        self.assertEqual(self.client.post(url, {"password": "Password-4562"}).status_code, 302)
        self.assertTrue(User.objects.get().check_password("Password-4562"))
        self.assertEqual(self.client.post(url, {"password": "Password-4562"}).status_code, 400)

    def test_staff_provisioning_does_not_promote_existing_accounts(self) -> None:
        with patch("accounts.management.commands.create_staff.getpass", return_value=self.password):
            call_command("create_staff", "worker@narxoz.kz", stdout=StringIO())
            self.assertEqual(User.objects.get().role, "university")
            self.register("rep@example.org", "company")
            with self.assertRaises(CommandError):
                call_command("create_staff", "rep@example.org")
            self.assertEqual(User.objects.get(email="rep@example.org").role, "company")
