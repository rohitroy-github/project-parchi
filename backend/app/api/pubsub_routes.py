"""Internal Cloud Pub/Sub push endpoint and async Sheets/BigQuery event processor."""

from __future__ import annotations

import base64
import binascii
from datetime import date
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field, ValidationError

from app.config import get_logger
from app.schemas.domain import SalesDailyRow
from app.schemas.protocol import ParchiEvent, ParchiEventType, PubSubPushEnvelope
from app.services.sheets_client import SheetsClient
from app.telemetry import traced_span
from app.tools import get_services

logger = get_logger(__name__)

router = APIRouter(tags=["pubsub"])

_sheets_client: SheetsClient | None = None


class PubSubProcessResponse(BaseModel):
    """Response returned by POST /internal/pubsub/events."""

    status: Literal["processed"] = "processed"
    event_type: ParchiEventType
    shop_id: str
    details: dict[str, Any] = Field(default_factory=dict)


def get_sheets_client() -> SheetsClient:
    """Return the active SheetsClient singleton, initializing lazily if needed."""
    global _sheets_client
    if _sheets_client is None:
        _sheets_client = SheetsClient(settings=get_services().settings)
    return _sheets_client


def set_sheets_client(client: SheetsClient | None) -> None:
    """Override or reset the active SheetsClient instance used by Pub/Sub handlers."""
    global _sheets_client
    _sheets_client = client


def _payload_str(payload: dict[str, Any], key: str, default: str = "") -> str:
    """Safely extract a string field from an event payload."""
    value = payload.get(key)
    return default if value is None else str(value)


def _payload_float(payload: dict[str, Any], key: str, default: float = 0.0) -> float:
    """Safely extract a float field from an event payload."""
    value = payload.get(key)
    return default if value is None else float(value)


def _decode_pubsub_event(encoded_data: str) -> ParchiEvent:
    """Decode base64-encoded UTF-8 JSON from Pub/Sub message.data into ParchiEvent."""
    if not isinstance(encoded_data, str) or not encoded_data.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Pub/Sub message.data must be a non-empty base64 string",
        )

    try:
        raw_bytes = base64.b64decode(encoded_data.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid base64 payload in Pub/Sub message.data: {exc}",
        ) from exc

    try:
        raw_json = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Pub/Sub message.data is not valid UTF-8: {exc}",
        ) from exc

    try:
        return ParchiEvent.model_validate_json(raw_json)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid ParchiEvent payload: {exc}",
        ) from exc


async def process_parchi_event(
    event: ParchiEvent,
    sheets_client: SheetsClient | None = None,
) -> dict[str, Any]:
    """Process a ParchiEvent by syncing Google Sheets tabs and BigQuery sales rows."""
    sheets = sheets_client or get_sheets_client()
    services = get_services()
    payload = event.payload

    with traced_span(
        "pubsub.process_parchi_event",
        attributes={"shop_id": event.shop_id, "event_type": event.event_type},
    ) as span:
        if event.event_type == "inventory.updated":
            sku_id = _payload_str(payload, "sku_id")
            sku_name = _payload_str(payload, "sku_name")
            qty_delta = _payload_float(payload, "qty_delta", 0.0)
            new_qty = _payload_float(payload, "new_qty", 0.0)
            reason = _payload_str(payload, "reason")

            sheets_result = await sheets.append_stock_log(
                shop_id=event.shop_id,
                sku_id=sku_id,
                sku_name=sku_name,
                qty_delta=qty_delta,
                new_qty=new_qty,
                reason=reason,
            )

            bq_rows_inserted = 0
            if qty_delta < 0:
                qty_sold = abs(qty_delta)
                unit_price = _payload_float(payload, "unit_price_inr", 0.0)
                sale_row = SalesDailyRow(
                    shop_id=event.shop_id,
                    sale_date=date.today().isoformat(),
                    sku_id=sku_id,
                    sku_name=sku_name,
                    qty_sold=qty_sold,
                    revenue_inr=round(qty_sold * unit_price, 2),
                )
                bq_rows_inserted = await services.bigquery.insert_sales_rows([sale_row])

            span.set_attribute("bigquery_rows_inserted", bq_rows_inserted)
            logger.info(
                "Processed inventory.updated event",
                extra={
                    "shop_id": event.shop_id,
                    "sku_id": sku_id,
                    "qty_delta": qty_delta,
                    "bigquery_rows_inserted": bq_rows_inserted,
                },
            )
            return {
                "sheets": sheets_result,
                "bigquery_rows_inserted": bq_rows_inserted,
            }

        if event.event_type == "order.confirmed":
            order_id = _payload_str(payload, "order_id")
            draft_id = _payload_str(payload, "draft_id")
            supplier_name = _payload_str(payload, "supplier_name")
            total_inr = _payload_float(payload, "total_inr", 0.0)
            savings_inr = _payload_float(payload, "savings_inr", 0.0)
            channel = _payload_str(payload, "dispatch_channel") or _payload_str(payload, "channel")
            dispatch_status = _payload_str(payload, "dispatch_status")

            sheets_result = await sheets.append_order_row(
                shop_id=event.shop_id,
                order_id=order_id,
                draft_id=draft_id,
                supplier_name=supplier_name,
                total_inr=total_inr,
                savings_inr=savings_inr,
                channel=channel,
                dispatch_status=dispatch_status,
            )
            logger.info(
                "Processed order.confirmed event",
                extra={
                    "shop_id": event.shop_id,
                    "order_id": order_id,
                    "draft_id": draft_id,
                    "supplier_name": supplier_name,
                },
            )
            return {"sheets": sheets_result}

        if event.event_type == "khata.updated":
            user_id = _payload_str(payload, "user_id") or _payload_str(payload, "customer_id")
            user_name = _payload_str(payload, "user_name") or _payload_str(payload, "customer_name")
            entry_type = _payload_str(payload, "entry_type")
            amount_inr = _payload_float(payload, "amount_inr", 0.0)
            balance_due_inr = _payload_float(payload, "balance_due_inr", 0.0)
            note = _payload_str(payload, "note")

            sheets_result = await sheets.append_khata_row(
                shop_id=event.shop_id,
                user_id=user_id,
                user_name=user_name,
                entry_type=entry_type,
                amount_inr=amount_inr,
                balance_due_inr=balance_due_inr,
                note=note,
            )
            logger.info(
                "Processed khata.updated event",
                extra={
                    "shop_id": event.shop_id,
                    "user_id": user_id,
                    "entry_type": entry_type,
                    "amount_inr": amount_inr,
                },
            )
            return {"sheets": sheets_result}

        raise ValueError(f"Unsupported ParchiEvent type: {event.event_type}")


@router.post("/internal/pubsub/events", response_model=PubSubProcessResponse)
async def handle_pubsub_push(envelope: PubSubPushEnvelope) -> dict[str, Any]:
    """Receive a Cloud Pub/Sub push envelope, validate ParchiEvent, and process it."""
    try:
        event = _decode_pubsub_event(envelope.message.data)
    except HTTPException as exc:
        logger.warning(
            "Rejected invalid Pub/Sub push payload",
            extra={
                "message_id": envelope.message.messageId,
                "subscription": envelope.subscription,
                "detail": exc.detail,
            },
        )
        raise

    details = await process_parchi_event(event)
    logger.info(
        "Completed Pub/Sub push event processing",
        extra={
            "message_id": envelope.message.messageId,
            "event_type": event.event_type,
            "shop_id": event.shop_id,
        },
    )
    return PubSubProcessResponse(
        status="processed",
        event_type=event.event_type,
        shop_id=event.shop_id,
        details=details,
    ).model_dump(mode="json")
