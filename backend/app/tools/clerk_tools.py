"""Clerk ADK tools for inventory lookup, stock updates, khata ledger, bill OCR and handwritten lists."""

from __future__ import annotations

import asyncio
import base64
import binascii
import math
import re
import uuid
from collections.abc import Awaitable, Callable
from datetime import date, datetime, timedelta, timezone
from typing import Any

from google import genai
from google.adk.tools import ToolContext
from google.genai import errors as genai_errors
from google.genai import types

from app.config import get_logger, get_settings
from app.schemas.domain import (
    AlertSeverity,
    Invoice,
    InvoiceItem,
    KhataEntryType,
    ParsedBillSchema,
    ParsedNoteSchema,
    SKU,
)
from app.tools import emit_ui_event, get_services, resolve_shop_id

logger = get_logger(__name__)

OcrExtractor = Callable[[bytes, str], Awaitable[ParsedBillSchema]]
NoteReader = Callable[[bytes, str], Awaitable[ParsedNoteSchema]]

_NOTE_PROMPT = (
    "This photo shows a handwritten list from an Indian kirana shop: stock to buy or stock "
    "received. It may be in Hindi (Devanagari), Hinglish or English, and may be messy. "
    "Read every line item. For each one give: item = the item name in simple Roman Hinglish "
    "as a shopkeeper would say it (for example atta, cheeni, maida, sarson tel, Parle-G); "
    "qty = the number written (0 if there is no number); unit = the unit written, normalised "
    "to one of kg, g, litre, ml, packet, piece, dozen, bori, or empty if none. Skip crossed-out "
    "lines, totals, dates, prices and anything that is not an item. If there is no handwritten "
    "list in the photo, return an empty items list."
)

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
    """Atomically adjust inventory quantity (negative for sales, positive for restock).

    Not for items of a photographed list (parchi): use `add_note_to_stock` for those.
    A restock that repeats an item of a parchi added in the last few minutes is
    refused with already_added=True, so the same list never goes in twice.
    """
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

    if qty_delta > 0:
        note_id = await _recent_note_with(shop_id, sku.sku_id, qty_delta)
        if note_id is not None:
            logger.warning(
                "Refused restock that repeats a parchi already added",
                extra={"shop_id": shop_id, "sku_id": sku.sku_id, "qty_delta": qty_delta, "note_id": note_id},
            )
            return {
                "updated": False,
                "already_added": True,
                "sku_id": sku.sku_id,
                "name": sku.name,
                "note_id": note_id,
                "message": (
                    f"NOT added: {sku.name} already came in from parchi {note_id} a few minutes ago, "
                    "so stock was left unchanged. Tell the shopkeeper nothing was added; if more "
                    "really arrived, they can change it on the Stock screen."
                ),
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


# A positive update_stock matching an item of a parchi stocked this recently is
# treated as the same list being added twice (the agent sometimes re-adds items).
NOTE_REPEAT_WINDOW = timedelta(minutes=15)


def _note_signature(note: dict[str, Any]) -> frozenset[tuple[str, float]]:
    """What a note adds to stock: (sku_id, qty in the SKU's unit) for each stocked line."""
    return frozenset(
        (str(item["sku_id"]), round(float(item["sku_qty"]), 6))
        for item in note.get("items", [])
        if item.get("sku_id") and item.get("sku_qty")
    )


async def _recent_same_note(shop_id: str, note: dict[str, Any]) -> str | None:
    """note_id of a different parchi with the same items stocked recently (a re-scan)."""
    signature = _note_signature(note)
    if not signature:
        return None
    since = datetime.now(timezone.utc) - NOTE_REPEAT_WINDOW
    for other in await get_services().firestore.list_notes_stocked_since(shop_id, since):
        if other.get("note_id") != note.get("note_id") and _note_signature(other) == signature:
            return str(other.get("note_id"))
    return None


async def _recent_note_with(shop_id: str, sku_id: str, qty: float) -> str | None:
    """note_id of a recently stocked parchi that added `qty` of `sku_id`, if any."""
    since = datetime.now(timezone.utc) - NOTE_REPEAT_WINDOW
    notes = await get_services().firestore.list_notes_stocked_since(shop_id, since)
    for note in notes:
        for item in note.get("items", []):
            if item.get("sku_id") != sku_id:
                continue
            # The agent may pass the list's own number (10 kg) or the converted one (2 packets).
            amounts = (item.get("sku_qty"), item.get("qty"))
            if any(a is not None and abs(float(a) - qty) < 1e-6 for a in amounts):
                return str(note.get("note_id"))
    return None


async def record_khata_entry(
    shop_id: str,
    user_name: str,
    amount_inr: float,
    entry_type: str,
    note: str = "",
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Record debt owed by this shopkeeper to a supplier or fellow shopkeeper.

    Args:
        shop_id: The active shop id.
        user_name: Supplier or fellow shopkeeper name/alias (e.g., 'Gupta Traders', 'Sharma Wholesale').
        amount_inr: Positive amount in INR.
        entry_type: 'credit' when this shopkeeper takes goods/credit on debt (increases payable balance),
            or 'payment' when this shopkeeper repays a supplier/shopkeeper (reduces payable balance).
        note: Optional memo describing the goods or payment.
    """
    normalized_type = entry_type.strip().lower()
    if normalized_type not in ("credit", "payment"):
        raise ValueError(f"Invalid entry_type '{entry_type}'; must be 'credit' or 'payment'")
    if amount_inr <= 0:
        raise ValueError("amount_inr must be greater than 0")

    shop_id = resolve_shop_id(shop_id, tool_context)
    services = get_services()
    khata_user, _ = await services.firestore.resolve_khata_user(shop_id, user_name)
    if khata_user is None:
        return {
            "recorded": False,
            "found": False,
            "user_name": user_name,
            "message": f"No matching supplier or shopkeeper khata account found for '{user_name}'.",
        }

    validated_type: KhataEntryType = "credit" if normalized_type == "credit" else "payment"
    updated_user, entry = await services.firestore.record_khata_entry_atomic(
        shop_id=shop_id,
        user_id=khata_user.user_id,
        amount_inr=amount_inr,
        entry_type=validated_type,
        note=note,
    )

    await services.pubsub.publish_event(
        "khata.updated",
        shop_id,
        {
            "user_id": updated_user.user_id,
            "user_name": updated_user.user_name,
            "party_type": updated_user.party_type,
            "entry_id": entry.entry_id,
            "entry_type": entry.entry_type,
            "amount_inr": entry.amount_inr,
            "balance_due_inr": updated_user.balance_due_inr,
            "note": entry.note,
        },
    )

    logger.info(
        "Recorded khata entry",
        extra={
            "shop_id": shop_id,
            "user_id": updated_user.user_id,
            "party_type": updated_user.party_type,
            "entry_id": entry.entry_id,
            "entry_type": entry.entry_type,
            "amount_inr": entry.amount_inr,
            "balance_due_inr": updated_user.balance_due_inr,
        },
    )
    return {
        "recorded": True,
        "user_id": updated_user.user_id,
        "user_name": updated_user.user_name,
        "party_type": updated_user.party_type,
        "entry_id": entry.entry_id,
        "entry_type": entry.entry_type,
        "amount_inr": entry.amount_inr,
        "balance_due_inr": updated_user.balance_due_inr,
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


# Written unit → (dimension, factor to kg / L / count).
_NOTE_UNITS: dict[str, tuple[str, float]] = {
    "kg": ("kg", 1.0), "kilo": ("kg", 1.0), "kgs": ("kg", 1.0), "किलो": ("kg", 1.0),
    "g": ("kg", 0.001), "gm": ("kg", 0.001), "gram": ("kg", 0.001), "grams": ("kg", 0.001),
    "litre": ("L", 1.0), "liter": ("L", 1.0), "l": ("L", 1.0), "ltr": ("L", 1.0),
    "ml": ("L", 0.001),
    "packet": ("count", 1.0), "packets": ("count", 1.0), "pkt": ("count", 1.0), "pack": ("count", 1.0),
    "piece": ("count", 1.0), "pieces": ("count", 1.0), "pc": ("count", 1.0), "pcs": ("count", 1.0),
    "dozen": ("count", 12.0),
}


def _note_qty_in_sku_units(qty: float, unit: str, sku: SKU) -> float | None:
    """Convert a written amount into the SKU's unit using its pack size.

    10 kg of a 5 kg packet → 2 packets (rounded up to whole packets); 2 packets of
    a 1 kg item sold by kg → 2 kg. None when the unit can't be converted (e.g. "bori").
    """
    if qty <= 0:
        return None
    written = unit.strip().lower()
    if not written:
        return qty
    known = _NOTE_UNITS.get(written)
    if known is None:
        return None
    dimension, factor = known
    if sku.unit in ("kg", "L"):
        if dimension == sku.unit:
            return round(qty * factor, 3)
        if dimension == "count":
            return round(qty * factor * sku.pack_size, 3)
        return None
    # Sold in packets / pieces.
    if dimension == "count":
        return qty * factor
    packs = qty * factor / sku.pack_size
    return float(math.ceil(round(packs, 3)))


def _note_thinking(model_id: str) -> types.ThinkingConfig | None:
    """Low thinking for gemini-3.x models: reading a list needs no deep reasoning."""
    if model_id.startswith("gemini-3"):
        return types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW)
    return None


class NoteReaderUnavailable(RuntimeError):
    """Every note-reading model timed out or was overloaded."""


async def read_note_with_gemini(
    image_bytes: bytes,
    mime_type: str = "image/jpeg",
    timeout_s: float | None = None,
) -> ParsedNoteSchema:
    """Read the line items of a handwritten kirana list from a photo via Gemini.

    Tries SPECIALIST_MODEL_ID, then NOTE_FALLBACK_MODEL_ID, each with a time limit:
    Gemini models are sometimes overloaded and hang instead of failing.
    """
    settings = get_settings()
    if settings.GOOGLE_GENAI_USE_VERTEXAI:
        client = genai.Client(
            vertexai=True,
            project=settings.GCP_PROJECT_ID,
            location=settings.VERTEX_SPECIALIST_LOCATION,
        )
    else:
        client = genai.Client(api_key=settings.GOOGLE_API_KEY)

    models = [settings.SPECIALIST_MODEL_ID]
    if settings.NOTE_FALLBACK_MODEL_ID and settings.NOTE_FALLBACK_MODEL_ID not in models:
        models.append(settings.NOTE_FALLBACK_MODEL_ID)
    limit = timeout_s if timeout_s is not None else settings.NOTE_READ_TIMEOUT_S

    for model in models:
        try:
            return await asyncio.wait_for(
                _read_note_once(client, model, image_bytes, mime_type), timeout=limit
            )
        except (asyncio.TimeoutError, genai_errors.ServerError) as exc:
            logger.warning(
                "Note reading model busy; trying the next one",
                extra={"model": model, "error": str(exc)[:200] or type(exc).__name__},
            )
    raise NoteReaderUnavailable("Gemini is busy; the list could not be read. Please try again.")


async def _read_note_once(
    client: genai.Client,
    model: str,
    image_bytes: bytes,
    mime_type: str,
) -> ParsedNoteSchema:
    """One structured-output call to one model."""
    response = await client.aio.models.generate_content(
        model=model,
        contents=[
            _NOTE_PROMPT,
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
        ],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=ParsedNoteSchema,
            thinking_config=_note_thinking(model),
        ),
    )

    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, ParsedNoteSchema):
        return parsed
    if parsed is not None:
        return ParsedNoteSchema.model_validate(parsed)

    text = getattr(response, "text", None)
    if not text:
        raise ValueError("Gemini note reading returned an empty response")
    return ParsedNoteSchema.model_validate_json(text)


async def read_handwritten_note(
    shop_id: str,
    image_b64: str,
    note_reader: NoteReader | None = None,
) -> dict[str, Any]:
    """Read a handwritten list photo and match each line to a shop SKU. Changes nothing.

    The shopkeeper then chooses what to do with the list (add it to stock, or order it
    at the best price), which goes through the voice agent's usual tools.
    """
    image_bytes, mime_type = _decode_base64_image(image_b64)
    note_id = f"note_{uuid.uuid4().hex[:6]}"
    reader = note_reader or read_note_with_gemini
    parsed = await reader(image_bytes, mime_type)
    services = get_services()

    items: list[dict[str, Any]] = []
    unmatched_items: list[str] = []
    for line in parsed.items:
        name = line.item.strip()
        if not name:
            continue
        entry: dict[str, Any] = {"item": name, "qty": line.qty, "unit": line.unit.strip()}
        sku, _ = await services.firestore.resolve_sku(shop_id, name)
        if sku is None:
            unmatched_items.append(name)
        else:
            entry.update(
                sku_id=sku.sku_id,
                sku_name=sku.name,
                current_qty=sku.current_qty,
                sku_unit=sku.unit,
                sku_qty=_note_qty_in_sku_units(line.qty, line.unit, sku),
            )
        items.append(entry)

    result: dict[str, Any] = {
        "note_id": note_id,
        "items": items,
        "unmatched_items": unmatched_items,
    }
    await services.firestore.save_note(shop_id, note_id, result)
    logger.info(
        "Read handwritten note",
        extra={
            "shop_id": shop_id,
            "note_id": note_id,
            "item_count": len(items),
            "unmatched_count": len(unmatched_items),
        },
    )
    return result


async def add_note_to_stock(
    shop_id: str,
    note_id: str,
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Add every stocked item of a photographed handwritten list (parchi) to inventory.

    Call this ONCE when the shopkeeper asks to add a parchi (note_id like "note_ab12cd")
    to stock. Quantities are already converted to each item's unit (10 kg atta → 2
    packets). Calling again for the same note_id adds nothing and returns
    already_added=True; so does a re-scan of a list added in the last few minutes.
    Items the shop doesn't stock are returned in `skipped`.
    """
    shop_id = resolve_shop_id(shop_id, tool_context)
    services = get_services()
    saved = await services.firestore.get_note(shop_id, note_id)
    if saved is not None and not saved.get("stocked"):
        duplicate_of = await _recent_same_note(shop_id, saved)
        if duplicate_of is not None:
            logger.warning(
                "Refused a re-scanned parchi already added",
                extra={"shop_id": shop_id, "note_id": note_id, "duplicate_of": duplicate_of},
            )
            return {
                "added": False,
                "already_added": True,
                "note_id": note_id,
                "duplicate_of": duplicate_of,
                "message": (
                    f"NOT added: the same list (parchi {duplicate_of}) was added to stock a few "
                    "minutes ago, so stock was left unchanged."
                ),
            }
    try:
        note = await services.firestore.claim_note_for_stock(shop_id, note_id)
    except LookupError:
        return {"added": False, "note_id": note_id, "message": f"No parchi found with id '{note_id}'."}
    if note is None:
        return {
            "added": False,
            "already_added": True,
            "note_id": note_id,
            "message": "This parchi was already added to stock; nothing was added again.",
        }

    added: list[dict[str, Any]] = []
    skipped: list[str] = []
    for item in note.get("items", []):
        sku_id, qty = item.get("sku_id"), item.get("sku_qty")
        if not sku_id or not qty or qty <= 0:
            skipped.append(item.get("item", ""))
            continue
        reason = f"note:{note_id}"
        updated_sku = await services.firestore.update_stock_atomic(
            shop_id=shop_id, sku_id=sku_id, qty_delta=qty, reason=reason
        )
        await services.pubsub.publish_event(
            "inventory.updated",
            shop_id,
            {
                "sku_id": updated_sku.sku_id,
                "sku_name": updated_sku.name,
                "qty_delta": qty,
                "new_qty": updated_sku.current_qty,
                "unit": updated_sku.unit,
                "unit_price_inr": updated_sku.last_cost_price,
                "reason": reason,
            },
        )
        entry = {
            "updated": True,
            "sku_id": updated_sku.sku_id,
            "name": updated_sku.name,
            "qty_delta": qty,
            "current_qty": updated_sku.current_qty,
            "unit": updated_sku.unit,
            "days_left": updated_sku.days_left,
            "reason": reason,
        }
        emit_ui_event("STOCK_UPDATED", entry, tool_context=tool_context)
        added.append(entry)

    logger.info(
        "Added handwritten note to stock",
        extra={"shop_id": shop_id, "note_id": note_id, "added": len(added), "skipped": len(skipped)},
    )
    return {"added": True, "note_id": note_id, "items": added, "skipped": skipped}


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

    # Temporarily disable bill image storage; restore this call when uploads are enabled.
    # gcs_uri = await services.storage.upload_bill_image(
    #     shop_id, invoice_id, image_bytes, content_type=mime_type
    # )
    gcs_uri = None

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
