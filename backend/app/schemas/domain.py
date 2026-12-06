"""Core Firestore and BigQuery domain models."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SKUUnit = Literal["kg", "L", "packet", "piece"]
KhataEntryType = Literal["credit", "payment"]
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


def utc_now() -> datetime:
    """Return timezone-aware UTC timestamp."""
    return datetime.now(timezone.utc)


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
    """Individual credit/payment ledger entry under khata/{customer_id}/entries/{entry_id}."""

    model_config = ConfigDict(extra="ignore")

    entry_id: str
    amount_inr: float = Field(gt=0)
    entry_type: KhataEntryType
    note: str = ""
    created_at: datetime = Field(default_factory=utc_now)


class KhataCustomer(BaseModel):
    """Customer credit account stored under shops/{shop_id}/khata/{customer_id}."""

    model_config = ConfigDict(extra="ignore")

    customer_id: str
    customer_name: str
    aliases: list[str] = Field(default_factory=list)
    phone: str = ""
    balance_due_inr: float = 0.0
    updated_at: datetime = Field(default_factory=utc_now)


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


class SupplierQuote(BaseModel):
    """Supplier price quote stored under shops/{shop_id}/supplier_quotes/{quote_id}."""

    model_config = ConfigDict(extra="ignore")

    quote_id: str
    supplier_id: str
    supplier_name: str
    preferred_channel: PreferredChannel
    contact_target: str
    sku_id: str
    unit_price_inr: float = Field(gt=0)
    delivery_eta_days: int = Field(default=1, ge=0)
    credit_days: int = Field(default=0, ge=0)
    valid_date: str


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
    """Shopkeeper profile stored under users/{uid} (mirrors frontend ShopProfile)."""

    model_config = ConfigDict(extra="ignore")

    shopkeeper_name: str
    shop_name: str
    phone: str
    email: str
    gst_no: str | None = None
    preferred_language: AppLanguage = "hinglish"
    voice_rate: VoiceRate = 1.0
    city: str
    shop_id: str
    auth_provider: AuthProvider = "password"
    onboarded: bool = True
    created_at: str = Field(default_factory=lambda: utc_now().isoformat())


class AuthAccountRecord(BaseModel):
    """Internal credential record stored under auth_accounts/{email_key}."""

    model_config = ConfigDict(extra="ignore")

    uid: str
    email: str
    password_salt: str
    password_hash: str
    shop_id: str
    display_name: str | None = None
    provider: AuthProvider = "password"
    created_at: str = Field(default_factory=lambda: utc_now().isoformat())


class ShopMetadata(BaseModel):
    """Shop tenant metadata stored at shops/{shop_id}."""

    model_config = ConfigDict(extra="ignore")

    shop_id: str
    owner_uid: str
    shopkeeper_name: str
    shop_name: str
    phone: str
    email: str
    gst_no: str | None = None
    city: str
    preferred_language: AppLanguage = "hinglish"
    created_at: str = Field(default_factory=lambda: utc_now().isoformat())
