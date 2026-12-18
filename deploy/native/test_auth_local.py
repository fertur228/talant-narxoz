"""Verify GoTrue registration using a disposable local stack with real SMTP into Mailpit."""

import html
import json
import os
import re
import secrets
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

import psycopg
from psycopg.conninfo import conninfo_to_dict


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def http(method, url, body=None, key=None):
    headers = {"Content-Type": "application/json", "User-Agent": "Talant-local-QA"}
    if key:
        headers["apikey"] = key
        if not key.startswith(("sb_secret_", "sb_publishable_")):
            headers["Authorization"] = "Bearer " + key
    req = Request(
        url, data=json.dumps(body).encode() if body is not None else None, method=method, headers=headers
    )
    try:
        res = build_opener(NoRedirect()).open(req, timeout=15)
    except HTTPError as err:
        res = err
    with res:
        data = res.read()
        return (
            res.status,
            res.headers,
            json.loads(data) if data and "json" in res.headers.get("Content-Type", "") else None,
        )


class AuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = os.getenv("SUPABASE_URL", "").rstrip("/")
        if not cls.base or not os.getenv("SUPABASE_TEST_DB_URL"):
            raise unittest.SkipTest("Нужны параметры отдельного локального стенда.")
        cls.mailpit = os.environ.get("SUPABASE_MAILPIT_URL", "http://127.0.0.1:57324").rstrip("/")
        if not all(
            urlsplit(address).hostname in {"127.0.0.1", "localhost", "::1"}
            for address in (cls.base, cls.mailpit)
        ):
            raise ValueError("Для этого сценария используйте локальные GoTrue и Mailpit.")
        if conninfo_to_dict(os.environ["SUPABASE_TEST_DB_URL"]).get("host") not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError("Для этого сценария используйте локальную базу.")
        cls.anon = os.environ["SUPABASE_PUBLISHABLE_KEY"]
        cls.admin = os.environ["SUPABASE_SERVICE_ROLE_KEY"]

    def email(self, domain):
        return "tn-qa-" + uuid4().hex[:12] + "@" + domain

    def mail(self, email, kind):
        for attempt in range(35):
            response, _, listing = http(
                "GET", self.mailpit + "/api/v1/search?" + urlencode({"query": "to:" + email})
            )
            self.assertEqual(response, 200)
            for item in (listing or {}).get("messages", []):
                _, _, record = http("GET", self.mailpit + "/api/v1/message/" + item["ID"])
                links = re.findall(r'href=["\']([^"\']+)["\']', record.get("HTML", ""), flags=re.I)
                for link in map(html.unescape, links):
                    parts = urlsplit(link)
                    if parts.path.endswith("/verify") and parse_qs(parts.query).get("type") == [kind]:
                        self.assertEqual(parts.hostname, urlsplit(self.base).hostname)
                        return link
            time.sleep(0.2)
        self.fail("Mailpit не получил ожидаемую ссылку.")

    def verify(self, link, success):
        status, headers, _ = http("GET", link)
        self.assertIn(status, [302, 303])
        parts = urlsplit(headers["Location"])
        tokens = {**parse_qs(parts.query), **parse_qs(parts.fragment)}
        self.assertEqual("access_token" in tokens, success)
        return tokens

    def test_full_registration_confirmation_recovery_and_domain(self):
        email = self.email("narxoz.kz")
        password = secrets.token_urlsafe(24)

        def signup(address, role):
            return http(
                "POST",
                self.base + "/auth/v1/signup",
                {
                    "email": address,
                    "password": password,
                    "data": {"talant_app": "talant", "talant_role": role},
                },
                self.anon,
            )

        def login(address, pw):
            return http(
                "POST",
                self.base + "/auth/v1/token?grant_type=password",
                {"email": address, "password": pw},
                self.anon,
            )

        for forbidden, role in (
            (self.email("sub.narxoz.kz"), "student"),
            (self.email("narxoz.kz"), "university"),
        ):
            self.assertGreaterEqual(signup(forbidden, role)[0], 400)
        status, _, new = signup(email, "student")
        self.assertIn(status, (200, 201))
        uid = (new.get("user") or new)["id"]
        self.addCleanup(http, "DELETE", self.base + "/auth/v1/admin/users/" + uid, None, self.admin)
        self.assertGreaterEqual(login(email, password)[0], 400)
        original = self.mail(email, "signup")
        with psycopg.connect(os.environ["SUPABASE_TEST_DB_URL"]) as db:
            db.execute(
                "update auth.users set confirmation_sent_at=now()-interval '30 days' where id=%s", (uid,)
            )
            db.execute(
                "update auth.one_time_tokens set created_at=now()-interval '30 days' where user_id=%s", (uid,)
            )
        self.verify(original, False)
        self.assertEqual(
            http("POST", self.base + "/auth/v1/resend", {"email": email, "type": "signup"}, self.anon)[0], 200
        )
        self.verify(self.mail(email, "signup"), True)
        status, _, tokens = login(email, password)
        self.assertEqual(status, 200)
        self.verify(self.mail(email, "signup"), False)
        self.assertTrue(tokens.get("access_token"))
        self.assertEqual(http("POST", self.base + "/auth/v1/recover", {"email": email}, self.anon)[0], 200)
        recovery = self.mail(email, "recovery")
        result = self.verify(recovery, True)
        self.verify(recovery, False)
        new_pw = secrets.token_urlsafe(24)
        req = Request(
            self.base + "/auth/v1/user",
            data=json.dumps({"password": new_pw}).encode(),
            method="PUT",
            headers={
                "apikey": self.anon,
                "Authorization": "Bearer " + result["access_token"][0],
                "Content-Type": "application/json",
            },
        )
        with build_opener().open(req, timeout=10) as res:
            self.assertEqual(res.status, 200)
        self.assertEqual(login(email, new_pw)[0], 200)
        self.assertGreaterEqual(login(email, password)[0], 400)

    def test_operator_staff_command(self):
        import create_staff

        email = self.email("narxoz.kz")
        password = secrets.token_urlsafe(24)
        with patch("sys.argv", ["create_staff", email]), patch("getpass.getpass", return_value=password):
            create_staff.main()
        with psycopg.connect(os.environ["SUPABASE_TEST_DB_URL"]) as db:
            uid, state, role = db.execute(
                """
                select u.id,u.email_confirmed_at,a.role from auth.users u
                left join public.tn_accounts a on u.id=a.id where u.email=%s
            """,
                (email,),
            ).fetchone()
        self.addCleanup(http, "DELETE", self.base + "/auth/v1/admin/users/" + str(uid), None, self.admin)
        self.assertIsNone(state)
        self.assertEqual(role, "university")
        self.verify(self.mail(email, "signup"), True)
        self.assertEqual(
            http(
                "POST",
                self.base + "/auth/v1/token?grant_type=password",
                {"email": email, "password": password},
                self.anon,
            )[0],
            200,
        )


if __name__ == "__main__":
    unittest.main()
