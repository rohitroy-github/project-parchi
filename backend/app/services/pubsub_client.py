"""Cloud Pub/Sub publisher with non-blocking in-process async fallback."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from app.config import Settings, get_logger, get_settings
from app.schemas.protocol import ParchiEvent, ParchiEventType

logger = get_logger(__name__)

try:
    from google.cloud import pubsub_v1

    _HAS_PUBSUB = True
except ImportError:  # pragma: no cover
    pubsub_v1 = None  # type: ignore[assignment]
    _HAS_PUBSUB = False

LocalEventHandler = Callable[[ParchiEvent], Awaitable[None]]


class PubSubClient:
    """Non-blocking event publisher for inventory, khata, and order sync events."""

    def __init__(
        self,
        settings: Settings | None = None,
        use_local_fallback: bool | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        if use_local_fallback is None:
            self.use_local_fallback = self.settings.LOCAL_DEV or not _HAS_PUBSUB
        else:
            self.use_local_fallback = use_local_fallback

        self._publisher: Any | None = None
        self._local_handler: LocalEventHandler | None = None
        self.published_events: list[ParchiEvent] = []
        self._background_tasks: set[asyncio.Task[Any]] = set()

    def register_local_handler(self, handler: LocalEventHandler) -> None:
        """Register an async consumer invoked in-process when LOCAL_DEV=true."""
        self._local_handler = handler

    def _get_publisher(self) -> Any:
        if self._publisher is None:
            if not _HAS_PUBSUB or pubsub_v1 is None:
                raise RuntimeError("google-cloud-pubsub is not installed")
            self._publisher = pubsub_v1.PublisherClient()
        return self._publisher

    @property
    def topic_path(self) -> str:
        return (
            f"projects/{self.settings.GCP_PROJECT_ID}/topics/{self.settings.PUBSUB_TOPIC_EVENTS}"
        )

    async def publish_event(
        self,
        event_type: ParchiEventType,
        shop_id: str,
        payload: dict[str, Any],
    ) -> str:
        """Publish a domain event asynchronously without blocking voice latency."""
        event = ParchiEvent(event_type=event_type, shop_id=shop_id, payload=payload)
        self.published_events.append(event)

        if self.use_local_fallback:
            if self._local_handler is not None:
                task = asyncio.create_task(self._dispatch_local(event))
                self._background_tasks.add(task)
                task.add_done_callback(self._background_tasks.discard)
            logger.info(
                "Published event via local async fallback",
                extra={"event_type": event_type, "shop_id": shop_id},
            )
            return f"local-{len(self.published_events)}"

        data_bytes = event.model_dump_json().encode("utf-8")

        def _publish() -> str:
            publisher = self._get_publisher()
            future = publisher.publish(
                self.topic_path,
                data_bytes,
                event_type=event_type,
                shop_id=shop_id,
            )
            return str(future.result(timeout=5.0))

        message_id = await asyncio.to_thread(_publish)
        logger.info(
            "Published event to Cloud Pub/Sub",
            extra={
                "event_type": event_type,
                "shop_id": shop_id,
                "message_id": message_id,
            },
        )
        return message_id

    async def _dispatch_local(self, event: ParchiEvent) -> None:
        if self._local_handler is None:
            return
        try:
            await self._local_handler(event)
        except Exception as exc:  # pragma: no cover - background isolation
            logger.error(
                "Local Pub/Sub handler failed",
                extra={"event_type": event.event_type, "error": str(exc)},
            )
