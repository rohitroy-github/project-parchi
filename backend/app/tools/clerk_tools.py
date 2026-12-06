"""Clerk ADK tools for inventory lookup, stock updates, khata ledger, and bill OCR."""

from __future__ import annotations

import base64
import binascii
import re
import uuid
from collections.abc import Awaitable, Callable
from datetime import date
from typing import Any

from google import genai
from google.adk.tools import ToolContext
from google.genai import types

from app.config import get_logger, get_settings
from app.schemas.domain import (
    AlertSeverity,
    Invoice,
    InvoiceItem,
    KhataEntryType,
    ParsedBillSchema,
    SKU,
)
from app.tools import emit_ui_event, get_services, resolve_shop_id

logger = get_logger(__name__)

OcrExtractor = Callable[[bytes, str], Awaitable[ParsedBillSchema]]

_DATA_URI_RE = re.compile(r"^data:(?P<mime>[^;]+);base64,(?P<data>.+)$", re.DOTALL | re.IGNORECASE)


def _compute_alert_level(sku: SKU) -> AlertSeverity:
    """Classify SKU stock urgency using days_left and reorder_threshold."""
    if sku.days_left <= 3.0 or sku.current_qty <= 0:
        return "critical"
    if sku.current_qty <= sku.reorder_threshold or sku.days_left <= 5.0:
        return "warning"
    return "ok"


def _slugify_supplier_id(supplier_name: str) -> str:
    """Normalize a supplier display name into a deterministic Firestore ID slug."""
    slug = re.sub(r"[^a-z0-9]+", "_", supplier_name.strip().lower()).strip("_")
    return slug or "unknown_supplier"


def _decode_base64_image(image_b64: str) -> tuple[bytes, str]:
    """Strip an optional data URI prefix and decode base64 image bytes."""
    if not isinstance(image_b64, str) or not image_b64.strip():
        raise ValueError("image_b64 must be a non-empty base64 string")

    raw_b64 = image_b64.strip()
    mime_type = "image/jpeg"
    match = _DATA_URI_RE.match(raw_b64)
    if match:
        mime_type = match.group("mime").strip() or "image/jpeg"
        raw_b64 = match.group("data").strip()

    try:
        image_bytes = base64.b64decode(raw_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 image payload") from exc

    if not image_bytes:
        raise ValueError("Decoded image payload is empty")

    return image_bytes, mime_type


async def get_stock_status(
    shop_id: str,
    item_query: str,
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Look up current stock, days left, and alert severity for a Hinglish/English item."""
    shop_id = resolve_shop_id(shop_id, tool_context)
    services = get_services()
    sku, match_score = await services.firestore.resolve_sku(shop_id, item_query)
    if sku is None:
        logger.info(
            "Stock status lookup found no matching SKU",
            extra={"shop_id": shop_id, "item_query": item_query},
        )
        return {
            "found": False,
            "item_query": item_query,
            "message": f"No matching item found for '{item_query}'.",
        }

    alert_level = _compute_alert_level(sku)
    logger.info(
        "Resolved stock status",
        extra={
            "shop_id": shop_id,
            "sku_id": sku.sku_id,
            "alert_level": alert_level,
            "match_score": match_score,
        },
    )
    return {
        "found": True,
        "sku_id": sku.sku_id,
        "name": sku.name,
        "current_qty": sku.current_qty,
        "unit": sku.unit,
        "days_left": sku.days_left,
        "reorder_threshold": sku.reorder_threshold,
        "avg_daily_burn": sku.avg_daily_burn,
        "alert_level": alert_level,
        "last_cost_price": sku.last_cost_price,
        "last_supplier_name": sku.last_supplier_name,
        "match_score": match_score,
    }


async def update_stock(
    shop_id: str,
    item_query: str,
    qty_delta: float,
    reason: str,
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Atomically adjust inventory quantity (negative for sales, positive for restock)."""
    shop_id = resolve_shop_id(shop_id, tool_context)
    services = get_services()
    sku, _ = await services.firestore.resolve_sku(shop_id, item_query)
    if sku is None:
        return {
            "updated": False,
            "found": False,
            "item_query": item_query,
            "message": f"No matching item found for '{item_query}'.",
        }

    updated_sku = await services.firestore.update_stock_atomic(
        shop_id=shop_id,
        sku_id=sku.sku_id,
        qty_delta=qty_delta,
        reason=reason,
    )

    await services.pubsub.publish_event(
        "inventory.updated",
        shop_id,
        {
            "sku_id": updated_sku.sku_id,
            "sku_name": updated_sku.name,
            "qty_delta": qty_delta,
            "new_qty": updated_sku.current_qty,
            "unit": updated_sku.unit,
            "unit_price_inr": updated_sku.last_cost_price,
            "reason": reason,
        },
    )

    result: dict[str, Any] = {
        "updated": True,
        "sku_id": updated_sku.sku_id,
        "name": updated_sku.name,
        "qty_delta": qty_delta,
        "current_qty": updated_sku.current_qty,
        "unit": updated_sku.unit,
        "days_left": updated_sku.days_left,
        "reason": reason,
    }
    emit_ui_event("STOCK_UPDATED", result, tool_context=tool_context)
    logger.info(
        "Updated stock via clerk tool",
        extra={
            "shop_id": shop_id,
            "sku_id": updated_sku.sku_id,
            "qty_delta": qty_delta,
            "current_qty": updated_sku.current_qty,
            "reason": reason,
        },
    )
    return result


async def record_khata_entry(
    shop_id: str,
    customer_name: str,
    amount_inr: float,
    entry_type: str,
    note: str = "",
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Record a customer credit ('credit') or repayment ('payment') in the khata ledger."""
    normalized_type = entry_type.strip().lower()
    if normalized_type not in ("credit", "payment"):
        raise ValueError(f"Invalid entry_type '{entry_type}'; must be 'credit' or 'payment'")
    if amount_inr <= 0:
        raise ValueError("amount_inr must be greater than 0")

    shop_id = resolve_shop_id(shop_id, tool_context)
    services = get_services()
    customer, _ = await services.firestore.resolve_customer(shop_id, customer_name)
    if customer is None:
        return {
            "recorded": False,
            "found": False,
            "customer_name": customer_name,
            "message": f"No matching khata customer found for '{customer_name}'.",
        }

    validated_type: KhataEntryType = "credit" if normalized_type == "credit" else "payment"
    updated_customer, entry = await services.firestore.record_khata_entry_atomic(
        shop_id=shop_id,
        customer_id=customer.customer_id,
        amount_inr=amount_inr,
        entry_type=validated_type,
        note=note,
    )

    await services.pubsub.publish_event(
        "khata.updated",
        shop_id,
        {
            "customer_id": updated_customer.customer_id,
            "customer_name": updated_customer.customer_name,
            "entry_id": entry.entry_id,
            "entry_type": entry.entry_type,
            "amount_inr": entry.amount_inr,
            "balance_due_inr": updated_customer.balance_due_inr,
            "note": entry.note,
        },
    )

    logger.info(
        "Recorded khata entry",
        extra={
            "shop_id": shop_id,
            "customer_id": updated_customer.customer_id,
            "entry_id": entry.entry_id,
            "entry_type": entry.entry_type,
            "amount_inr": entry.amount_inr,
            "balance_due_inr": updated_customer.balance_due_inr,
        },
    )
    return {
        "recorded": True,
        "customer_id": updated_customer.customer_id,
        "customer_name": updated_customer.customer_name,
        "entry_id": entry.entry_id,
        "entry_type": entry.entry_type,
        "amount_inr": entry.amount_inr,
        "balance_due_inr": updated_customer.balance_due_inr,
        "note": entry.note,
    }


async def extract_bill_with_gemini(
    image_bytes: bytes,
    mime_type: str = "image/jpeg",
    ocr_extractor: OcrExtractor | None = None,
) -> ParsedBillSchema:
    """Extract structured supplier invoice fields from bill image bytes via Gemini."""
    if ocr_extractor is not None:
        return await ocr_extractor(image_bytes, mime_type)

    settings = get_settings()
    if settings.GOOGLE_GENAI_USE_VERTEXAI:
        client = genai.Client(
            vertexai=True,
            project=settings.GCP_PROJECT_ID,
            location=settings.VERTEX_SPECIALIST_LOCATION,
        )
    else:
        client = genai.Client(api_key=settings.GOOGLE_API_KEY)

    prompt = (
        "Extract the supplier name, invoice date (YYYY-MM-DD), total amount in INR, "
        "and all line items (sku_query, qty, unit, unit_price_inr) from this Indian "
        "wholesale supplier bill image."
    )
    response = await client.aio.models.generate_content(
        model=settings.SPECIALIST_MODEL_ID,
        contents=[
            prompt,
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
        ],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=ParsedBillSchema,
        ),
    )

    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, ParsedBillSchema):
        return parsed
    if parsed is not None:
        return ParsedBillSchema.model_validate(parsed)

    text = getattr(response, "text", None)
    if not text:
        raise ValueError("Gemini bill OCR returned an empty response")
    return ParsedBillSchema.model_validate_json(text)


async def scan_supplier_bill(
    shop_id: str,
    image_b64: str,
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Upload a supplier bill image, run structured Gemini OCR, and restock matched SKUs."""
    image_bytes, mime_type = _decode_base64_image(image_b64)
    shop_id = resolve_shop_id(shop_id, tool_context)
    invoice_id = f"inv_{uuid.uuid4().hex[:12]}"
    services = get_services()

    gcs_uri = await services.storage.upload_bill_image(
        shop_id,
        invoice_id,
        image_bytes,
        content_type=mime_type,
    )

    if mime_type == "image/jpeg":
        parsed = await extract_bill_with_gemini(image_bytes)
    else:
        parsed = await extract_bill_with_gemini(image_bytes, mime_type=mime_type)

    supplier_name = parsed.supplier_name.strip() or "Unknown Supplier"
    supplier_id = _slugify_supplier_id(supplier_name)
    invoice_date = parsed.invoice_date.strip() or date.today().isoformat()

    updated_skus: list[str] = []
    unmatched_items: list[str] = []
    invoice_items: list[InvoiceItem] = []

    for item in parsed.items:
        sku, _ = await services.firestore.resolve_sku(shop_id, item.sku_query)
        if sku is None:
            unmatched_items.append(item.sku_query)
            continue

        updated_sku = await services.firestore.update_stock_atomic(
            shop_id=shop_id,
            sku_id=sku.sku_id,
            qty_delta=item.qty,
            reason=f"bill_scan:{invoice_id}",
            last_cost_price=item.unit_price_inr,
            last_supplier_id=supplier_id,
            last_supplier_name=supplier_name,
        )
        await services.pubsub.publish_event(
            "inventory.updated",
            shop_id,
            {
                "sku_id": updated_sku.sku_id,
                "sku_name": updated_sku.name,
                "qty_delta": item.qty,
                "new_qty": updated_sku.current_qty,
                "unit": updated_sku.unit,
                "unit_price_inr": item.unit_price_inr,
                "reason": f"bill_scan:{invoice_id}",
            },
        )
        updated_skus.append(updated_sku.sku_id)
        invoice_items.append(
            InvoiceItem(
                sku_id=updated_sku.sku_id,
                sku_name=updated_sku.name,
                qty=item.qty,
                unit=item.unit or updated_sku.unit,
                unit_price_inr=item.unit_price_inr,
            )
        )

    computed_total = round(
        sum(item.qty * item.unit_price_inr for item in parsed.items),
        2,
    )
    total_inr = parsed.total_inr if parsed.total_inr is not None else computed_total

    invoice = Invoice(
        invoice_id=invoice_id,
        supplier_id=supplier_id,
        supplier_name=supplier_name,
        invoice_date=invoice_date,
        gcs_image_uri=gcs_uri,
        items=invoice_items,
        total_inr=total_inr,
    )
    await services.firestore.save_invoice(shop_id, invoice)

    result: dict[str, Any] = {
        "invoice": invoice.model_dump(mode="json"),
        "updated_skus": updated_skus,
        "unmatched_items": unmatched_items,
    }
    emit_ui_event("BILL_SCANNED", result, tool_context=tool_context)
    logger.info(
        "Scanned supplier bill",
        extra={
            "shop_id": shop_id,
            "invoice_id": invoice_id,
            "supplier_id": supplier_id,
            "updated_sku_count": len(updated_skus),
            "unmatched_count": len(unmatched_items),
            "total_inr": total_inr,
        },
    )
    return result
