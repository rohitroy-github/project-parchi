"""Two-phase procurement tools for quote comparison, draft staging, and atomic execution."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from google.adk.tools import ToolContext

from app.config import get_logger
from app.schemas.domain import (
    ConfirmedOrder,
    Invoice,
    OrderDraft,
    OrderDraftLineItem,
    SKU,
    SupplierOrderGroup,
    SupplierQuote,
    utc_now,
)
from app.services.firestore_client import (
    DocumentNotFoundError,
    DraftExpiredError,
    DraftStateError,
)
from app.tools import emit_ui_event, get_services, resolve_session_id, resolve_shop_id

logger = get_logger(__name__)

_DRAFT_TTL_MINUTES = 5


def _invoice_sort_key(invoice: Invoice) -> tuple[str, datetime]:
    """Return chronological sort key for invoices (newest first when reversed)."""
    created = invoice.created_at
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    else:
        created = created.astimezone(timezone.utc)
    return (invoice.invoice_date, created)


def _build_latest_invoice_index(invoices: list[Invoice]) -> dict[str, tuple[float, str]]:
    """Map sku_id -> (unit_price_inr, supplier_name) from the most recent prior invoice."""
    latest: dict[str, tuple[float, str]] = {}
    for invoice in sorted(invoices, key=_invoice_sort_key, reverse=True):
        for item in invoice.items:
            if item.sku_id not in latest:
                latest[item.sku_id] = (item.unit_price_inr, invoice.supplier_name)
    return latest


def _select_best_quote(quotes: list[SupplierQuote]) -> SupplierQuote:
    """Select optimal quote by lowest unit price, fastest ETA, then longest credit period."""
    return min(
        quotes,
        key=lambda q: (q.price, q.delivery_eta_days, -q.credit_days),
    )


async def stage_best_price_order(
    shop_id: str,
    session_id: str,
    items: list[dict],
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Compare supplier quotes and stage a pending order draft awaiting shopkeeper confirmation.

    Resolves each requested item (by ``sku_id`` or Hinglish ``item_query``), compares today's
    supplier quotes against the most recent prior invoice price, groups line items by supplier,
    persists an ``AWAITING_CONFIRMATION`` draft in Firestore, and emits ``ORDER_DRAFT_CREATED``.
    Never dispatches external orders.

    Args:
        shop_id: The active shop id.
        session_id: The active voice session id.
        items: One object per item, e.g. ``[{"item_query": "sarson tel", "qty": 15},
            {"item_query": "cheeni", "qty": 20}]``. ``item_query`` is the item as the
            shopkeeper said it (or pass ``sku_id``); ``qty`` is in the item's own unit.
    """
    shop_id = resolve_shop_id(shop_id, tool_context)
    session_id = resolve_session_id(session_id, tool_context) or session_id
    services = get_services()
    firestore = services.firestore

    invoices = await firestore.list_invoices(shop_id)
    latest_invoice_prices = _build_latest_invoice_index(invoices)

    unmatched_items: list[str] = []
    grouped: dict[str, dict[str, Any]] = {}

    for raw_item in items:
        raw_sku_id = str(raw_item.get("sku_id") or "").strip()
        # `items` is schema-less for the model, so accept the key spellings it tends to use
        # (Gemini often sends {"item": ..., "quantity": ...} instead of item_query / qty).
        raw_query = str(
            raw_item.get("item_query") or raw_item.get("item") or raw_item.get("name") or ""
        ).strip()
        label = raw_query or raw_sku_id or "<empty>"

        try:
            qty = float(
                raw_item.get("qty") or raw_item.get("quantity") or raw_item.get("amount") or 0
            )
        except (TypeError, ValueError):
            unmatched_items.append(label)
            continue

        if qty <= 0:
            unmatched_items.append(label)
            continue

        sku: SKU | None = None
        if raw_sku_id:
            sku = await firestore.get_sku(shop_id, raw_sku_id)
        if sku is None and raw_query:
            sku, _ = await firestore.resolve_sku(shop_id, raw_query)

        if sku is None:
            unmatched_items.append(label)
            continue

        quotes = await firestore.list_quotes_for_sku(shop_id, sku.sku_id)
        if not quotes:
            logger.warning(
                "No supplier quotes found for SKU",
                extra={"shop_id": shop_id, "sku_id": sku.sku_id, "query": label},
            )
            unmatched_items.append(label)
            continue

        best_quote = _select_best_quote(quotes)
        quote_price = best_quote.price
        resolved_supplier_id = (
            best_quote.supplier_id or best_quote.vendor_id or best_quote.shop_id or best_quote.quote_id
        )
        last_price, last_supplier_name = latest_invoice_prices.get(
            sku.sku_id,
            (sku.last_cost_price, sku.last_supplier_name),
        )

        line_total_inr = round(quote_price * qty, 2)
        line_savings_inr = round(max(0.0, (last_price - quote_price) * qty), 2)

        line_item = OrderDraftLineItem(
            sku_id=sku.sku_id,
            sku_name=sku.name,
            qty=qty,
            unit=sku.unit,
            unit_price_inr=quote_price,
            last_price_inr=last_price,
            last_supplier_name=last_supplier_name,
            line_total_inr=line_total_inr,
            line_savings_inr=line_savings_inr,
        )

        bucket = grouped.setdefault(
            resolved_supplier_id,
            {
                "quote": best_quote,
                "items": [],
                "etas": [],
            },
        )
        bucket["items"].append(line_item)
        bucket["etas"].append(best_quote.delivery_eta_days)

    if not grouped:
        logger.warning(
            "Unable to stage order draft; no matched items with quotes",
            extra={"shop_id": shop_id, "unmatched_items": unmatched_items, "items": items},
        )
        return {
            "draft_id": None,
            "shop_id": shop_id,
            "status": "NO_MATCHING_ITEMS",
            "orders": [],
            "total_inr": 0.0,
            "total_savings_inr": 0.0,
            "expires_at": None,
            "unmatched_items": unmatched_items,
            "error": "No matching SKUs with active supplier quotes were found.",
        }

    order_groups: list[SupplierOrderGroup] = []
    for supplier_id, bucket in grouped.items():
        first_quote: SupplierQuote = bucket["quote"]
        group_items: list[OrderDraftLineItem] = bucket["items"]
        min_eta = min(bucket["etas"])
        subtotal_inr = round(sum(item.line_total_inr for item in group_items), 2)
        order_groups.append(
            SupplierOrderGroup(
                supplier_id=supplier_id,
                supplier_name=first_quote.supplier_name
                or (first_quote.seller.shop_name if first_quote.seller else "")
                or supplier_id,
                channel=first_quote.preferred_channel,
                contact_target=first_quote.contact_target
                or (first_quote.seller.phone if first_quote.seller else ""),
                items=group_items,
                subtotal_inr=subtotal_inr,
                delivery_eta_text=f"{min_eta} day(s)",
            )
        )

    now = utc_now()
    total_inr = round(sum(group.subtotal_inr for group in order_groups), 2)
    total_savings_inr = round(
        sum(item.line_savings_inr for group in order_groups for item in group.items),
        2,
    )
    draft = OrderDraft(
        draft_id=f"draft_{uuid.uuid4().hex[:12]}",
        shop_id=shop_id,
        status="AWAITING_CONFIRMATION",
        orders=order_groups,
        total_inr=total_inr,
        total_savings_inr=total_savings_inr,
        created_at=now,
        expires_at=now + timedelta(minutes=_DRAFT_TTL_MINUTES),
    )

    await firestore.create_order_draft(shop_id, draft)
    draft_payload = draft.model_dump(mode="json")

    emit_ui_event(
        "ORDER_DRAFT_CREATED",
        draft_payload,
        session_id=session_id,
        tool_context=tool_context,
    )

    logger.info(
        "Staged procurement order draft",
        extra={
            "shop_id": shop_id,
            "draft_id": draft.draft_id,
            "supplier_count": len(order_groups),
            "total_inr": total_inr,
            "total_savings_inr": total_savings_inr,
            "unmatched_count": len(unmatched_items),
        },
    )

    return {
        "draft_id": draft_payload["draft_id"],
        "shop_id": draft_payload["shop_id"],
        "status": draft_payload["status"],
        "orders": draft_payload["orders"],
        "total_inr": draft_payload["total_inr"],
        "total_savings_inr": draft_payload["total_savings_inr"],
        "expires_at": draft_payload["expires_at"],
        "unmatched_items": unmatched_items,
    }


async def execute_confirmed_order(
    shop_id: str,
    draft_id: str,
    confirmation_source: str = "voice",
    session_id: str | None = None,
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Atomically confirm a staged draft and dispatch supplier POs exactly once.

    Transitions ``pending_confirmations/{draft_id}`` from ``AWAITING_CONFIRMATION`` to
    ``CONFIRMED`` inside a Firestore transaction before calling any external comms or Gmail
    client. Missing, expired, or cancelled drafts return a structured error dict with
    ``confirmed=False`` and ``error_code`` (``DRAFT_NOT_FOUND``, ``DRAFT_EXPIRED``, or
    ``DRAFT_CANCELLED``) rather than raising, so live voice turns do not crash and callers
    can verify zero orders were created or dispatched. Repeated confirmations on an already
    confirmed draft return existing orders idempotently without re-dispatching.
    """
    shop_id = resolve_shop_id(shop_id, tool_context)
    session_id = resolve_session_id(session_id, tool_context) or session_id
    shop_id = resolve_shop_id(shop_id, tool_context)
    session_id = resolve_session_id(session_id, tool_context)
    services = get_services()
    firestore = services.firestore

    try:
        draft, already_confirmed = await firestore.confirm_order_draft_atomic(shop_id, draft_id)
    except DocumentNotFoundError as exc:
        logger.warning(
            "Order confirmation rejected: draft not found",
            extra={"shop_id": shop_id, "draft_id": draft_id, "error": str(exc)},
        )
        return {
            "confirmed": False,
            "error": str(exc),
            "error_code": "DRAFT_NOT_FOUND",
            "draft_id": draft_id,
        }
    except DraftExpiredError as exc:
        logger.warning(
            "Order confirmation rejected: draft expired",
            extra={"shop_id": shop_id, "draft_id": draft_id, "error": str(exc)},
        )
        return {
            "confirmed": False,
            "error": str(exc),
            "error_code": "DRAFT_EXPIRED",
            "draft_id": draft_id,
        }
    except DraftStateError as exc:
        logger.warning(
            "Order confirmation rejected: invalid draft state",
            extra={"shop_id": shop_id, "draft_id": draft_id, "error": str(exc)},
        )
        return {
            "confirmed": False,
            "error": str(exc),
            "error_code": "DRAFT_CANCELLED",
            "draft_id": draft_id,
        }

    if already_confirmed:
        existing_orders = await firestore.list_confirmed_orders(shop_id, draft_id=draft_id)
        logger.info(
            "Idempotent order confirmation hit; skipping re-dispatch",
            extra={
                "shop_id": shop_id,
                "draft_id": draft_id,
                "existing_orders_count": len(existing_orders),
            },
        )
        return {
            "confirmed": True,
            "already_confirmed": True,
            "draft_id": draft_id,
            "status": "CONFIRMED",
            "confirmation_source": confirmation_source,
            "orders": [order.model_dump(mode="json") for order in existing_orders],
            "total_inr": draft.total_inr,
            "total_savings_inr": draft.total_savings_inr,
        }

    confirmed_orders: list[ConfirmedOrder] = []
    for group in draft.orders:
        order_id = f"ord_{draft_id}_{group.supplier_id}"
        dispatch_res = await services.comms.dispatch_order(shop_id, order_id, draft_id, group)

        if group.channel != "gmail":
            await services.gmail.send_purchase_order(shop_id, order_id, draft_id, group)

        group_savings = round(sum(item.line_savings_inr for item in group.items), 2)
        confirmed_order = ConfirmedOrder(
            order_id=order_id,
            draft_id=draft_id,
            supplier_id=group.supplier_id,
            supplier_name=group.supplier_name,
            items=group.items,
            total_inr=group.subtotal_inr,
            savings_inr=group_savings,
            dispatch_channel=dispatch_res.channel,
            dispatch_status=dispatch_res.dispatch_status,
            external_ref=dispatch_res.external_ref,
        )
        await firestore.save_confirmed_order(shop_id, confirmed_order)
        confirmed_orders.append(confirmed_order)

        await services.pubsub.publish_event(
            "order.confirmed",
            shop_id,
            {
                **confirmed_order.model_dump(mode="json"),
                "confirmation_source": confirmation_source,
            },
        )

    serialized_orders = [order.model_dump(mode="json") for order in confirmed_orders]
    result = {
        "confirmed": True,
        "already_confirmed": False,
        "draft_id": draft_id,
        "status": "CONFIRMED",
        "confirmation_source": confirmation_source,
        "orders": serialized_orders,
        "total_inr": draft.total_inr,
        "total_savings_inr": draft.total_savings_inr,
    }

    emit_ui_event(
        "ORDER_DISPATCHED",
        {
            "draft_id": draft_id,
            "shop_id": shop_id,
            "status": "CONFIRMED",
            "confirmation_source": confirmation_source,
            "orders": serialized_orders,
            "total_inr": draft.total_inr,
            "total_savings_inr": draft.total_savings_inr,
        },
        session_id=session_id,
        tool_context=tool_context,
    )

    logger.info(
        "Confirmed and dispatched procurement orders",
        extra={
            "shop_id": shop_id,
            "draft_id": draft_id,
            "confirmation_source": confirmation_source,
            "orders_count": len(confirmed_orders),
            "total_inr": draft.total_inr,
            "total_savings_inr": draft.total_savings_inr,
        },
    )

    return result


async def cancel_order_draft(
    shop_id: str,
    draft_id: str,
    tool_context: ToolContext | None = None,
) -> dict[str, Any]:
    """Cancel a pending procurement order draft atomically in Firestore."""
    shop_id = resolve_shop_id(shop_id, tool_context)
    services = get_services()
    firestore = services.firestore

    try:
        draft = await firestore.cancel_order_draft_atomic(shop_id, draft_id)
    except (DocumentNotFoundError, DraftStateError) as exc:
        logger.warning(
            "Order cancellation rejected",
            extra={"shop_id": shop_id, "draft_id": draft_id, "error": str(exc)},
        )
        return {
            "cancelled": False,
            "error": str(exc),
            "draft_id": draft_id,
        }

    logger.info(
        "Cancelled procurement order draft",
        extra={"shop_id": shop_id, "draft_id": draft_id, "status": draft.status},
    )
    return {
        "cancelled": True,
        "draft_id": draft_id,
        "status": draft.status,
    }
