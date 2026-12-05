"""WebSocket, REST API, and Pub/Sub wire protocol models."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.domain import Alert, ConfirmedOrder, Invoice, OrderDraftStatus, SKU

UIEventType = Literal[
    "ORDER_DRAFT_CREATED",
    "ORDER_DISPATCHED",
    "STOCK_UPDATED",
    "BILL_SCANNED",
]
ParchiEventType = Literal["inventory.updated", "order.confirmed", "khata.updated"]


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


# --- WebSocket Inbound Messages ---


class WSInboundAudioChunk(BaseModel):
    """16 kHz PCM audio chunk encoded as base64 from client microphone."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["audio_chunk"]
    data: str


class WSInboundVideoFrame(BaseModel):
    """JPEG camera frame encoded as base64 from client camera."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["video_frame"]
    data: str


class WSInboundTextInput(BaseModel):
    """Direct text fallback turn sent over WebSocket."""

    model_config = ConfigDict(extra="ignore")

    type: Literal["text_input"]
    text: str


WSInboundMessage = Annotated[
    Union[WSInboundAudioChunk, WSInboundVideoFrame, WSInboundTextInput],
    Field(discriminator="type"),
]


# --- WebSocket Outbound Messages ---


class WSOutboundAudioChunk(BaseModel):
    """24 kHz PCM audio chunk encoded as base64 from Gemini Live."""

    type: Literal["audio_chunk"] = "audio_chunk"
    data: str


class WSOutboundTranscript(BaseModel):
    """User or assistant speech transcript frame."""

    type: Literal["transcript"] = "transcript"
    role: Literal["user", "assistant"]
    text: str
    is_final: bool = True


class WSOutboundInterrupted(BaseModel):
    """Barge-in signal telling client to flush audio playback buffer."""

    type: Literal["interrupted"] = "interrupted"


class WSOutboundTurnComplete(BaseModel):
    """End-of-turn signal for assistant audio stream."""

    type: Literal["turn_complete"] = "turn_complete"


class WSOutboundMetrics(BaseModel):
    """Latency telemetry emitted to client for TTFA tracking."""

    type: Literal["metrics"] = "metrics"
    ttfa_ms: int = Field(ge=0)


class WSOutboundUIEvent(BaseModel):
    """Structured UI card event emitted from tool side-effects."""

    type: Literal["ui_event"] = "ui_event"
    event: UIEventType
    payload: dict[str, Any] = Field(default_factory=dict)


WSOutboundMessage = Union[
    WSOutboundAudioChunk,
    WSOutboundTranscript,
    WSOutboundInterrupted,
    WSOutboundTurnComplete,
    WSOutboundMetrics,
    WSOutboundUIEvent,
]


# --- REST API Models ---


class HealthResponse(BaseModel):
    """Health check response."""

    status: Literal["ok"] = "ok"
    live_model: str
    specialist_model: str
    local_dev: bool = False


class AlertsResponse(BaseModel):
    """Response for GET /api/v1/shops/{shop_id}/alerts."""

    shop_id: str
    festival_banner: str | None = None
    alerts: list[Alert] = Field(default_factory=list)


class InventoryResponse(BaseModel):
    """Response for GET /api/v1/shops/{shop_id}/inventory."""

    shop_id: str
    items: list[SKU] = Field(default_factory=list)
    total_count: int = 0


class OrderConfirmRequest(BaseModel):
    """Optional body for POST /api/v1/shops/{shop_id}/orders/{draft_id}/confirm."""

    model_config = ConfigDict(extra="ignore")

    confirmation_source: Literal["voice", "tap"] = "tap"


class OrderConfirmResponse(BaseModel):
    """Response for order confirmation endpoint."""

    draft_id: str
    status: OrderDraftStatus
    already_confirmed: bool = False
    orders: list[ConfirmedOrder] = Field(default_factory=list)
    total_inr: float = Field(default=0.0, ge=0)
    total_savings_inr: float = Field(default=0.0, ge=0)


class OrderCancelResponse(BaseModel):
    """Response for order cancellation endpoint."""

    draft_id: str
    status: OrderDraftStatus
    message: str


class BillScanRequest(BaseModel):
    """JSON body fallback for POST /api/v1/shops/{shop_id}/bills/scan."""

    model_config = ConfigDict(extra="ignore")

    image_b64: str


class BillScanResponse(BaseModel):
    """Response from supplier bill OCR & inventory update."""

    invoice: Invoice
    updated_skus: list[str] = Field(default_factory=list)
    unmatched_items: list[str] = Field(default_factory=list)


# --- Pub/Sub Envelope & Domain Event Models ---


class PubSubMessage(BaseModel):
    """Cloud Pub/Sub push message object."""

    model_config = ConfigDict(extra="ignore")

    data: str
    messageId: str | None = None
    attributes: dict[str, str] = Field(default_factory=dict)


class PubSubPushEnvelope(BaseModel):
    """Cloud Pub/Sub HTTP push request body."""

    model_config = ConfigDict(extra="ignore")

    message: PubSubMessage
    subscription: str | None = None


class ParchiEvent(BaseModel):
    """Domain event published to parchi-events topic."""

    model_config = ConfigDict(extra="ignore")

    event_type: ParchiEventType
    shop_id: str
    payload: dict[str, Any] = Field(default_factory=dict)
    timestamp: datetime = Field(default_factory=_utc_now)
