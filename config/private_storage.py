from __future__ import annotations

from pathlib import PurePosixPath
from typing import Any, Never

from botocore.config import Config
from storages.backends.s3 import S3Storage

from students.attachments import CONTENT_TYPES


class PrivateS3Storage(S3Storage):
    """Django serves originals and derivatives only after checking the current grant."""

    def __init__(self, **options: Any) -> None:
        super().__init__(
            **options,
            client_config=Config(
                signature_version="s3v4",
                s3={"addressing_style": "path"},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
                connect_timeout=5,
                read_timeout=30,
                retries={"mode": "standard", "total_max_attempts": 3},
            ),
            default_acl=None,
            max_memory_size=2 * 1024 * 1024,
            file_overwrite=False,
            security_token=None,
            session_profile=None,
        )

    def get_object_parameters(self, name: str) -> dict[str, str]:
        # The upload forms checked the bytes against the stored extension.
        content_type = CONTENT_TYPES.get(PurePosixPath(name).suffix.lower(), "application/octet-stream")
        return {
            "CacheControl": "private, no-store",
            "ContentType": content_type,
        }

    def url(self, name: str, **kwargs: Any) -> Never:
        raise NotImplementedError("Приватные файлы выдаются через представления Talant с проверкой доступа.")
