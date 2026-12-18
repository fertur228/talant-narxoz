from __future__ import annotations

from io import BytesIO
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject

from .models import Course, Faculty, PortfolioEntry, StudentProfile


def colored_pdf(*, encrypted: bool = False) -> SimpleUploadedFile:
    writer = PdfWriter()
    for fill in (b"1 0 0", b"0 0 1"):
        page = writer.add_blank_page(width=120, height=160)
        drawing = DecodedStreamObject()
        drawing.set_data(fill + b" rg 0 0 120 160 re f")
        page.replace_contents(drawing)
    if encrypted:
        writer.encrypt("test")
    stream = BytesIO()
    writer.write(stream)
    return SimpleUploadedFile("certificate.pdf", stream.getvalue(), content_type="application/pdf")


def blue_image() -> SimpleUploadedFile:
    stream = BytesIO()
    Image.new("RGB", (1000, 500), "blue").save(stream, "PNG")
    return SimpleUploadedFile("project.png", stream.getvalue(), content_type="image/png")


class AttachmentTests(TestCase):
    @classmethod
    def setUpTestData(cls) -> None:
        users = get_user_model().objects
        cls.owner = users.create_user("alice@narxoz.kz", role="student")
        cls.outsider = users.create_user("bob@narxoz.kz", role="student")
        cls.staff = users.create_user("staff@narxoz.kz", role="university")
        cls.person = StudentProfile.objects.create(
            user=cls.owner, full_name="Алия", course=Course.objects.first(), faculty=Faculty.objects.first()
        )

    def setUp(self) -> None:
        self.enterContext(override_settings(MEDIA_ROOT=self.enterContext(TemporaryDirectory())))
        self.client.force_login(self.owner)
        self.entry = self.person.entries.create(
            kind="certificate", title="Сертификат", issuer="Нархоз", file=colored_pdf()
        )

    def url(self, kind: str, token: str = "") -> str:
        args = [self.person.pk, kind, self.entry.pk]
        if token:
            return reverse("students:shared_asset", args=[token, *args])
        return reverse("students:asset", args=args)

    def test_first_page_pixels_cache_and_replacement(self) -> None:
        url = self.url("entry-preview")
        preview = self.client.get(url)
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview["Content-Type"], "image/webp")
        with Image.open(BytesIO(preview.content)) as image:
            self.assertEqual(image.size, (360, 480))
            red, green, blue = image.getpixel((100, 100))
            self.assertGreater(red, 245)
            self.assertLess(max(green, blue), 10)
        with patch("students.attachments.subprocess.run", side_effect=AssertionError("Cache miss")):
            self.assertEqual(self.client.get(url).content, preview.content)
        self.entry.file = blue_image()
        self.entry.save()
        with Image.open(BytesIO(self.client.get(url).content)) as image:
            self.assertEqual(image.size, (720, 360))
            self.assertGreater(image.getpixel((100, 100))[2], 245)
        self.entry.file = ""
        self.entry.save()
        self.assertEqual(self.client.get(url).status_code, 404)

    def test_grants_include_thumbnails_inline_and_downloads(self) -> None:
        public = Client()
        self.person.share_token = "shared-test-token"
        self.person.save()
        for kind in ("entry-preview", "entry-view", "entry"):
            with self.subTest(kind=kind):
                self.assertEqual(public.get(self.url(kind)).status_code, 404)
                self.client.force_login(self.outsider)
                self.assertEqual(self.client.get(self.url(kind)).status_code, 404)
                self.client.force_login(self.staff)
                staff_copy = self.client.get(self.url(kind))
                self.assertEqual(staff_copy.status_code, 200)
                self.assertTrue(b"".join(staff_copy))
                response = public.get(self.url(kind, "shared-test-token"))
                self.assertEqual(response.status_code, 200)
                self.assertIn("no-store", response["Cache-Control"])
                self.assertIn("private", response["Cache-Control"])
                self.assertIn("noindex", response["X-Robots-Tag"])
                if kind != "entry-preview":
                    disposition = "inline" if kind == "entry-view" else "attachment"
                    self.assertTrue(response["Content-Disposition"].startswith(disposition))
                    self.assertEqual(response["Content-Type"], "application/pdf")
                    self.assertTrue(b"".join(response.streaming_content).startswith(b"%PDF-"))
        self.person.share_token = None
        self.person.save()
        for kind in ("entry-preview", "entry-view", "entry"):
            self.assertEqual(public.get(self.url(kind, "shared-test-token")).status_code, 404)

    def test_image_formats_display_inline_and_thumbnail_keeps_exif_orientation(self) -> None:
        for extension, encoding, mime in (
            ("jpg", "JPEG", "image/jpeg"),
            ("webp", "WEBP", "image/webp"),
            ("png", "PNG", "image/png"),
        ):
            with self.subTest(extension=extension):
                stream = BytesIO()
                metadata = Image.Exif()
                metadata[274] = 6  # Rotate 90° clockwise for display.
                Image.new("RGB", (32, 16), "green").save(stream, encoding, exif=metadata)
                self.entry.file = SimpleUploadedFile(f"image.{extension}", stream.getvalue(), mime)
                self.entry.save()
                preview = self.client.get(self.url("entry-preview"))
                with Image.open(BytesIO(preview.content)) as image:
                    self.assertEqual(image.size, (16, 32))
                    self.assertFalse(image.getexif())
                full = self.client.get(self.url("entry-view"))
                self.assertEqual(full["Content-Type"], mime)
                self.assertTrue(full["Content-Disposition"].startswith("inline"))
                self.assertEqual(b"".join(full.streaming_content), stream.getvalue())

    def test_access_rechecked_if_file_removed_while_rendering(self) -> None:
        def clear_file(*args: object) -> bytes:
            PortfolioEntry.objects.filter(pk=self.entry.pk).update(file="")
            return b"old image"

        with patch("students.views.thumbnail", side_effect=clear_file):
            self.assertEqual(self.client.get(self.url("entry-preview")).status_code, 404)

    def test_unrenderable_legacy_file_keeps_inline_and_download(self) -> None:
        self.entry.file = colored_pdf(encrypted=True)
        self.entry.save()
        self.assertEqual(self.client.get(self.url("entry-preview")).status_code, 422)
        for kind in ("entry-view", "entry"):
            response = self.client.get(self.url(kind))
            self.assertEqual(response.status_code, 200)
            self.assertTrue(b"".join(response))

    def test_editor_previews_persisted_file_when_replacement_form_has_errors(self) -> None:
        url = reverse("students:entry_edit", args=["certificate", self.entry.pk])
        for response in (self.client.get(url), self.client.post(url, {"title": "", "file": blue_image()})):
            self.assertContains(response, "Посмотреть PDF")
            self.assertContains(response, self.url("entry-preview"))
            self.assertContains(response, self.url("entry-view"))
            self.assertContains(response, self.url("entry"))

    def test_stale_editor_cannot_remove_replaced_file_or_revert_new_fields(self) -> None:
        url = reverse("students:entry_edit", args=["certificate", self.entry.pk])
        revision = self.client.get(url).context["form"]["entry_revision"].value()
        self.entry.file = blue_image()
        self.entry.issuer = "Другой университет"
        self.entry.save()
        response = self.client.post(
            url,
            {
                "title": "Моя правка",
                "issuer": "Нархоз",
                "remove_file": "on",
                "entry_revision": revision,
            },
            headers={"X-Talant-Inline": "1"},
        )
        self.assertEqual(response.status_code, 422)
        self.assertIn("другой вкладке", response.json()["errors"]["__all__"][0])
        self.entry.refresh_from_db()
        self.assertEqual(self.entry.issuer, "Другой университет")
        self.assertTrue(self.entry.file.name.endswith(".png"))
