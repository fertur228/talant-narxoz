from pathlib import Path

from django.core.exceptions import ImproperlyConfigured
from django.test import SimpleTestCase

from .database import database_settings


class DatabaseSettingsTests(SimpleTestCase):
    def test_sqlite_default_uses_the_configured_directory(self):
        config = database_settings("", Path("data"))
        self.assertEqual(config["ENGINE"], "django.db.backends.sqlite3")
        self.assertEqual(config["NAME"], Path("data/talant.sqlite3"))

    def test_session_url_and_tls_options(self):
        url = "postgresql://talant_app.project:a%40%2Fb@pool.example.test:5432/postgres"
        config = database_settings(url, Path("data"))
        self.assertEqual((config["USER"], config["PASSWORD"]), ("talant_app.project", "a@/b"))
        self.assertEqual(config["OPTIONS"]["sslmode"], "require")
        tls = database_settings(url + "?sslmode=verify-full&sslrootcert=%2Fcerts%2Fca.crt", Path("data"))
        self.assertEqual(tls["OPTIONS"]["sslrootcert"], "/certs/ca.crt")
        self.assertEqual(tls["OPTIONS"]["sslmode"], "verify-full")
        local = database_settings("postgres://app@127.0.0.1:55432/app?sslmode=disable", Path("data"))
        self.assertEqual(local["OPTIONS"]["sslmode"], "disable")

    def test_invalid_or_insecure_urls_do_not_disclose_credentials(self):
        for value in [
            "https://app:dummy-secret@db.test/other",
            "postgres://app:dummy-secret@db.test/app?sslmode=disable",
            "postgres://app:dummy-secret@db.test/app?sslmode=prefer",
            "postgres://app:dummy-secret@db.test/app?options=-csearch_path%3Dpublic",
            "postgres://app:dummy-secret@db.test/app?invalid_parameter=yes",
            "postgres://app:dummy-secret%FF@db.test/app",
            "postgres://app:dummy-secret@db.test:invalid/app",
        ]:
            with (
                self.subTest(url_type=value.split(":", 1)[0]),
                self.assertRaises(ImproperlyConfigured) as error,
            ):
                database_settings(value, Path("data"))
            self.assertNotIn("dummy-secret", str(error.exception))
