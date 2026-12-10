"""Core Firestore and BigQuery domain models."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, computed_field, model_validator

from app.services.geo import encode_geohash, normalize_city

SKUUnit = Literal["kg", "L", "packet", "piece"]
KhataEntryType = Literal["credit", "payment"]
KhataPartyType = Literal["customer", "shopkeeper", "vendor"]
UserRole = Literal["shopkeeper", "vendor"]
VendorType = Literal["shopkeeper", "independent"]
QuoteStatus = Literal["active", "sold", "inactive", "expired"]
QuoteSourceType = Literal["shop_resale", "independent_vendor"]
PreferredChannel = Literal["whatsapp", "gmail", "call"]
OrderDraftStatus = Literal["AWAITING_CONFIRMATION", "CONFIRMED", "CANCELLED", "EXPIRED"]
DispatchStatus = Literal["DISPATCHED", "MOCK_DISPATCHED", "FAILED"]
AlertSeverity = Literal["critical", "warning", "ok"]
AppLanguage = Literal["hinglish", "hi", "en", "bn"]
AuthProvider = Literal["password", "google"]
VoiceRate = Literal[0.8, 1.0, 1.2]

_GSTIN_RE = re.compile(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")
_INDIAN_MOBILE_RE = re.compile(r"^[6-9]\d{9}$")
_PHONE_CHARS_RE = re.compile(r"^[\d\s()+-]*$")
_EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def normalize_indian_phone(raw: str) -> str:
    """Normalize '+91 98765 43210' or '09876543210' into a 10-digit Indian mobile."""
    if not _PHONE_CHARS_RE.match(raw):
        raise ValueError("validation.phone")
    if "+" in raw and not raw.strip().startswith("+91"):
        raise ValueError("validation.phone")
    digits = re.sub(r"\D", "", raw)
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if not _INDIAN_MOBILE_RE.match(digits):
        raise ValueError("validation.phone")
    return digits


def normalize_gstin(raw: str | None) -> str | None:
    """Normalize optional GSTIN; empty string becomes None."""
    if raw is None:
        return None
    cleaned = re.sub(r"\s+", "", raw).upper()
    if not cleaned:
        return None
    if not _GSTIN_RE.match(cleaned):
        raise ValueError("validation.gst")
    return cleaned


def normalize_email(raw: str) -> str:
    """Trim and lowercase email, validating basic format."""
    cleaned = raw.strip().lower()
    if not cleaned or not _EMAIL_RE.match(cleaned):
        raise ValueError("validation.email")
    return cleaned


def slugify_identifier(raw: str, fallback: str = "item") -> str:
    """Normalize freeform display text into a deterministic Firestore-safe ID slug."""
    slug = re.sub(r"[^a-z0-9]+", "_", (raw or "").strip().lower()).strip("_")
    return slug or fallback


def utc_now() -> datetime:
    """Return timezone-aware UTC timestamp."""
    return datetime.now(timezone.utc)


class GeoPointCoord(BaseModel):
    """WGS84 geopoint value compatible with Firestore native GeoPoint and JSON dicts."""

    model_config = ConfigDict(extra="ignore")

    latitude: float = Field(ge=-90.0, le=90.0)
    longitude: float = Field(ge=-180.0, le=180.0)

    @model_validator(mode="before")
    @classmethod
    def _coerce_geopoint(cls, value: Any) -> Any:
        if isinstance(value, dict):
            if "latitude" not in value and "lat" in value and "lng" in value:
                return {"latitude": value["lat"], "longitude": value["lng"]}
            return value
        if hasattr(value, "latitude") and hasattr(value, "longitude"):
            return {
                "latitude": float(value.latitude),
                "longitude": float(value.longitude),
            }
        return value


def _apply_city_and_geo(model: Any) -> Any:
    """Synchronize normalized_city, latitude/longitude, geopoint, and geohash."""
    city = getattr(model, "city", "") or ""
    model.normalized_city = normalize_city(city)

    lat = getattr(model, "latitude", None)
    lng = getattr(model, "longitude", None)
    gp = getattr(model, "geopoint", None)

    if gp is not None and (lat is None or lng is None):
        lat = gp.latitude
        lng = gp.longitude
        model.latitude = lat
        model.longitude = lng

    if (lat is None) != (lng is None):
        raise ValueError("Both latitude and longitude must be provided together")

    if lat is not None and lng is not None:
        model.geopoint = GeoPointCoord(latitude=lat, longitude=lng)
        model.geohash = encode_geohash(lat, lng, precision=9)
    else:
        model.geopoint = None
        if not getattr(model, "geohash", None):
            model.geohash = None
    return model


class SKU(BaseModel):
    """Inventory SKU stored under shops/{shop_id}/inventory/{sku_id}."""

    model_config = ConfigDict(extra="ignore")

    sku_id: str
    name: str
    aliases: list[str] = Field(default_factory=list)
    unit: SKUUnit
    pack_size: float = Field(default=1.0, gt=0)
    current_qty: float = Field(default=0.0, ge=0)
    reorder_threshold: float = Field(default=0.0, ge=0)
    avg_daily_burn: float = Field(default=0.0, ge=0)
    days_left: float = Field(default=0.0, ge=0)
    last_cost_price: float = Field(default=0.0, ge=0)
    last_supplier_id: str = ""
    last_supplier_name: str = ""
    updated_at: datetime = Field(default_factory=utc_now)


class KhataEntry(BaseModel):
    """Individual credit/payment ledger entry under shops/{shop_id}/khata/{user_id}/entries/{entry_id}."""

    model_config = ConfigDict(extra="ignore")

    entry_id: str
    user_id: str = ""
    amount_inr: float = Field(gt=0)
    entry_type: KhataEntryType
    note: str = ""
    created_at: datetime = Field(default_factory=utc_now)

    @model_validator(mode="before")
    @classmethod
    def _coerce_legacy_fields(cls, value: Any) -> Any:
        if isinstance(value, dict) and not value.get("user_id") and value.get("customer_id"):
            return {**value, "user_id": value["customer_id"]}
        return value

    @property
    def customer_id(self) -> str:
        """Backward-compatible alias for user_id."""
        return self.user_id


class KhataUser(BaseModel):
    """Counterparty credit account stored under shops/{shop_id}/khata/{user_id}.

    A khata counterparty can be a retail customer, another shopkeeper (acting as
    both shopkeeper and vendor), or an independent vendor.
    """

    model_config = ConfigDict(extra="ignore")

    user_id: str
    user_name: str
    aliases: list[str] = Field(default_factory=list)
    phone: str = ""
    party_type: KhataPartyType = "customer"
    shop_id: str | None = None
    vendor_id: str | None = None
    balance_due_inr: float = 0.0
    updated_at: datetime = Field(default_factory=utc_now)

    @model_validator(mode="before")
    @classmethod
    def _coerce_legacy_fields(cls, value: Any) -> Any:
        if not isinstance(value, dict):
            return value
        data = dict(value)
        if not data.get("user_id") and data.get("customer_id"):
            data["user_id"] = data["customer_id"]
        if not data.get("user_name") and data.get("customer_name"):
            data["user_name"] = data["customer_name"]
        return data

    @property
    def customer_id(self) -> str:
        """Backward-compatible alias for user_id."""
        return self.user_id

    @property
    def customer_name(self) -> str:
        """Backward-compatible alias for user_name."""
        return self.user_name


KhataCustomer = KhataUser


class InvoiceItem(BaseModel):
    """Normalized line item inside a stored supplier invoice."""

    model_config = ConfigDict(extra="ignore")

    sku_id: str
    sku_name: str
    qty: float = Field(gt=0)
    unit: str
    unit_price_inr: float = Field(ge=0)


class Invoice(BaseModel):
    """Supplier bill stored under shops/{shop_id}/invoices/{invoice_id}."""

    model_config = ConfigDict(extra="ignore")

    invoice_id: str
    supplier_id: str
    supplier_name: str
    invoice_date: str
    gcs_image_uri: str | None = None
    items: list[InvoiceItem] = Field(default_factory=list)
    total_inr: float = Field(default=0.0, ge=0)
    created_at: datetime = Field(default_factory=utc_now)


class ParsedBillLineItem(BaseModel):
    """Line item extracted by Gemini multimodal bill OCR."""

    model_config = ConfigDict(extra="ignore")

    sku_query: str
    qty: float = Field(gt=0)
    unit: str
    unit_price_inr: float = Field(ge=0)


class ParsedBillSchema(BaseModel):
    """Structured response schema passed to Gemini for supplier bill OCR."""

    model_config = ConfigDict(extra="ignore")

    supplier_name: str
    invoice_date: str
    items: list[ParsedBillLineItem] = Field(default_factory=list)
    total_inr: float | None = Field(default=None, ge=0)


class ParsedNoteLineItem(BaseModel):
    """One line of a handwritten kirana list (e.g. "10 kg atta") read by Gemini."""

    model_config = ConfigDict(extra="ignore")

    item: str
    qty: float = Field(default=0.0, ge=0)  # 0 when no number is written
    unit: str = ""


class ParsedNoteSchema(BaseModel):
    """Structured response schema passed to Gemini for handwritten list reading."""

    model_config = ConfigDict(extra="ignore")

    items: list[ParsedNoteLineItem] = Field(default_factory=list)


class QuoteSellerInfo(BaseModel):
    """Seller contact snapshot embedded in unified supplier_quotes / resale_quotes."""

    model_config = ConfigDict(extra="ignore")

    vendor_id: str = ""
    user_id: str | None = None
    shop_id: str | None = None
    shop_name: str = ""
    shopkeeper_name: str = ""
    phone: str = ""
    city: str = ""
    vendor_type: VendorType = "independent"


class SupplierQuote(BaseModel):
    """Unified quote stored identically in supplier_quotes/{quote_id} and shops/{shop_id}/resale_quotes/{quote_id}."""

    model_config = ConfigDict(extra="ignore")

    quote_id: str
    shop_id: str | None = None
    owner_id: str | None = None
    vendor_id: str = ""
    supplier_id: str = ""
    supplier_name: str = ""
    source_type: QuoteSourceType = "independent_vendor"
    article_id: str = ""
    sku_id: str = ""
    item: str = ""
    qty: float = Field(default=1.0, gt=0)
    unit: str = "unit"
    price: float = Field(gt=0)
    unit_price_inr: float = Field(gt=0)
    supplier_price: float | None = Field(default=None, ge=0)
    note: str = ""
    status: QuoteStatus = "active"
    city: str = ""
    normalized_city: str = ""
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0)
    geopoint: GeoPointCoord | None = None
    geohash: str | None = None
    preferred_channel: PreferredChannel = "whatsapp"
    contact_target: str = ""
    delivery_eta_days: int = Field(default=1, ge=0)
    credit_days: int = Field(default=0, ge=0)
    valid_date: str = Field(default_factory=lambda: utc_now().date().isoformat())
    seller: QuoteSellerInfo | None = None
    distance_km: float | None = None
    created_at: datetime = Field(default_factory=utc_now)
    updated_at: datetime = Field(default_factory=utc_now)

    @computed_field
    @property
    def id(self) -> str:
        """Frontend-compatible quote identifier alias."""
        return self.quote_id

    @model_validator(mode="before")
    @classmethod
    def _coerce_aliases(cls, value: Any) -> Any:
        if not isinstance(value, dict):
            return value
        data = dict(value)
        if not data.get("quote_id") and data.get("id"):
            data["quote_id"] = data["id"]
        if not data.get("article_id") and data.get("sku_id"):
            data["article_id"] = data["sku_id"]
        if not data.get("sku_id") and data.get("article_id"):
            data["sku_id"] = data["article_id"]
        if data.get("price") is None and data.get("unit_price_inr") is not None:
            data["price"] = data["unit_price_inr"]
        if data.get("unit_price_inr") is None and data.get("price") is not None:
            data["unit_price_inr"] = data["price"]
        if not data.get("item"):
            data["item"] = data.get("article_id") or data.get("sku_id") or ""
        if not data.get("article_id") and data.get("item"):
            slug = slugify_identifier(str(data["item"]))
            data["article_id"] = slug
            data["sku_id"] = slug
        return data

    @model_validator(mode="after")
    def _normalize_fields(self) -> "SupplierQuote":
        if not self.article_id and self.sku_id:
            self.article_id = self.sku_id
        elif not self.sku_id and self.article_id:
            self.sku_id = self.article_id
        if not self.item and self.article_id:
            self.item = self.article_id
        if not self.vendor_id:
            self.vendor_id = self.supplier_id or self.owner_id or self.shop_id or ""
        if not self.supplier_id:
            self.supplier_id = self.vendor_id or self.shop_id or ""
        if not self.supplier_name and self.seller is not None:
            self.supplier_name = self.seller.shop_name or self.seller.shopkeeper_name
        if self.seller is None and (self.supplier_name or self.shop_id or self.vendor_id):
            self.seller = QuoteSellerInfo(
                vendor_id=self.vendor_id,
                user_id=self.owner_id,
                shop_id=self.shop_id,
                shop_name=self.supplier_name,
                shopkeeper_name="",
                phone=self.contact_target,
                city=self.city,
                vendor_type="shopkeeper" if self.shop_id else "independent",
            )
        return _apply_city_and_geo(self)


class Vendor(BaseModel):
    """Vendor entity stored at top-level vendors/{vendor_id}.

    Represents either a shopkeeper acting as a vendor (`vendor_type='shopkeeper'`,
    `shop_id` set) or an independent vendor who sells without opening a shop
    (`vendor_type='independent'`, `shop_id=None`).
    """

    model_config = ConfigDict(extra="ignore")

    vendor_id: str
    user_id: str | None = None
    shop_id: str | None = None
    vendor_type: VendorType = "independent"
    vendor_name: str
    owner_name: str = ""
    phone: str = ""
    email: str = ""
    gst_no: str | None = None
    city: str = ""
    normalized_city: str = ""
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0)
    geopoint: GeoPointCoord | None = None
    geohash: str | None = None
    preferred_channel: PreferredChannel = "whatsapp"
    contact_target: str = ""
    active: bool = True
    created_at: str = Field(default_factory=lambda: utc_now().isoformat())
    updated_at: str = Field(default_factory=lambda: utc_now().isoformat())

    @model_validator(mode="after")
    def _normalize_fields(self) -> "Vendor":
        if not self.contact_target:
            self.contact_target = self.phone or self.email
        return _apply_city_and_geo(self)


class OrderDraftLineItem(BaseModel):
    """Line item inside a staged supplier order group."""

    model_config = ConfigDict(extra="ignore")

    sku_id: str
    sku_name: str
    qty: float = Field(gt=0)
    unit: str
    unit_price_inr: float = Field(ge=0)
    last_price_inr: float = Field(ge=0)
    last_supplier_name: str
    line_total_inr: float = Field(ge=0)
    line_savings_inr: float = Field(ge=0)


class SupplierOrderGroup(BaseModel):
    """Supplier-grouped items inside a pending order draft."""

    model_config = ConfigDict(extra="ignore")

    supplier_id: str
    supplier_name: str
    channel: PreferredChannel
    contact_target: str
    items: list[OrderDraftLineItem] = Field(default_factory=list)
    subtotal_inr: float = Field(ge=0)
    delivery_eta_text: str


class OrderDraft(BaseModel):
    """Two-phase procurement draft under shops/{shop_id}/pending_confirmations/{draft_id}."""

    model_config = ConfigDict(extra="ignore")

    draft_id: str
    shop_id: str
    status: OrderDraftStatus = "AWAITING_CONFIRMATION"
    orders: list[SupplierOrderGroup] = Field(default_factory=list)
    total_inr: float = Field(default=0.0, ge=0)
    total_savings_inr: float = Field(default=0.0, ge=0)
    created_at: datetime = Field(default_factory=utc_now)
    expires_at: datetime


class ConfirmedOrder(BaseModel):
    """Dispatched purchase order under shops/{shop_id}/orders/{order_id}."""

    model_config = ConfigDict(extra="ignore")

    order_id: str
    draft_id: str
    supplier_id: str
    supplier_name: str
    items: list[OrderDraftLineItem] = Field(default_factory=list)
    total_inr: float = Field(ge=0)
    savings_inr: float = Field(ge=0)
    dispatch_channel: str
    dispatch_status: DispatchStatus
    external_ref: str
    created_at: datetime = Field(default_factory=utc_now)


class Alert(BaseModel):
    """Stockout risk alert returned for Screen 3 and forecaster tools."""

    model_config = ConfigDict(extra="ignore")

    sku_id: str
    name: str
    current_qty: float = Field(ge=0)
    unit: str = "unit"
    reorder_threshold: float = Field(ge=0)
    avg_daily_burn: float = Field(default=0.0, ge=0)
    days_left: float = Field(ge=0)
    fill_ratio: float = Field(ge=0)
    severity: AlertSeverity
    uplift_note: str | None = None


class SalesDailyRow(BaseModel):
    """Row schema for BigQuery table parchi_analytics.sales_daily."""

    model_config = ConfigDict(extra="ignore")

    shop_id: str
    sale_date: str
    sku_id: str
    sku_name: str
    qty_sold: float = Field(ge=0)
    revenue_inr: float = Field(ge=0)


class BurnRateRow(BaseModel):
    """Row schema returned by BigQuery view parchi_analytics.v_sku_burn_rate."""

    model_config = ConfigDict(extra="ignore")

    shop_id: str
    sku_id: str
    sku_name: str
    avg_7d_burn: float = Field(default=0.0, ge=0)
    avg_30d_burn: float = Field(default=0.0, ge=0)
    acceleration_ratio: float = Field(default=1.0, ge=0)


class AuthUser(BaseModel):
    """Frontend-compatible authenticated user object (SPEC §11.1)."""

    model_config = ConfigDict(extra="ignore")

    uid: str
    email: str | None = None
    displayName: str | None = None
    provider: AuthProvider = "password"


class ShopProfile(BaseModel):
    """User profile stored under users/{uid} (shopkeeper-vendor or independent vendor)."""

    model_config = ConfigDict(extra="ignore")

    uid: str = ""
    role: UserRole = "shopkeeper"
    is_vendor: bool = True
    has_shop: bool = True
    vendor_id: str | None = None
    shopkeeper_name: str
    shop_name: str = ""
    phone: str
    email: str
    gst_no: str | None = None
    preferred_language: AppLanguage = "hinglish"
    voice_rate: VoiceRate = 1.0
    city: str
    normalized_city: str = ""
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0)
    geopoint: GeoPointCoord | None = None
    geohash: str | None = None
    preferred_channel: PreferredChannel = "whatsapp"
    contact_target: str = ""
    shop_id: str | None = None
    auth_provider: AuthProvider = "password"
    onboarded: bool = True
    created_at: str = Field(default_factory=lambda: utc_now().isoformat())

    @model_validator(mode="after")
    def _normalize_fields(self) -> "ShopProfile":
        if not self.contact_target:
            self.contact_target = self.phone or self.email
        return _apply_city_and_geo(self)


UserProfile = ShopProfile


class AuthAccountRecord(BaseModel):
    """Internal credential record stored under auth_accounts/{email_key}."""

    model_config = ConfigDict(extra="ignore")

    uid: str
    email: str
    password_salt: str
    password_hash: str
    shop_id: str | None = None
    vendor_id: str | None = None
    role: UserRole = "shopkeeper"
    display_name: str | None = None
    provider: AuthProvider = "password"
    created_at: str = Field(default_factory=lambda: utc_now().isoformat())


class ShopMetadata(BaseModel):
    """Shop tenant metadata stored at shops/{shop_id}."""

    model_config = ConfigDict(extra="ignore")

    shop_id: str
    owner_uid: str
    vendor_id: str | None = None
    shopkeeper_name: str
    shop_name: str
    phone: str
    email: str
    gst_no: str | None = None
    city: str
    normalized_city: str = ""
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0)
    geopoint: GeoPointCoord | None = None
    geohash: str | None = None
    preferred_language: AppLanguage = "hinglish"
    created_at: str = Field(default_factory=lambda: utc_now().isoformat())

    @model_validator(mode="after")
    def _normalize_fields(self) -> "ShopMetadata":
        if not self.vendor_id:
            self.vendor_id = self.owner_uid
        return _apply_city_and_geo(self)
