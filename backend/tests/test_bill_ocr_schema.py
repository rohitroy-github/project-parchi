"""Unit and integration tests for bill OCR schemas, clerk tools, and forecast tools."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.config import Settings
from app.schemas.domain import ParsedBillLineItem, ParsedBillSchema
from app.services.bigquery_client import BigQueryClient
from app.services.firestore_client import FirestoreClient
from app.tools import (
    configure_services,
    drain_session_events,
    register_session_queue,
    reset_services,
)
from app.tools import clerk_tools
from app.tools.clerk_tools import (
    get_stock_status,
    record_khata_entry,
    scan_supplier_bill,
    update_stock,
)
from app.tools.forecast_tools import get_stockout_risks


@pytest.fixture(autouse=True)
def _reset_tool_services() -> None:
    """Ensure ToolServices and session UI queues are isolated per test."""
    yield
    reset_services()


def test_parsed_bill_schema_valid_json_parses_cleanly() -> None:
    """Verify valid JSON payloads parse into ParsedBillSchema and ParsedBillLineItem."""
    line_item_json = json.dumps(
        {
            "sku_query": "sarson tel",
            "qty": 10,
            "unit": "L",
            "unit_price_inr": 140.0,
        }
    )
    line_item = ParsedBillLineItem.model_validate_json(line_item_json)
    assert line_item.sku_query == "sarson tel"
    assert line_item.qty == 10.0
    assert line_item.unit == "L"
    assert line_item.unit_price_inr == 140.0

    bill_json = json.dumps(
        {
            "supplier_name": "Sharma Wholesale",
            "invoice_date": "2026-12-05",
            "items": [
                {"sku_query": "sarson tel", "qty": 10, "unit": "L", "unit_price_inr": 140.0},
                {"sku_query": "cheeni", "qty": 25, "unit": "kg", "unit_price_inr": 41.5},
                {"sku_query": "promo sample", "qty": 1, "unit": "piece", "unit_price_inr": 0.0},
            ],
            "total_inr": 2437.5,
        }
    )
    parsed = ParsedBillSchema.model_validate_json(bill_json)
    assert parsed.supplier_name == "Sharma Wholesale"
    assert parsed.invoice_date == "2026-12-05"
    assert len(parsed.items) == 3
    assert parsed.items[2].unit_price_inr == 0.0
    assert parsed.total_inr == 2437.5


@pytest.mark.parametrize("bad_qty", [0, 0.0, -1, -5.5])
def test_parsed_bill_line_item_rejects_non_positive_qty(bad_qty: float) -> None:
    """Verify ParsedBillLineItem rejects zero or negative quantities."""
    payload = json.dumps(
        {
            "sku_query": "cheeni",
            "qty": bad_qty,
            "unit": "kg",
            "unit_price_inr": 42.0,
        }
    )
    with pytest.raises(ValidationError):
        ParsedBillLineItem.model_validate_json(payload)


@pytest.mark.parametrize("bad_price", [-0.01, -10, -140.0])
def test_parsed_bill_line_item_rejects_negative_unit_price(bad_price: float) -> None:
    """Verify ParsedBillLineItem rejects negative unit prices."""
    payload = json.dumps(
        {
            "sku_query": "sarson tel",
            "qty": 5,
            "unit": "L",
            "unit_price_inr": bad_price,
        }
    )
    with pytest.raises(ValidationError):
        ParsedBillLineItem.model_validate_json(payload)


def test_parsed_bill_schema_rejects_negative_total_inr() -> None:
    """Verify ParsedBillSchema rejects negative total_inr while allowing None."""
    valid_none = ParsedBillSchema.model_validate_json(
        json.dumps(
            {
                "supplier_name": "Gupta Traders",
                "invoice_date": "2026-12-05",
                "items": [
                    {"sku_query": "cheeni", "qty": 10, "unit": "kg", "unit_price_inr": 42.0}
                ],
                "total_inr": None,
            }
        )
    )
    assert valid_none.total_inr is None

    with pytest.raises(ValidationError):
        ParsedBillSchema.model_validate_json(
            json.dumps(
                {
                    "supplier_name": "Gupta Traders",
                    "invoice_date": "2026-12-05",
                    "items": [],
                    "total_inr": -100.0,
                }
            )
        )


@pytest.mark.asyncio
async def test_scan_supplier_bill_end_to_end(
    test_settings: Settings,
    seeded_services: tuple[FirestoreClient, BigQueryClient],
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify end-to-end bill OCR storage upload, atomic restock, invoice save, Pub/Sub, and UI events."""
    fs, bq = seeded_services
    services = configure_services(settings=test_settings, firestore=fs, bigquery=bq)

    session_id = "sess_bill_scan_01"
    register_session_queue(session_id)
    tool_ctx = SimpleNamespace(state={"session_id": session_id})

    expected_parsed = ParsedBillSchema(
        supplier_name="Sharma Wholesale",
        invoice_date="2026-12-05",
        items=[
            ParsedBillLineItem(
                sku_query="sarson tel",
                qty=10.0,
                unit="L",
                unit_price_inr=140.0,
            ),
            ParsedBillLineItem(
                sku_query="cheeni",
                qty=25.0,
                unit="kg",
                unit_price_inr=41.5,
            ),
            ParsedBillLineItem(
                sku_query="unknown exotic item",
                qty=2.0,
                unit="packet",
                unit_price_inr=50.0,
            ),
        ],
        total_inr=2537.5,
    )

    async def _fake_extract_bill_with_gemini(
        image_bytes: bytes,
        mime_type: str = "image/jpeg",
        ocr_extractor=None,
    ) -> ParsedBillSchema:
        assert image_bytes == b"fake-jpeg-bill-bytes"
        assert mime_type == "image/jpeg"
        return expected_parsed

    monkeypatch.setattr(clerk_tools, "extract_bill_with_gemini", _fake_extract_bill_with_gemini)

    raw_bytes = b"fake-jpeg-bill-bytes"
    image_b64 = base64.b64encode(raw_bytes).decode("ascii")

    result = await scan_supplier_bill(
        shop_id=demo_shop_id,
        image_b64=image_b64,
        tool_context=tool_ctx,
    )

    invoice_data = result["invoice"]
    invoice_id = invoice_data["invoice_id"]
    expected_uri = f"gs://{test_settings.GCS_BILLS_BUCKET}/{demo_shop_id}/{invoice_id}.jpg"

    assert invoice_id.startswith("inv_")
    assert invoice_data["gcs_image_uri"] == expected_uri
    assert invoice_data["supplier_id"] == "sharma_wholesale"
    assert invoice_data["supplier_name"] == "Sharma Wholesale"
    assert invoice_data["total_inr"] == 2537.5
    assert result["updated_skus"] == ["mustard_oil_1l", "cheeni_1kg"]
    assert result["unmatched_items"] == ["unknown exotic item"]

    # Verify local storage fallback wrote the uploaded JPEG bytes
    local_bill_path = Path("/tmp/parchi_bills") / demo_shop_id / f"{invoice_id}.jpg"
    try:
        assert local_bill_path.exists()
        assert local_bill_path.read_bytes() == raw_bytes
    finally:
        local_bill_path.unlink(missing_ok=True)

    # Verify Invoice was persisted in Firestore invoices collection
    invoices = await fs.list_invoices(demo_shop_id)
    saved_invoices = [inv for inv in invoices if inv.invoice_id == invoice_id]
    assert len(saved_invoices) == 1
    saved_invoice = saved_invoices[0]
    assert saved_invoice.gcs_image_uri == expected_uri
    assert saved_invoice.supplier_name == "Sharma Wholesale"
    assert len(saved_invoice.items) == 2

    # Verify mustard_oil_1l incremented 7 -> 17 and cost/supplier updated
    oil = await fs.get_sku(demo_shop_id, "mustard_oil_1l")
    assert oil is not None
    assert oil.current_qty == 17.0
    assert oil.last_cost_price == 140.0
    assert oil.last_supplier_name == "Sharma Wholesale"
    assert oil.last_supplier_id == "sharma_wholesale"

    # Verify cheeni_1kg incremented 18 -> 43 and cost/supplier updated
    sugar = await fs.get_sku(demo_shop_id, "cheeni_1kg")
    assert sugar is not None
    assert sugar.current_qty == 43.0
    assert sugar.last_cost_price == 41.5
    assert sugar.last_supplier_name == "Sharma Wholesale"

    # Verify Pub/Sub inventory.updated events published for both matched SKUs
    inv_events = [
        ev for ev in services.pubsub.published_events if ev.event_type == "inventory.updated"
    ]
    assert len(inv_events) == 2
    assert {ev.payload["sku_id"] for ev in inv_events} == {"mustard_oil_1l", "cheeni_1kg"}
    by_sku_ev = {ev.payload["sku_id"]: ev.payload for ev in inv_events}
    assert by_sku_ev["mustard_oil_1l"]["qty_delta"] == 10.0
    assert by_sku_ev["mustard_oil_1l"]["new_qty"] == 17.0
    assert by_sku_ev["mustard_oil_1l"]["unit_price_inr"] == 140.0
    assert by_sku_ev["cheeni_1kg"]["qty_delta"] == 25.0
    assert by_sku_ev["cheeni_1kg"]["new_qty"] == 43.0
    assert by_sku_ev["cheeni_1kg"]["unit_price_inr"] == 41.5

    # Verify BILL_SCANNED UI event emitted onto active session queue
    ui_events = drain_session_events(session_id)
    assert len(ui_events) == 1
    assert ui_events[0].type == "ui_event"
    assert ui_events[0].event == "BILL_SCANNED"
    assert ui_events[0].payload["invoice"]["invoice_id"] == invoice_id
    assert ui_events[0].payload["updated_skus"] == ["mustard_oil_1l", "cheeni_1kg"]
    assert ui_events[0].payload["unmatched_items"] == ["unknown exotic item"]


@pytest.mark.asyncio
async def test_clerk_tools_and_forecast_tools_with_seeded_services(
    test_settings: Settings,
    seeded_services: tuple[FirestoreClient, BigQueryClient],
    demo_shop_id: str,
) -> None:
    """Verify get_stock_status, update_stock, record_khata_entry, and get_stockout_risks."""
    fs, bq = seeded_services
    services = configure_services(settings=test_settings, firestore=fs, bigquery=bq)

    session_id = "sess_clerk_forecast_01"
    register_session_queue(session_id)
    tool_ctx = SimpleNamespace(state={"session_id": session_id})

    # 1. get_stock_status (critical, warning, ok, and not found)
    oil_status = await get_stock_status(demo_shop_id, "sarson tel")
    assert oil_status["found"] is True
    assert oil_status["sku_id"] == "mustard_oil_1l"
    assert oil_status["current_qty"] == 7.0
    assert oil_status["unit"] == "L"
    assert oil_status["days_left"] == 2.8
    assert oil_status["alert_level"] == "critical"
    assert oil_status["last_cost_price"] == 148.0
    assert oil_status["last_supplier_name"] == "Gupta Traders"

    sugar_status = await get_stock_status(demo_shop_id, "cheeni")
    assert sugar_status["found"] is True
    assert sugar_status["sku_id"] == "cheeni_1kg"
    assert sugar_status["alert_level"] == "warning"

    dal_status = await get_stock_status(demo_shop_id, "chana dal")
    assert dal_status["found"] is True
    assert dal_status["sku_id"] == "chana_dal_1kg"
    assert dal_status["alert_level"] == "ok"

    missing_status = await get_stock_status(demo_shop_id, "quantum widget 9000")
    assert missing_status["found"] is False

    # 2. update_stock (sale decrements & emits Pub/Sub + STOCK_UPDATED UI event)
    sale_res = await update_stock(
        shop_id=demo_shop_id,
        item_query="tel",
        qty_delta=-2.0,
        reason="counter_sale",
        tool_context=tool_ctx,
    )
    assert sale_res["updated"] is True
    assert sale_res["sku_id"] == "mustard_oil_1l"
    assert sale_res["current_qty"] == 5.0
    assert sale_res["days_left"] == 2.0

    missing_update = await update_stock(
        shop_id=demo_shop_id,
        item_query="quantum widget 9000",
        qty_delta=-1.0,
        reason="sale",
        tool_context=tool_ctx,
    )
    assert missing_update["updated"] is False
    assert missing_update["found"] is False

    ui_events = drain_session_events(session_id)
    assert len(ui_events) == 1
    assert ui_events[0].event == "STOCK_UPDATED"
    assert ui_events[0].payload["sku_id"] == "mustard_oil_1l"
    assert ui_events[0].payload["current_qty"] == 5.0

    # 3. record_khata_entry (supplier/shopkeeper debt credit & repayment + error guards)
    credit_res = await record_khata_entry(
        shop_id=demo_shop_id,
        user_name="Sharma Wholesale",
        amount_inr=150.0,
        entry_type="credit",
        note="1L sarson tel udhar from Sharma Wholesale",
        tool_context=tool_ctx,
    )
    assert credit_res["recorded"] is True
    assert credit_res["user_id"] == "sharma_wholesale"
    assert credit_res["entry_type"] == "credit"
    assert credit_res["balance_due_inr"] == 2950.0

    payment_res = await record_khata_entry(
        shop_id=demo_shop_id,
        user_name="sharma",
        amount_inr=200.0,
        entry_type="payment",
        note="UPI repayment to Sharma Wholesale",
        tool_context=tool_ctx,
    )
    assert payment_res["recorded"] is True
    assert payment_res["balance_due_inr"] == 2750.0

    unknown_creditor_res = await record_khata_entry(
        shop_id=demo_shop_id,
        user_name="Unknown Supplier XYZ",
        amount_inr=50.0,
        entry_type="credit",
    )
    assert unknown_creditor_res["recorded"] is False
    assert unknown_creditor_res["found"] is False

    with pytest.raises(ValueError, match="Invalid entry_type"):
        await record_khata_entry(
            shop_id=demo_shop_id,
            user_name="Sharma Wholesale",
            amount_inr=50.0,
            entry_type="refund",
        )

    with pytest.raises(ValueError, match="greater than 0"):
        await record_khata_entry(
            shop_id=demo_shop_id,
            user_name="Sharma Wholesale",
            amount_inr=0.0,
            entry_type="credit",
        )

    # Verify Pub/Sub events recorded for update_stock and both khata entries
    event_types = [ev.event_type for ev in services.pubsub.published_events]
    assert event_types == ["inventory.updated", "khata.updated", "khata.updated"]

    # 4. get_stockout_risks with seeded Firestore + BigQuery burn rates
    forecast_res = await get_stockout_risks(demo_shop_id, horizon_days=5)
    assert forecast_res["shop_id"] == demo_shop_id
    assert forecast_res["horizon_days"] == 5
    assert forecast_res["at_risk_count"] == len(forecast_res["at_risk_skus"])
    assert forecast_res["at_risk_count"] > 0

    alerts_by_sku = {item["sku_id"]: item for item in forecast_res["all_alerts"]}
    assert alerts_by_sku["mustard_oil_1l"]["current_qty"] == 5.0
    assert alerts_by_sku["mustard_oil_1l"]["severity"] == "critical"
    assert alerts_by_sku["mustard_oil_1l"]["uplift_note"] is not None
    assert alerts_by_sku["atta_5kg"]["severity"] == "critical"
    assert alerts_by_sku["cheeni_1kg"]["severity"] == "warning"
    assert alerts_by_sku["chana_dal_1kg"]["severity"] == "ok"
