import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import hosted


class GoogleOAuthOperatorTests(unittest.TestCase):
    origin = "https://talant.example.org"
    callback = origin + "/accounts/oauth/callback/"
    provider_callback = "https://sample.supabase.co/auth/v1/callback"
    client_id = "123-test.apps.googleusercontent.com"

    def setUp(self):
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "SUPABASE_PROJECT_REF": "sample",
                    "GOOGLE_OAUTH_CLIENT_ID": self.client_id,
                    "GOOGLE_OAUTH_CLIENT_SECRET": "test-value",
                },
                clear=True,
            )
        )
        self.state = {"uri_allow_list": "https://old.example.org/*", "disable_signup": True}
        self.patches = []
        self.guards_ready = True
        self.api = self.enterContext(patch.object(hosted, "api", side_effect=self.management_api))
        self.output = self.enterContext(redirect_stdout(io.StringIO()))

    def management_api(self, endpoint, data=None, method=None):
        if endpoint == "/database/query":
            return [{"ready": self.guards_ready}]
        self.assertEqual(endpoint, "/config/auth")
        if method == "PATCH":
            self.patches.append(data.copy())
            self.state.update(data)
            if "external_google_secret" in data:
                self.state["external_google_secret"] = "***"
        return self.state.copy()

    def test_enable_twice_preserves_other_settings_and_redirects(self):
        hosted.google_oauth(self.origin)
        hosted.google_oauth(self.origin + "/")
        self.assertEqual(
            self.patches,
            [
                {
                    "external_google_enabled": True,
                    "external_google_client_id": self.client_id,
                    "external_google_secret": "test-value",
                    "uri_allow_list": "https://old.example.org/*," + self.callback,
                }
            ],
        )
        self.assertNotIn("test-value", self.output.getvalue())
        self.assertTrue(self.state["disable_signup"])

    def test_rotation_updates_only_secret(self):
        hosted.google_oauth(self.origin)
        os.environ["GOOGLE_OAUTH_CLIENT_SECRET"] = "rotated-value"
        hosted.google_oauth(self.origin, rotate_secret=True)
        self.assertEqual(self.patches[-1], {"external_google_secret": "rotated-value"})
        self.assertNotIn("rotated-value", self.output.getvalue())

    def test_downloaded_json_must_be_a_web_client_for_this_project(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, "client.json")
            details = {
                "redirect_uris": [self.provider_callback],
                "client_id": self.client_id,
                "client_secret": "from-json",
            }
            for contents in [
                "invalid file",
                json.dumps({"installed": details}),
                json.dumps({"web": {**details, "redirect_uris": [self.callback]}}),
            ]:
                path.write_text(contents)
                with self.assertRaises(ValueError):
                    hosted.google_oauth(self.origin, str(path))
            self.api.assert_not_called()
            path.write_text(json.dumps({"web": details}))
            hosted.google_oauth(self.origin, str(path))
            self.assertEqual(self.patches[0]["external_google_secret"], "from-json")
            self.assertNotIn("from-json", self.output.getvalue())

    def test_missing_secret_prevents_any_remote_call(self):
        del os.environ["GOOGLE_OAUTH_CLIENT_SECRET"]
        with self.assertRaisesRegex(ValueError, "GOOGLE_OAUTH_CLIENT_SECRET"):
            hosted.google_oauth(self.origin)
        self.api.assert_not_called()

    def test_missing_database_guards_block_enabling_google(self):
        self.guards_ready = False
        with self.assertRaisesRegex(ValueError, "триггеры"):
            hosted.google_oauth(self.origin)
        self.assertEqual(self.patches, [])
        calls = self.api.call_args_list
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].args[0], "/database/query")

    def test_redirects_command_preserves_old_entries_and_adds_exact_urls_once(self):
        hosted.redirects(self.origin)
        hosted.redirects(self.origin)
        self.assertEqual(len(self.patches), 1)
        self.assertEqual(set(self.patches[0]), {"uri_allow_list"})
        self.assertEqual(
            self.state["uri_allow_list"].split(","),
            [
                "https://old.example.org/*",
                self.origin + "/accounts/callback/",
                self.origin + "/accounts/recovery/",
                self.callback,
            ],
        )
