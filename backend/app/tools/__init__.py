"""ADK tool implementations, per-session UI event bus, and injectable service registry."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any

from app.config import Settings, get_logger, get_settings
from app.schemas.protocol import UIEventType, WSOutboundUIEvent
from app.services.bigquery_client import BigQueryClient
from app.services.comms_adapter import CommsAdapter
from app.services.firestore_client import FirestoreClient
from app.services.gmail_client import GmailClient
from app.services.pubsub_client import PubSubClient
from app.services.storage_client import StorageClient

logger = get_logger(__name__)

# Per-session asyncio queues forwarding structured UI cards onto active WebSockets
_SESSION_QUEUES: dict[str, asyncio.Queue[WSOutboundUIEvent]] = {}


def register_session_queue(session_id: str) -> asyncio.Queue[WSOutboundUIEvent]:
    """Create (or return existing) UI event queue for a live WebSocket session."""
    if session_id not in _SESSION_QUEUES:
        _SESSION_QUEUES[session_id] = asyncio.Queue()
    return _SESSION_QUEUES[session_id]


def get_session_queue(session_id: str) -> asyncio.Queue[WSOutboundUIEvent] | None:
    """Return the UI event queue for a session_id if registered."""
    return _SESSION_QUEUES.get(session_id)


def unregister_session_queue(session_id: str) -> None:
    """Remove a session's UI event queue on WebSocket disconnect."""
    _SESSION_QUEUES.pop(session_id, None)


def resolve_shop_id(
    shop_id: str,
    tool_context: Any | None = None,
) -> str:
    """Prefer authenticated session shop_id from ADK ToolContext.state when available."""
    if tool_context is not None:
        state = getattr(tool_context, "state", None)
        if state is not None and hasattr(state, "get"):
            ctx_shop = state.get("shop_id")
            if isinstance(ctx_shop, str) and ctx_shop.strip():
                return ctx_shop.strip()
    return shop_id


def resolve_session_id(
    session_id: str | None = None,
    tool_context: Any | None = None,
) -> str | None:
    """Resolve session_id from explicit argument or ADK ToolContext.state."""
    if session_id:
        return session_id
    if tool_context is not None:
        state = getattr(tool_context, "state", None)
        if state is not None and hasattr(state, "get"):
            ctx_sid = state.get("session_id")
            if isinstance(ctx_sid, str) and ctx_sid:
                return ctx_sid
    return None


def emit_ui_event(
    event: UIEventType,
    payload: dict[str, Any],
    session_id: str | None = None,
    tool_context: Any | None = None,
) -> bool:
    """Push a structured UI card event onto the active WebSocket session queue."""
    resolved_sid = resolve_session_id(session_id=session_id, tool_context=tool_context)
    if not resolved_sid:
        return False
    queue = _SESSION_QUEUES.get(resolved_sid)
    if queue is None:
        return False
    queue.put_nowait(WSOutboundUIEvent(event=event, payload=payload))
    logger.info(
        "Emitted UI event",
        extra={"session_id": resolved_sid, "event": event},
    )
    return True


def drain_session_events(session_id: str) -> list[WSOutboundUIEvent]:
    """Drain all currently queued UI events for a session (useful in tests/WS forwarder)."""
    queue = _SESSION_QUEUES.get(session_id)
    if queue is None:
        return []
    events: list[WSOutboundUIEvent] = []
    while not queue.empty():
        events.append(queue.get_nowait())
    return events


@dataclass
class ToolServices:
    """Container of service clients shared across ADK tools and REST endpoints."""

    settings: Settings
    firestore: FirestoreClient
    bigquery: BigQueryClient
    storage: StorageClient
    pubsub: PubSubClient
    gmail: GmailClient
    comms: CommsAdapter


_SERVICES: ToolServices | None = None


def configure_services(
    settings: Settings | None = None,
    firestore: FirestoreClient | None = None,
    bigquery: BigQueryClient | None = None,
    storage: StorageClient | None = None,
    pubsub: PubSubClient | None = None,
    gmail: GmailClient | None = None,
    comms: CommsAdapter | None = None,
) -> ToolServices:
    """Configure or override the active ToolServices singleton."""
    global _SERVICES
    cfg = settings or get_settings()
    fs = firestore or FirestoreClient(settings=cfg)
    bq = bigquery or BigQueryClient(settings=cfg)
    st = storage or StorageClient(settings=cfg)
    ps = pubsub or PubSubClient(settings=cfg)
    gm = gmail or GmailClient(settings=cfg)
    cm = comms or CommsAdapter(settings=cfg, gmail_client=gm)
    _SERVICES = ToolServices(
        settings=cfg,
        firestore=fs,
        bigquery=bq,
        storage=st,
        pubsub=ps,
        gmail=gm,
        comms=cm,
    )
    return _SERVICES


def get_services() -> ToolServices:
    """Return active ToolServices singleton, lazily initializing from settings."""
    global _SERVICES
    if _SERVICES is None:
        return configure_services()
    return _SERVICES


def reset_services() -> None:
    """Clear the ToolServices singleton and registered session queues (for tests)."""
    global _SERVICES
    _SERVICES = None
    _SESSION_QUEUES.clear()
