from pathlib import Path
from stat import S_IMODE
from tempfile import TemporaryDirectory

from django.core.files.base import ContentFile
from django.core.files.storage import storages
from django.test import SimpleTestCase, override_settings

from jobs.forms import EmployerForm
from jobs.models import Employer

from .private_storage import PrivateS3Storage


class StoragePermissionsTests(SimpleTestCase):
    def test_s3_cannot_generate_independent_public_or_signed_links(self) -> None:
        backend = PrivateS3Storage(
            bucket_name="talant-private",
            endpoint_url="http://localhost:9000",
            region_name="us-east-1",
            access_key="local-test",
            secret_key="local-test",
        )
        with self.assertRaises(NotImplementedError):
            backend.url("portfolio/document.pdf")
        employer = Employer(logo="employers/logo.png")
        employer.logo.storage = backend
        self.assertIn("Удалить текущий логотип", str(EmployerForm(instance=employer)["logo"]))
        self.assertEqual(
            backend.get_object_parameters("portfolio/image.webp"),
            {
                "CacheControl": "private, no-store",
                "ContentType": "image/webp",
            },
        )

    def test_image_builder_can_collect_public_static_for_another_user(self) -> None:
        with (
            TemporaryDirectory() as tmp,
            override_settings(STATIC_ROOT=Path(tmp) / "static", MEDIA_ROOT=Path(tmp) / "uploads"),
        ):
            public = storages["staticfiles"]
            private = storages["default"]
            static_key = public.save("assets/example.css", ContentFile(b"body{}"))
            attachment = private.save("portfolio/example.pdf", ContentFile(b"example"))
            self.assertEqual(S_IMODE(Path(public.path(static_key)).stat().st_mode), 0o644)
            self.assertEqual(S_IMODE(Path(private.path(attachment)).stat().st_mode), 0o600)
