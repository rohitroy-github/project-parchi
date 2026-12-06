"""WebSocket, REST API, and Pub/Sub wire protocol models."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.domain import (
    Alert,
    AppLanguage,
    AuthUser,
    ConfirmedOrder,
    Invoice,
    OrderDraftStatus,
    SKU,
    SKUUnit,
    ShopMetadata,
    ShopProfile,
    VoiceRate,
    normalize_email,
    normalize_gstin,
    normalize_indian_phone,
)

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


class NoteItem(BaseModel):
    """One handwritten line, matched to a shop SKU when possible."""

    item: str
    qty: float
    unit: str = ""
    sku_id: str | None = None
    sku_name: str | None = None
    current_qty: float | None = None
    sku_unit: str | None = None
    # The written amount in the SKU's own unit (10 kg atta → 2 packets of 5 kg), when known.
    sku_qty: float | None = None


class NoteReadResponse(BaseModel):
    """Response from POST /api/v1/shops/{shop_id}/notes/read (nothing is changed)."""

    note_id: str
    items: list[NoteItem] = Field(default_factory=list)
    unmatched_items: list[str] = Field(default_factory=list)


class NoteStockedItem(BaseModel):
    """One item a note added to stock."""

    sku_id: str
    name: str
    qty_delta: float
    current_qty: float
    unit: str
    days_left: float


class NoteStockResponse(BaseModel):
    """Response from POST /api/v1/shops/{shop_id}/notes/{note_id}/stock.

    A note is added once: asking again returns already_added=True and changes nothing.
    """

    note_id: str
    already_added: bool = False
    items: list[NoteStockedItem] = Field(default_factory=list)
    skipped: list[str] = Field(default_factory=list)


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


# --- Shopkeeper Auth & Shop Onboarding Models ---


class SignUpRequest(BaseModel):
    """Payload matching frontend SignUpInput / SignUpValues."""

    model_config = ConfigDict(extra="ignore")

    shopkeeper_name: str = Field(min_length=2, max_length=60)
    shop_name: str = Field(min_length=2, max_length=80)
    phone: str
    email: str
    password: str = Field(min_length=6)
    gst_no: str | None = None
    city: str = Field(min_length=2, max_length=60)
    preferred_language: AppLanguage = "hinglish"
    voice_rate: VoiceRate = 1.0
    seed_starter_inventory: bool = True

    @field_validator("shopkeeper_name", "shop_name", "city")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("validation.required")
        return cleaned

    @field_validator("phone")
    @classmethod
    def _validate_phone(cls, value: str) -> str:
        return normalize_indian_phone(value)

    @field_validator("email")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("gst_no")
    @classmethod
    def _validate_gst(cls, value: str | None) -> str | None:
        return normalize_gstin(value)


class LoginRequest(BaseModel):
    """Payload matching frontend LoginInput."""

    model_config = ConfigDict(extra="ignore")

    email: str
    password: str = Field(min_length=1)

    @field_validator("email")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        return normalize_email(value)


class AuthSessionResponse(BaseModel):
    """Auth response returning frontend AuthUser, ShopProfile (with shop_id), and JWT-like token."""

    ok: Literal[True] = True
    user: AuthUser
    profile: ShopProfile
    shop_id: str
    access_token: str
    token_type: Literal["bearer"] = "bearer"


class ProfileUpdateRequest(BaseModel):
    """Partial or full update to ShopProfile (language, voice_rate, shop info)."""

    model_config = ConfigDict(extra="ignore")

    shopkeeper_name: str | None = Field(default=None, min_length=2, max_length=60)
    shop_name: str | None = Field(default=None, min_length=2, max_length=80)
    phone: str | None = None
    gst_no: str | None = None
    city: str | None = Field(default=None, min_length=2, max_length=60)
    preferred_language: AppLanguage | None = None
    voice_rate: VoiceRate | None = None

    @field_validator("phone")
    @classmethod
    def _validate_phone(cls, value: str | None) -> str | None:
        return None if value is None else normalize_indian_phone(value)

    @field_validator("gst_no")
    @classmethod
    def _validate_gst(cls, value: str | None) -> str | None:
        return normalize_gstin(value)


class CreateShopRequest(BaseModel):
    """Create a new shop tenant with an auto-generated or explicit shop_id."""

    model_config = ConfigDict(extra="ignore")

    shopkeeper_name: str = Field(min_length=2, max_length=60)
    shop_name: str = Field(min_length=2, max_length=80)
    phone: str
    email: str
    gst_no: str | None = None
    city: str = Field(min_length=2, max_length=60)
    preferred_language: AppLanguage = "hinglish"
    owner_uid: str | None = None
    shop_id: str | None = None
    seed_starter_inventory: bool = True

    @field_validator("phone")
    @classmethod
    def _validate_phone(cls, value: str) -> str:
        return normalize_indian_phone(value)

    @field_validator("email")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("gst_no")
    @classmethod
    def _validate_gst(cls, value: str | None) -> str | None:
        return normalize_gstin(value)


class ShopResponse(BaseModel):
    """Shop tenant metadata returned by POST/GET /api/v1/shops."""

    shop: ShopMetadata
    seeded_skus: int = 0


class SKUCreateRequest(BaseModel):
    """Create a new SKU under shops/{shop_id}/inventory."""

    model_config = ConfigDict(extra="ignore")

    sku_id: str | None = None
    name: str = Field(min_length=1, max_length=120)
    aliases: list[str] = Field(default_factory=list)
    unit: SKUUnit = "packet"
    pack_size: float = Field(default=1.0, gt=0)
    current_qty: float = Field(default=0.0, ge=0)
    reorder_threshold: float = Field(default=0.0, ge=0)
    avg_daily_burn: float = Field(default=1.0, ge=0)
    last_cost_price: float = Field(default=0.0, ge=0)
    last_supplier_id: str = ""
    last_supplier_name: str = ""


class SKUUpdateRequest(BaseModel):
    """Update fields on an existing SKU under shops/{shop_id}/inventory/{sku_id}."""

    model_config = ConfigDict(extra="ignore")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    aliases: list[str] | None = None
    unit: SKUUnit | None = None
    pack_size: float | None = Field(default=None, gt=0)
    current_qty: float | None = Field(default=None, ge=0)
    reorder_threshold: float | None = Field(default=None, ge=0)
    avg_daily_burn: float | None = Field(default=None, ge=0)
    last_cost_price: float | None = Field(default=None, ge=0)
    last_supplier_id: str | None = None
    last_supplier_name: str | None = None


class OrdersListResponse(BaseModel):
    """Confirmed purchase order history for a shop."""

    shop_id: str
    orders: list[ConfirmedOrder] = Field(default_factory=list)
    total_count: int = 0
