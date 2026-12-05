"""Core Firestore and BigQuery domain models."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SKUUnit = Literal["kg", "L", "packet", "piece"]
KhataEntryType = Literal["credit", "payment"]
PreferredChannel = Literal["whatsapp", "gmail", "call"]
OrderDraftStatus = Literal["AWAITING_CONFIRMATION", "CONFIRMED", "CANCELLED", "EXPIRED"]
DispatchStatus = Literal["DISPATCHED", "MOCK_DISPATCHED", "FAILED"]
AlertSeverity = Literal["critical", "warning", "ok"]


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
