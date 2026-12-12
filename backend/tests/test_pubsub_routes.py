"""Unit and FastAPI route tests for internal Pub/Sub push event handling."""

from __future__ import annotations

import base64
import json
from datetime import date

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.pubsub_routes import (
    get_sheets_client,
    process_parchi_event,
    router as pubsub_router,
    set_sheets_client,
)
from app.config import Settings
from app.schemas.protocol import ParchiEvent
from app.services.bigquery_client import BigQueryClient
from app.services.firestore_client import FirestoreClient
from app.services.sheets_client import SheetsClient
from app.tools import configure_services, reset_services


def _encode_b64(data: bytes | str) -> str:
    raw = data.encode("utf-8") if isinstance(data, str) else data
    return base64.b64encode(raw).decode("ascii")


@pytest.fixture
def pubsub_test_env(test_settings: Settings) -> tuple[SheetsClient, BigQueryClient, TestClient]:
    """Configure isolated in-memory ToolServices, SheetsClient, and FastAPI TestClient."""
    fs = FirestoreClient(settings=test_settings, use_in_memory=True)
    bq = BigQueryClient(settings=test_settings, use_in_memory=True)
    configure_services(settings=test_settings, firestore=fs, bigquery=bq)

    sheets = SheetsClient(settings=test_settings)
    set_sheets_client(sheets)

    app = FastAPI()
    app.include_router(pubsub_router)
    client = TestClient(app)

    try:
        yield sheets, bq, client
    finally:
        set_sheets_client(None)
        reset_services()


@pytest.mark.asyncio
async def test_process_inventory_sale_updates_stock_log_and_bigquery(
    pubsub_test_env: tuple[SheetsClient, BigQueryClient, TestClient],
) -> None:
    """Negative qty_delta appends StockLog and streams a SalesDailyRow to BigQuery."""
    sheets, bq, _ = pubsub_test_env
    event = ParchiEvent(
        event_type="inventory.updated",
        shop_id="shop_demo_01",
        payload={
            "sku_id": "mustard_oil_1l",
            "sku_name": "Fortune Mustard Oil 1L",
            "qty_delta": -3,
            "new_qty": 4,
            "unit_price_inr": 148.5,
            "reason": "customer_sale",
        },
    )

    details = await process_parchi_event(event)

    assert details["bigquery_rows_inserted"] == 1
    assert len(sheets.recorded_rows) == 1
    tab, row = sheets.recorded_rows[0]
    assert tab == "StockLog"
    assert row[1:] == [
        "shop_demo_01",
        "mustard_oil_1l",
        "Fortune Mustard Oil 1L",
        -3.0,
        4.0,
        "customer_sale",
    ]

    assert len(bq._memory_rows) == 1
    sale = bq._memory_rows[0]
    assert sale.shop_id == "shop_demo_01"
    assert sale.sale_date == date.today().isoformat()
    assert sale.sku_id == "mustard_oil_1l"
    assert sale.sku_name == "Fortune Mustard Oil 1L"
    assert sale.qty_sold == 3.0
    assert sale.revenue_inr == 445.5


@pytest.mark.asyncio
async def test_process_inventory_restock_skips_bigquery_sales(
    pubsub_test_env: tuple[SheetsClient, BigQueryClient, TestClient],
) -> None:
    """Positive qty_delta appends StockLog without inserting BigQuery sales rows."""
    sheets, bq, _ = pubsub_test_env
    event = ParchiEvent(
        event_type="inventory.updated",
        shop_id="shop_demo_01",
        payload={
            "sku_id": "cheeni_1kg",
            "sku_name": "Sugar / Cheeni",
            "qty_delta": 20,
            "new_qty": 38,
            "unit_price_inr": 42.0,
            "reason": "bill_scan:inv_001",
        },
    )

    details = await process_parchi_event(event)

    assert details["bigquery_rows_inserted"] == 0
    assert len(sheets.recorded_rows) == 1
    assert sheets.recorded_rows[0][0] == "StockLog"
    assert len(bq._memory_rows) == 0


@pytest.mark.asyncio
async def test_process_order_confirmed_and_khata_updated(
    pubsub_test_env: tuple[SheetsClient, BigQueryClient, TestClient],
) -> None:
    """order.confirmed and khata.updated append rows to Orders and Khata tabs."""
    sheets, _, _ = pubsub_test_env

    order_event = ParchiEvent(
        event_type="order.confirmed",
        shop_id="shop_demo_01",
        payload={
            "order_id": "ord_draft_1_sharma",
            "draft_id": "draft_1",
            "supplier_name": "Sharma Wholesale",
            "total_inr": 2115.0,
            "savings_inr": 105.0,
            "dispatch_channel": "whatsapp",
            "dispatch_status": "MOCK_DISPATCHED",
        },
    )
    khata_event = ParchiEvent(
        event_type="khata.updated",
        shop_id="shop_demo_01",
        payload={
            "user_id": "sharma_wholesale",
            "user_name": "Sharma Wholesale",
            "entry_type": "credit",
            "amount_inr": 250.0,
            "balance_due_inr": 3050.0,
            "note": "atta + tel payable",
        },
    )

    await process_parchi_event(order_event)
    await process_parchi_event(khata_event)

    assert len(sheets.recorded_rows) == 2
    order_tab, order_row = sheets.recorded_rows[0]
    assert order_tab == "Orders"
    assert order_row[1:] == [
        "shop_demo_01",
        "ord_draft_1_sharma",
        "draft_1",
        "Sharma Wholesale",
        2115.0,
        105.0,
        "whatsapp",
        "MOCK_DISPATCHED",
    ]

    khata_tab, khata_row = sheets.recorded_rows[1]
    assert khata_tab == "Khata"
    assert khata_row[1:] == [
        "shop_demo_01",
        "sharma_wholesale",
        "Sharma Wholesale",
        "credit",
        250.0,
        3050.0,
        "atta + tel payable",
    ]


def test_pubsub_push_route_processes_valid_envelope(
    pubsub_test_env: tuple[SheetsClient, BigQueryClient, TestClient],
) -> None:
    """POST /internal/pubsub/events decodes Pub/Sub push payload and returns 200."""
    sheets, bq, client = pubsub_test_env
    assert get_sheets_client() is sheets

    event = ParchiEvent(
        event_type="inventory.updated",
        shop_id="shop_demo_01",
        payload={
            "sku_id": "atta_5kg",
            "sku_name": "Aashirvaad Atta 5 kg",
            "qty_delta": -2,
            "new_qty": 4,
            "unit_price_inr": 240.0,
            "reason": "voice_sale",
        },
    )
    envelope = {
        "message": {
            "data": _encode_b64(event.model_dump_json()),
            "messageId": "msg-123",
            "attributes": {"event_type": "inventory.updated"},
        },
        "subscription": "projects/parchi-test/subscriptions/parchi-events-push",
    }

    resp = client.post("/internal/pubsub/events", json=envelope)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "processed"
    assert body["event_type"] == "inventory.updated"
    assert body["shop_id"] == "shop_demo_01"
    assert body["details"]["bigquery_rows_inserted"] == 1
    assert len(sheets.recorded_rows) == 1
    assert len(bq._memory_rows) == 1


@pytest.mark.parametrize(
    "bad_data",
    [
        "!!!not-base64!!!",
        _encode_b64(b"\xff\xfe\xfd"),
        _encode_b64("{not json"),
        _encode_b64(json.dumps({"event_type": "unknown.event", "shop_id": "shop_demo_01"})),
        _encode_b64(json.dumps({"event_type": "khata.updated"})),
    ],
)
def test_pubsub_push_route_rejects_invalid_payloads(
    pubsub_test_env: tuple[SheetsClient, BigQueryClient, TestClient],
    bad_data: str,
) -> None:
    """POST /internal/pubsub/events returns HTTP 400 on invalid base64 or schema."""
    _, _, client = pubsub_test_env
    resp = client.post(
        "/internal/pubsub/events",
        json={"message": {"data": bad_data, "messageId": "bad-msg"}},
    )
    assert resp.status_code == 400
