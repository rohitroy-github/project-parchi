"""Google Cloud Storage client for supplier bill image uploads."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from app.config import Settings, get_logger, get_settings

logger = get_logger(__name__)

try:
    from google.cloud import storage

    _HAS_STORAGE = True
except ImportError:  # pragma: no cover
    storage = None  # type: ignore[assignment]
    _HAS_STORAGE = False


class StorageClient:
    """Async GCS uploader for supplier bill snapshots."""

    def __init__(
        self,
        settings: Settings | None = None,
        use_local_fallback: bool | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        if use_local_fallback is None:
            self.use_local_fallback = self.settings.LOCAL_DEV or not _HAS_STORAGE
        else:
            self.use_local_fallback = use_local_fallback
        self._client: Any | None = None

    def _get_client(self) -> Any:
        if self._client is None:
            if not _HAS_STORAGE or storage is None:
                raise RuntimeError("google-cloud-storage is not installed")
            self._client = storage.Client(project=self.settings.GCP_PROJECT_ID)
        return self._client

    async def upload_bill_image(
        self,
        shop_id: str,
        invoice_id: str,
        image_bytes: bytes,
        content_type: str = "image/jpeg",
    ) -> str:
        """Upload supplier bill bytes to gs://{GCS_BILLS_BUCKET}/{shop_id}/{invoice_id}.jpg."""
        ext = "png" if "png" in content_type.lower() else "jpg"
        blob_path = f"{shop_id}/{invoice_id}.{ext}"
        gs_uri = f"gs://{self.settings.GCS_BILLS_BUCKET}/{blob_path}"

        if self.use_local_fallback:
            local_path = Path("/tmp/parchi_bills") / shop_id / f"{invoice_id}.{ext}"

            def _write_local() -> None:
                local_path.parent.mkdir(parents=True, exist_ok=True)
                local_path.write_bytes(image_bytes)

            await asyncio.to_thread(_write_local)
            logger.info(
                "Saved bill image locally (LOCAL_DEV fallback)",
                extra={"local_path": str(local_path), "gs_uri": gs_uri},
            )
            return gs_uri

        def _upload() -> str:
            client = self._get_client()
            bucket = client.bucket(self.settings.GCS_BILLS_BUCKET)
            blob = bucket.blob(blob_path)
            blob.upload_from_string(image_bytes, content_type=content_type)
            return gs_uri

        uri = await asyncio.to_thread(_upload)
        logger.info("Uploaded supplier bill to GCS", extra={"gs_uri": uri})
        return uri
