"""REST API endpoints for health, alerts, inventory, order confirmation, bill scanning and notes."""

from __future__ import annotations

import base64
import json
import re
import uuid

from fastapi import APIRouter, Body, HTTPException, Request, status
from pydantic import ValidationError

from app.config import get_logger, get_settings
from app.schemas.domain import Alert, SKU, utc_now
from app.schemas.protocol import (
    AlertsResponse,
    BillScanRequest,
    BillScanResponse,
    HealthResponse,
    InventoryResponse,
    NoteReadResponse,
    NoteStockResponse,
    OrderCancelResponse,
    OrderConfirmRequest,
    OrderConfirmResponse,
    OrdersListResponse,
    SKUCreateRequest,
    SKUUpdateRequest,
)
from app.telemetry import traced_span
from app.tools import get_services
from app.tools.clerk_tools import (
    NoteReaderUnavailable,
    add_note_to_stock,
    read_handwritten_note,
    scan_supplier_bill,
)
from app.tools.forecast_tools import get_stockout_risks
from app.tools.procurement_tools import cancel_order_draft, execute_confirmed_order

logger = get_logger(__name__)

router = APIRouter(tags=["rest"])


def _build_festival_banner(alerts: list[Alert], city: str) -> str | None:
    """Build a demand-spike banner when any SKU has an uplift note or critical severity."""
    has_uplift = any(bool(alert.uplift_note) for alert in alerts)
    has_critical = any(alert.severity == "critical" for alert in alerts)
    if has_uplift or has_critical:
        return f"Demand spike detected in {city} — prioritize critical restocks"
    return None


async def _extract_bill_image_b64(request: Request) -> str:
    """Extract base64-encoded bill image bytes from multipart/form-data or JSON."""
    content_type = request.headers.get("content-type", "").lower()
    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(
                status_code=400,
                detail="Missing 'file' upload in multipart/form-data request",
            )
        raw_bytes = await upload.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Uploaded bill file is empty")
        return base64.b64encode(raw_bytes).decode("ascii")

    try:
        raw_json = await request.json()
    except (json.JSONDecodeError, ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON payload") from exc

    try:
        payload = BillScanRequest.model_validate(raw_json)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=json.loads(exc.json())) from exc

    return payload.image_b64


@router.get("/health", response_model=HealthResponse)
async def health_check() -> HealthResponse:
    """Return service liveness status and active Gemini model configuration."""
    settings = get_settings()
    return HealthResponse(
        status="ok",
        live_model=settings.LIVE_MODEL_ID,
        specialist_model=settings.SPECIALIST_MODEL_ID,
        local_dev=settings.LOCAL_DEV,
    )


@router.get("/api/v1/shops/{shop_id}/alerts", response_model=AlertsResponse)
async def get_alerts(shop_id: str) -> AlertsResponse:
    """Return prioritized stockout alerts and an optional demand-spike banner for a shop."""
    settings = get_settings()
    with traced_span("rest.get_alerts", attributes={"shop_id": shop_id}):
        risk_report = await get_stockout_risks(shop_id)
        alerts = [Alert.model_validate(item) for item in risk_report.get("all_alerts", [])]
        festival_banner = _build_festival_banner(alerts, settings.DEFAULT_SHOP_CITY)
        logger.info(
            "Served shop alerts",
            extra={
                "shop_id": shop_id,
                "alerts_count": len(alerts),
                "has_banner": festival_banner is not None,
            },
        )
        return AlertsResponse(
            shop_id=shop_id,
            festival_banner=festival_banner,
            alerts=alerts,
        )


@router.get("/api/v1/shops/{shop_id}/inventory", response_model=InventoryResponse)
async def get_inventory(shop_id: str) -> InventoryResponse:
    """Return all inventory SKUs for a shop sorted by sku_id."""
    with traced_span("rest.get_inventory", attributes={"shop_id": shop_id}):
        items = await get_services().firestore.list_inventory(shop_id)
        items.sort(key=lambda sku: sku.sku_id)
        logger.info(
            "Served shop inventory",
            extra={"shop_id": shop_id, "total_count": len(items)},
        )
        return InventoryResponse(
            shop_id=shop_id,
            items=items,
            total_count=len(items),
        )


@router.post(
    "/api/v1/shops/{shop_id}/inventory",
    response_model=SKU,
    status_code=status.HTTP_201_CREATED,
)
async def create_inventory_item(shop_id: str, payload: SKUCreateRequest) -> SKU:
    """Create a new SKU under shops/{shop_id}/inventory."""
    firestore = get_services().firestore
    if payload.sku_id and payload.sku_id.strip():
        sku_id = payload.sku_id.strip()
    else:
        slug = re.sub(r"[^a-z0-9]+", "_", payload.name.strip().lower()).strip("_")
        sku_id = f"{slug[:24] or 'item'}_{uuid.uuid4().hex[:6]}"

    days_left = (
        round(payload.current_qty / payload.avg_daily_burn, 2)
        if payload.avg_daily_burn > 0
        else 0.0
    )
    aliases = list(dict.fromkeys([payload.name.strip().lower(), *(a.strip().lower() for a in payload.aliases if a.strip())]))
    sku = SKU(
        sku_id=sku_id,
        name=payload.name.strip(),
        aliases=aliases,
        unit=payload.unit,
        pack_size=payload.pack_size,
        current_qty=payload.current_qty,
        reorder_threshold=payload.reorder_threshold,
        avg_daily_burn=payload.avg_daily_burn,
        days_left=days_left,
        last_cost_price=payload.last_cost_price,
        last_supplier_id=payload.last_supplier_id,
        last_supplier_name=payload.last_supplier_name,
        updated_at=utc_now(),
    )
    return await firestore.upsert_sku(shop_id, sku)


@router.put("/api/v1/shops/{shop_id}/inventory/{sku_id}", response_model=SKU)
async def update_inventory_item(
    shop_id: str,
    sku_id: str,
    payload: SKUUpdateRequest,
) -> SKU:
    """Update an existing SKU under shops/{shop_id}/inventory/{sku_id}."""
    firestore = get_services().firestore
    existing = await firestore.get_sku(shop_id, sku_id)
    if existing is None:
        raise HTTPException(status_code=404, detail=f"SKU '{sku_id}' not found in shop '{shop_id}'")

    updates = payload.model_dump(exclude_unset=True)
    if "name" in updates and isinstance(updates["name"], str):
        updates["name"] = updates["name"].strip()
    updated = existing.model_copy(update={**updates, "updated_at": utc_now()})
    if updated.avg_daily_burn > 0:
        updated = updated.model_copy(
            update={"days_left": round(updated.current_qty / updated.avg_daily_burn, 2)}
        )
    return await firestore.upsert_sku(shop_id, updated)


@router.delete("/api/v1/shops/{shop_id}/inventory/{sku_id}")
async def delete_inventory_item(shop_id: str, sku_id: str) -> dict[str, object]:
    """Delete an SKU from shops/{shop_id}/inventory/{sku_id}."""
    deleted = await get_services().firestore.delete_sku(shop_id, sku_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=f"SKU '{sku_id}' not found in shop '{shop_id}'")
    return {"deleted": True, "sku_id": sku_id}


@router.get("/api/v1/shops/{shop_id}/orders", response_model=OrdersListResponse)
async def list_orders(shop_id: str) -> OrdersListResponse:
    """List confirmed purchase orders for a shop sorted newest first."""
    orders = await get_services().firestore.list_confirmed_orders(shop_id)
    orders.sort(key=lambda o: o.created_at, reverse=True)
    return OrdersListResponse(
        shop_id=shop_id,
        orders=orders,
        total_count=len(orders),
    )


@router.post(
    "/api/v1/shops/{shop_id}/orders/{draft_id}/confirm",
    response_model=OrderConfirmResponse,
)
async def confirm_order(
    shop_id: str,
    draft_id: str,
    body: OrderConfirmRequest | None = Body(default=None),
) -> OrderConfirmResponse:
    """Confirm a staged procurement draft atomically and dispatch supplier POs."""
    confirmation_source = body.confirmation_source if body is not None else "tap"
    with traced_span(
        "rest.confirm_order",
        attributes={
            "shop_id": shop_id,
            "draft_id": draft_id,
            "confirmation_source": confirmation_source,
        },
    ):
        result = await execute_confirmed_order(
            shop_id=shop_id,
            draft_id=draft_id,
            confirmation_source=confirmation_source,
        )
        if not result.get("confirmed", False):
            error_code = result.get("error_code")
            detail = result.get("error") or "Order draft cannot be confirmed"
            status_code = 404 if error_code == "DRAFT_NOT_FOUND" else 409
            logger.warning(
                "Order confirmation failed",
                extra={
                    "shop_id": shop_id,
                    "draft_id": draft_id,
                    "error_code": error_code,
                    "status_code": status_code,
                },
            )
            raise HTTPException(status_code=status_code, detail=detail)

        logger.info(
            "Order confirmed via REST",
            extra={
                "shop_id": shop_id,
                "draft_id": draft_id,
                "already_confirmed": result.get("already_confirmed", False),
                "confirmation_source": confirmation_source,
            },
        )
        return OrderConfirmResponse.model_validate(result)


@router.post(
    "/api/v1/shops/{shop_id}/orders/{draft_id}/cancel",
    response_model=OrderCancelResponse,
)
async def cancel_order(shop_id: str, draft_id: str) -> OrderCancelResponse:
    """Cancel a pending procurement order draft atomically."""
    with traced_span(
        "rest.cancel_order",
        attributes={"shop_id": shop_id, "draft_id": draft_id},
    ):
        result = await cancel_order_draft(shop_id=shop_id, draft_id=draft_id)
        if not result.get("cancelled", False):
            error = str(result.get("error", "")) or "Order draft cannot be cancelled"
            status_code = 404 if "not found" in error.lower() else 409
            logger.warning(
                "Order cancellation failed",
                extra={
                    "shop_id": shop_id,
                    "draft_id": draft_id,
                    "status_code": status_code,
                    "error": error,
                },
            )
            raise HTTPException(status_code=status_code, detail=error)

        logger.info(
            "Order draft cancelled via REST",
            extra={
                "shop_id": shop_id,
                "draft_id": draft_id,
                "status": result["status"],
            },
        )
        return OrderCancelResponse(
            draft_id=draft_id,
            status=result["status"],
            message="Order draft cancelled",
        )


@router.post("/api/v1/shops/{shop_id}/bills/scan", response_model=BillScanResponse)
async def scan_bill(shop_id: str, request: Request) -> BillScanResponse:
    """Scan a supplier bill via multipart upload or JSON base64 payload and restock SKUs."""
    with traced_span("rest.scan_bill", attributes={"shop_id": shop_id}):
        image_b64 = await _extract_bill_image_b64(request)
        try:
            result = await scan_supplier_bill(shop_id=shop_id, image_b64=image_b64)
        except ValueError as exc:
            logger.warning(
                "Bill scan rejected due to invalid input",
                extra={"shop_id": shop_id, "error": str(exc)},
            )
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        logger.info(
            "Bill scan completed via REST",
            extra={
                "shop_id": shop_id,
                "updated_skus": len(result.get("updated_skus", [])),
                "unmatched_items": len(result.get("unmatched_items", [])),
            },
        )
        return BillScanResponse.model_validate(result)


@router.post("/api/v1/shops/{shop_id}/notes/read", response_model=NoteReadResponse)
async def read_note(shop_id: str, request: Request) -> NoteReadResponse:
    """Read a photo of a handwritten list (multipart or JSON base64) and match it to stock.

    Nothing is changed: the app shows the list and the shopkeeper picks what to do next.
    """
    with traced_span("rest.read_note", attributes={"shop_id": shop_id}):
        image_b64 = await _extract_bill_image_b64(request)
        try:
            result = await read_handwritten_note(shop_id=shop_id, image_b64=image_b64)
        except ValueError as exc:
            logger.warning(
                "Note read rejected due to invalid input",
                extra={"shop_id": shop_id, "error": str(exc)},
            )
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except NoteReaderUnavailable as exc:
            logger.warning("Note read failed: Gemini busy", extra={"shop_id": shop_id})
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        return NoteReadResponse.model_validate(result)


@router.post(
    "/api/v1/shops/{shop_id}/notes/{note_id}/stock", response_model=NoteStockResponse
)
async def stock_note(shop_id: str, note_id: str) -> NoteStockResponse:
    """Add a read handwritten list to stock: only items the shop stocks, and only once.

    The app's "Add to stock" button calls this directly, so it never depends on the
    voice agent choosing the right tool. A repeat call returns already_added=True.
    """
    with traced_span("rest.stock_note", attributes={"shop_id": shop_id, "note_id": note_id}):
        result = await add_note_to_stock(shop_id=shop_id, note_id=note_id)
        if result.get("already_added"):
            return NoteStockResponse(note_id=note_id, already_added=True)
        if not result.get("added"):
            raise HTTPException(status_code=404, detail=f"Note '{note_id}' not found")
        return NoteStockResponse.model_validate(
            {"note_id": note_id, "items": result["items"], "skipped": result["skipped"]}
        )
