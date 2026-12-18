from django.db import IntegrityError, transaction
from django.test import TestCase, override_settings
from django.urls import reverse

from .models import User


@override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
class HandleTests(TestCase):
    def test_registration_and_case_insensitive_uniqueness(self):
        payload = {"role": "student", "email": "private@narxoz.kz", "password": "Talant-Student-123"}
        register = reverse("accounts:register")
        self.client.post(register, {**payload, "handle": "@Aigerim_7"})
        owner = User.objects.get(email=payload["email"])
        self.assertEqual(owner.handle, "aigerim_7")
        self.assertFalse(owner.is_active)
        other = {**payload, "role": "company", "email": "hr@example.org"}
        result = self.client.post(register, {**other, "handle": "@AIGERIM_7"})
        self.assertContains(result, "Этот никнейм уже занят")
        self.assertEqual(User.objects.count(), 1)
        self.client.post(register, other)
        company = User.objects.get(email=other["email"])
        self.assertRegex(company.handle, r"^talant_[a-f0-9]+$")
        with self.assertRaises(IntegrityError), transaction.atomic():
            User.objects.filter(pk=company.pk).update(handle="AIGERIM_7")

    def test_edit_own_handle_for_all_roles(self):
        edit = reverse("accounts:handle")
        self.assertEqual(self.client.get(edit).status_code, 302)
        roles = ["student", "company", "university"]
        users = [User.objects.create_user(f"{r}@narxoz.kz", role=r) for r in roles]
        for current in users:
            self.client.force_login(current)
            for value in ["", "@@", "a b", "a/b", "а" * 5, "x" * 25]:
                self.assertIn("handle", self.client.post(edit, {"handle": value}).context["form"].errors)
            if current != users[0]:
                duplicate = self.client.post(edit, {"handle": "@STUDENT_HANDLE"})
                self.assertIn("handle", duplicate.context["form"].errors)
            response = self.client.post(edit, {"handle": "@" + current.role + "_handle", "pk": users[-1].pk})
            self.assertEqual(response.status_code, 302)
            current.refresh_from_db()
            self.assertEqual(current.handle, current.role + "_handle")
        self.assertEqual(User.objects.get(pk=users[0].pk).email, "student@narxoz.kz")
