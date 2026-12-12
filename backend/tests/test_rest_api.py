"""FastAPI TestClient integration tests for REST, Pub/Sub, and WebSocket routes."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from datetime import timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from google.adk.agents import LiveRequestQueue
from google.adk.agents.run_config import RunConfig, StreamingMode

from app.api.pubsub_routes import set_sheets_client
from app.config import Settings, get_settings
from app.main import create_app
from app.schemas.domain import (
    ParsedBillLineItem,
    ParsedBillSchema,
    ParsedNoteLineItem,
    ParsedNoteSchema,
    utc_now,
)
from app.services.bigquery_client import BigQueryClient
from app.services.comms_adapter import CommsAdapter
from app.services.firestore_client import FirestoreClient
from app.services.gmail_client import GmailClient
from app.services.pubsub_client import PubSubClient
from app.services.sheets_client import SheetsClient
from app.services.storage_client import StorageClient
from app.tools import ToolServices, configure_services, emit_ui_event, get_session_queue, reset_services
from app.tools import clerk_tools
from app.tools.procurement_tools import stage_best_price_order
from scripts.seed_demo_data import seed_shop_demo_data

_SEVERITY_PRIORITY = {"critical": 0, "warning": 1, "ok": 2}


@dataclass
class ApiTestContext:
    """Test harness holding TestClient, FastAPI app, ToolServices, and SheetsClient."""

    client: TestClient
    app: FastAPI
    services: ToolServices
    sheets: SheetsClient


@pytest.fixture
def api_ctx(test_settings: Settings, demo_shop_id: str) -> Iterator[ApiTestContext]:
    """Build an isolated FastAPI TestClient wired to seeded in-memory/local services."""
    fs = FirestoreClient(settings=test_settings, use_in_memory=True)
    bq = BigQueryClient(settings=test_settings, use_in_memory=True)
    asyncio.run(
        seed_shop_demo_data(
            firestore_client=fs,
            bigquery_client=bq,
            shop_id=demo_shop_id,
            demo_email=test_settings.DEMO_SUPPLIER_EMAIL,
            seed_bigquery=True,
        )
    )

    storage = StorageClient(settings=test_settings, use_local_fallback=True)
    pubsub = PubSubClient(settings=test_settings, use_local_fallback=True)
    gmail = GmailClient(settings=test_settings)
    comms = CommsAdapter(settings=test_settings, gmail_client=gmail)
    sheets = SheetsClient(settings=test_settings)

    set_sheets_client(sheets)
    services = configure_services(
        settings=test_settings,
        firestore=fs,
        bigquery=bq,
        storage=storage,
        pubsub=pubsub,
        gmail=gmail,
        comms=comms,
    )
    fastapi_app = create_app(configure_default_services=False)

    try:
        with TestClient(fastapi_app) as client:
            yield ApiTestContext(
                client=client,
                app=fastapi_app,
                services=services,
                sheets=sheets,
            )
    finally:
        set_sheets_client(None)
        reset_services()


def _encode_pubsub_envelope(payload_obj: Any) -> dict[str, Any]:
    """Encode a JSON-serializable event dict/string into a Pub/Sub push envelope."""
    import json

    raw_bytes = (
        payload_obj.encode("utf-8")
        if isinstance(payload_obj, str)
        else json.dumps(payload_obj).encode("utf-8")
    )
    return {
        "message": {
            "data": base64.b64encode(raw_bytes).decode("ascii"),
            "messageId": "msg_test_001",
            "attributes": {},
        },
        "subscription": "projects/parchi-test/subscriptions/parchi-events-sub",
    }


def test_health_returns_configured_models(api_ctx: ApiTestContext) -> None:
    """GET /health returns status=ok and active model IDs from Settings."""
    settings = get_settings()
    resp = api_ctx.client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["live_model"] == settings.LIVE_MODEL_ID
    assert body["specialist_model"] == settings.SPECIALIST_MODEL_ID


def test_inventory_and_alerts_for_seeded_shop(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
) -> None:
    """GET inventory and alerts verify 28 SKUs, sorted alerts, and critical demo flags."""
    inv_resp = api_ctx.client.get(f"/api/v1/shops/{demo_shop_id}/inventory")
    assert inv_resp.status_code == 200
    inv_body = inv_resp.json()
    assert inv_body["shop_id"] == demo_shop_id
    assert inv_body["total_count"] == 28
    assert len(inv_body["items"]) == 28
    sku_ids = [item["sku_id"] for item in inv_body["items"]]
    assert sku_ids == sorted(sku_ids)
    assert {"mustard_oil_1l", "atta_5kg", "cheeni_1kg", "chana_dal_1kg"}.issubset(sku_ids)

    alerts_resp = api_ctx.client.get(f"/api/v1/shops/{demo_shop_id}/alerts")
    assert alerts_resp.status_code == 200
    alerts_body = alerts_resp.json()
    assert alerts_body["shop_id"] == demo_shop_id
    assert isinstance(alerts_body["festival_banner"], str) and alerts_body["festival_banner"]

    alerts = alerts_body["alerts"]
    assert len(alerts) == 28
    sort_keys = [
        (_SEVERITY_PRIORITY[a["severity"]], a["days_left"], a["sku_id"]) for a in alerts
    ]
    assert sort_keys == sorted(sort_keys)

    alerts_by_sku = {a["sku_id"]: a for a in alerts}
    assert alerts_by_sku["mustard_oil_1l"]["severity"] == "critical"
    assert alerts_by_sku["atta_5kg"]["severity"] == "critical"
    assert alerts_by_sku["mustard_oil_1l"]["days_left"] <= 3.0
    assert alerts_by_sku["atta_5kg"]["days_left"] <= 3.0


def test_confirm_order_lifecycle_idempotency_and_errors(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST confirm validates 200 confirm, idempotent repeat, 404 missing, and 409 cancelled/expired."""
    portal = api_ctx.client.portal
    assert portal is not None

    dispatch_spy = AsyncMock(wraps=api_ctx.services.comms.dispatch_order)
    monkeypatch.setattr(api_ctx.services.comms, "dispatch_order", dispatch_spy)

    staged = portal.call(
        stage_best_price_order,
        demo_shop_id,
        "sess_rest_confirm",
        [
            {"item_query": "tel", "qty": 15},
            {"item_query": "cheeni", "qty": 20},
        ],
    )
    draft_id = staged["draft_id"]
    assert isinstance(draft_id, str) and draft_id.startswith("draft_")

    # 1. First confirm via REST -> 200
    first_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{draft_id}/confirm",
        json={"confirmation_source": "tap"},
    )
    assert first_resp.status_code == 200
    first_body = first_resp.json()
    assert first_body["draft_id"] == draft_id
    assert first_body["status"] == "CONFIRMED"
    assert first_body["already_confirmed"] is False
    assert first_body["total_inr"] == 2955.0
    assert first_body["total_savings_inr"] == 145.0
    assert len(first_body["orders"]) == 2
    assert dispatch_spy.await_count == 2

    # 2. Second confirm -> 200 idempotent without re-dispatch
    second_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{draft_id}/confirm",
    )
    assert second_resp.status_code == 200
    second_body = second_resp.json()
    assert second_body["draft_id"] == draft_id
    assert second_body["status"] == "CONFIRMED"
    assert second_body["already_confirmed"] is True
    assert second_body["total_inr"] == 2955.0
    assert second_body["total_savings_inr"] == 145.0
    assert len(second_body["orders"]) == 2
    assert dispatch_spy.await_count == 2

    # 3. Missing draft_id -> 404
    missing_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/draft_nonexistent/confirm",
    )
    assert missing_resp.status_code == 404

    # 4. Cancelled draft_id -> 409
    staged_cancelled = portal.call(
        stage_best_price_order,
        demo_shop_id,
        "sess_rest_confirm",
        [{"item_query": "tel", "qty": 15}],
    )
    cancelled_id = staged_cancelled["draft_id"]
    cancel_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{cancelled_id}/cancel",
    )
    assert cancel_resp.status_code == 200
    confirm_cancelled_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{cancelled_id}/confirm",
    )
    assert confirm_cancelled_resp.status_code == 409

    # 5. Expired draft_id -> 409
    staged_expired = portal.call(
        stage_best_price_order,
        demo_shop_id,
        "sess_rest_confirm",
        [{"item_query": "cheeni", "qty": 20}],
    )
    expired_id = staged_expired["draft_id"]
    draft_obj = portal.call(api_ctx.services.firestore.get_order_draft, demo_shop_id, expired_id)
    assert draft_obj is not None
    portal.call(
        api_ctx.services.firestore.create_order_draft,
        demo_shop_id,
        draft_obj.model_copy(update={"expires_at": utc_now() - timedelta(minutes=10)}),
    )
    confirm_expired_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{expired_id}/confirm",
    )
    assert confirm_expired_resp.status_code == 409


def test_cancel_order_draft_lifecycle_and_errors(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
) -> None:
    """POST cancel returns 200 CANCELLED, 404 for missing draft, and 409 for confirmed draft."""
    portal = api_ctx.client.portal
    assert portal is not None

    staged = portal.call(
        stage_best_price_order,
        demo_shop_id,
        "sess_rest_cancel",
        [{"item_query": "tel", "qty": 15}],
    )
    draft_id = staged["draft_id"]

    cancel_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{draft_id}/cancel",
    )
    assert cancel_resp.status_code == 200
    cancel_body = cancel_resp.json()
    assert cancel_body["draft_id"] == draft_id
    assert cancel_body["status"] == "CANCELLED"

    # Missing draft_id -> 404
    missing_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/draft_does_not_exist/cancel",
    )
    assert missing_resp.status_code == 404

    # Already confirmed draft_id -> 409
    staged_confirmed = portal.call(
        stage_best_price_order,
        demo_shop_id,
        "sess_rest_cancel",
        [{"item_query": "cheeni", "qty": 20}],
    )
    confirmed_id = staged_confirmed["draft_id"]
    confirm_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{confirmed_id}/confirm",
    )
    assert confirm_resp.status_code == 200

    cancel_confirmed_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/orders/{confirmed_id}/cancel",
    )
    assert cancel_confirmed_resp.status_code == 409


def test_bill_scan_json_and_multipart(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST bills/scan supports both JSON base64 and multipart file upload."""
    portal = api_ctx.client.portal
    assert portal is not None

    raw_bytes = b"fake-supplier-bill-jpeg-bytes"
    parsed_bill = ParsedBillSchema(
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
                qty=5.0,
                unit="kg",
                unit_price_inr=41.0,
            ),
        ],
        total_inr=1605.0,
    )

    async def _fake_ocr(
        image_bytes: bytes,
        mime_type: str = "image/jpeg",
        ocr_extractor: Any = None,
    ) -> ParsedBillSchema:
        del ocr_extractor
        assert image_bytes == raw_bytes
        assert mime_type == "image/jpeg"
        return parsed_bill

    monkeypatch.setattr(clerk_tools, "extract_bill_with_gemini", _fake_ocr)

    # 1. JSON {"image_b64": ...}
    image_b64 = base64.b64encode(raw_bytes).decode("ascii")
    json_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/bills/scan",
        json={"image_b64": image_b64},
    )
    assert json_resp.status_code == 200
    json_body = json_resp.json()
    inv_id_1 = json_body["invoice"]["invoice_id"]
    assert inv_id_1.startswith("inv_")
    assert json_body["invoice"]["supplier_name"] == "Sharma Wholesale"
    assert json_body["invoice"]["total_inr"] == 1605.0
    assert json_body["updated_skus"] == ["mustard_oil_1l", "cheeni_1kg"]

    oil_after_json = portal.call(
        api_ctx.services.firestore.get_sku, demo_shop_id, "mustard_oil_1l"
    )
    assert oil_after_json is not None
    assert oil_after_json.current_qty == 17.0  # 7 + 10

    # 2. Multipart files={"file": ...}
    mp_resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/bills/scan",
        files={"file": ("bill.jpg", raw_bytes, "image/jpeg")},
    )
    assert mp_resp.status_code == 200
    mp_body = mp_resp.json()
    inv_id_2 = mp_body["invoice"]["invoice_id"]
    assert inv_id_2.startswith("inv_")
    assert inv_id_2 != inv_id_1
    assert mp_body["invoice"]["supplier_name"] == "Sharma Wholesale"
    assert mp_body["updated_skus"] == ["mustard_oil_1l", "cheeni_1kg"]

    oil_after_mp = portal.call(
        api_ctx.services.firestore.get_sku, demo_shop_id, "mustard_oil_1l"
    )
    assert oil_after_mp is not None
    assert oil_after_mp.current_qty == 27.0  # 17 + 10


def test_bill_scan_multipart_png(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw_bytes = b"fake-png-bill-bytes"

    async def _fake_ocr(
        image_bytes: bytes,
        mime_type: str = "image/jpeg",
        ocr_extractor: Any = None,
    ) -> ParsedBillSchema:
        assert image_bytes == raw_bytes
        assert mime_type == "image/png"
        return ParsedBillSchema(supplier_name="Supplier", invoice_date="2026-12-05", items=[])

    monkeypatch.setattr(clerk_tools, "extract_bill_with_gemini", _fake_ocr)
    response = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/bills/scan",
        files={"file": ("bill.png", raw_bytes, "image/png")},
    )
    assert response.status_code == 200
    assert response.json()["invoice"]["supplier_name"] == "Supplier"


def test_pubsub_events_worker_sheets_bigquery_and_validation(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
) -> None:
    """POST /internal/pubsub/events dispatches inventory, order, khata, and rejects bad payloads."""
    bq = api_ctx.services.bigquery
    sheets = api_ctx.sheets

    # 1. inventory.updated with qty_delta=-2.0 -> StockLog + BigQuery SalesDailyRow
    bq_count_before = len(bq._memory_rows)
    sale_env = _encode_pubsub_envelope(
        {
            "event_type": "inventory.updated",
            "shop_id": demo_shop_id,
            "payload": {
                "sku_id": "mustard_oil_1l",
                "sku_name": "Fortune Mustard Oil 1L",
                "qty_delta": -2.0,
                "new_qty": 5.0,
                "unit_price_inr": 148.0,
                "reason": "counter_sale",
            },
        }
    )
    sale_resp = api_ctx.client.post("/internal/pubsub/events", json=sale_env)
    assert sale_resp.status_code == 200
    assert sale_resp.json()["details"]["bigquery_rows_inserted"] == 1
    assert len(bq._memory_rows) == bq_count_before + 1
    inserted_row = bq._memory_rows[-1]
    assert inserted_row.shop_id == demo_shop_id
    assert inserted_row.sku_id == "mustard_oil_1l"
    assert inserted_row.qty_sold == 2.0
    assert inserted_row.revenue_inr == 296.0
    assert sheets.recorded_rows[-1][0] == "StockLog"
    assert sheets.recorded_rows[-1][1][1:7] == [
        demo_shop_id,
        "mustard_oil_1l",
        "Fortune Mustard Oil 1L",
        -2.0,
        5.0,
        "counter_sale",
    ]

    # 2. inventory.updated with qty_delta=5.0 -> StockLog ONLY (no negative-sale BigQuery row)
    bq_count_before_restock = len(bq._memory_rows)
    restock_env = _encode_pubsub_envelope(
        {
            "event_type": "inventory.updated",
            "shop_id": demo_shop_id,
            "payload": {
                "sku_id": "cheeni_1kg",
                "sku_name": "Sugar / Cheeni",
                "qty_delta": 5.0,
                "new_qty": 23.0,
                "unit_price_inr": 42.0,
                "reason": "restock",
            },
        }
    )
    restock_resp = api_ctx.client.post("/internal/pubsub/events", json=restock_env)
    assert restock_resp.status_code == 200
    assert restock_resp.json()["details"]["bigquery_rows_inserted"] == 0
    assert len(bq._memory_rows) == bq_count_before_restock
    assert sheets.recorded_rows[-1][0] == "StockLog"
    assert sheets.recorded_rows[-1][1][1:7] == [
        demo_shop_id,
        "cheeni_1kg",
        "Sugar / Cheeni",
        5.0,
        23.0,
        "restock",
    ]

    # 3. order.confirmed -> Orders sheet
    order_env = _encode_pubsub_envelope(
        {
            "event_type": "order.confirmed",
            "shop_id": demo_shop_id,
            "payload": {
                "order_id": "ord_draft_abc_sharma_wholesale",
                "draft_id": "draft_abc",
                "supplier_name": "Sharma Wholesale",
                "total_inr": 2115.0,
                "savings_inr": 105.0,
                "dispatch_channel": "whatsapp",
                "dispatch_status": "MOCK_DISPATCHED",
            },
        }
    )
    order_resp = api_ctx.client.post("/internal/pubsub/events", json=order_env)
    assert order_resp.status_code == 200
    assert sheets.recorded_rows[-1][0] == "Orders"
    assert sheets.recorded_rows[-1][1][1:9] == [
        demo_shop_id,
        "ord_draft_abc_sharma_wholesale",
        "draft_abc",
        "Sharma Wholesale",
        2115.0,
        105.0,
        "whatsapp",
        "MOCK_DISPATCHED",
    ]

    # 4. khata.updated -> Khata sheet
    khata_env = _encode_pubsub_envelope(
        {
            "event_type": "khata.updated",
            "shop_id": demo_shop_id,
            "payload": {
                "supplier_id": "sharma_wholesale",
                "supplier_name": "Sharma Wholesale",
                "entry_type": "credit",
                "amount_inr": 150.0,
                "balance_due_inr": 2950.0,
                "note": "tel udhar owed to Sharma Wholesale",
            },
        }
    )
    khata_resp = api_ctx.client.post("/internal/pubsub/events", json=khata_env)
    assert khata_resp.status_code == 200
    assert sheets.recorded_rows[-1][0] == "Khata"
    assert sheets.recorded_rows[-1][1][1:8] == [
        demo_shop_id,
        "sharma_wholesale",
        "Sharma Wholesale",
        "credit",
        150.0,
        2950.0,
        "tel udhar owed to Sharma Wholesale",
    ]

    # 5. Invalid base64 -> 400
    bad_b64_resp = api_ctx.client.post(
        "/internal/pubsub/events",
        json={"message": {"data": "!!!not-valid-base64!!!"}},
    )
    assert bad_b64_resp.status_code == 400

    # 6. Malformed JSON inside valid base64 -> 400
    bad_json_resp = api_ctx.client.post(
        "/internal/pubsub/events",
        json=_encode_pubsub_envelope("{not-valid-json"),
    )
    assert bad_json_resp.status_code == 400


def test_ws_voice_bidi_streaming_and_ui_events(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
) -> None:
    """WS /ws/voice/{shop_id} bridges text_input, ADK live events, TTFA metrics, and UI events."""
    session_id = "sess_ws_test"
    received_requests: list[Any] = []
    captured_run_configs: list[RunConfig] = []

    class FakeRunner:
        app_name = "parchi"

        async def run_live(
            self,
            *,
            user_id: str,
            session_id: str,
            live_request_queue: LiveRequestQueue,
            run_config: RunConfig,
        ) -> AsyncIterator[Any]:
            assert user_id == demo_shop_id
            assert session_id == "sess_ws_test"
            captured_run_configs.append(run_config)

            req = await live_request_queue.get()
            received_requests.append(req)

            yield SimpleNamespace(
                input_transcription={"text": "tel kitna bacha hai", "finished": True},
                output_transcription=None,
                content=None,
                interrupted=False,
                turn_complete=False,
            )
            yield SimpleNamespace(
                input_transcription=None,
                output_transcription=None,
                content=SimpleNamespace(
                    parts=[
                        SimpleNamespace(
                            inline_data=SimpleNamespace(data=b"pcm24k-audio-chunk"),
                            text=None,
                        )
                    ]
                ),
                interrupted=False,
                turn_complete=False,
            )
            yield SimpleNamespace(
                input_transcription=None,
                output_transcription=None,
                content=None,
                interrupted=True,
                turn_complete=False,
            )
            yield SimpleNamespace(
                input_transcription=None,
                output_transcription=None,
                content=None,
                interrupted=False,
                turn_complete=True,
            )

            while True:
                next_req = await live_request_queue.get()
                if getattr(next_req, "close", False):
                    break
                content = getattr(next_req, "content", None)
                parts = getattr(content, "parts", None) or []
                if parts and getattr(parts[0], "text", None) == "__end__":
                    break

    api_ctx.app.state.runner = FakeRunner()

    portal = api_ctx.client.portal
    assert portal is not None

    with api_ctx.client.websocket_connect(
        f"/ws/voice/{demo_shop_id}?session_id={session_id}"
    ) as ws:
        ws.send_json({"type": "text_input", "text": "tel kitna bacha hai"})

        downstream_frames = [ws.receive_json() for _ in range(5)]

        emitted = portal.call(
            emit_ui_event,
            "STOCK_UPDATED",
            {"sku_id": "mustard_oil_1l", "current_qty": 5.0},
            session_id,
        )
        assert emitted is True

        ui_frame = ws.receive_json()
        ws.send_json({"type": "text_input", "text": "__end__"})
        for _ in range(50):
            if get_session_queue(session_id) is None:
                break
            portal.call(asyncio.sleep, 0.01)

    all_frames = downstream_frames + [ui_frame]
    by_type = {frame["type"]: frame for frame in all_frames}

    assert set(by_type.keys()) == {
        "transcript",
        "metrics",
        "audio_chunk",
        "interrupted",
        "turn_complete",
        "ui_event",
    }
    assert by_type["transcript"]["role"] == "user"
    assert by_type["transcript"]["text"] == "tel kitna bacha hai"
    assert by_type["transcript"]["is_final"] is True

    assert by_type["metrics"]["ttfa_ms"] >= 0
    assert (
        base64.b64decode(by_type["audio_chunk"]["data"]) == b"pcm24k-audio-chunk"
    )
    assert by_type["ui_event"]["event"] == "STOCK_UPDATED"
    assert by_type["ui_event"]["payload"] == {
        "sku_id": "mustard_oil_1l",
        "current_qty": 5.0,
    }

    assert len(received_requests) == 1
    assert received_requests[0].content.parts[0].text == "tel kitna bacha hai"
    assert len(captured_run_configs) == 1
    assert captured_run_configs[0].streaming_mode == StreamingMode.BIDI
    assert get_session_queue(session_id) is None


def test_note_read_lists_items_and_changes_nothing(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST notes/read returns the handwritten lines matched to SKUs, without touching stock."""
    portal = api_ctx.client.portal
    assert portal is not None
    raw_bytes = b"fake-handwritten-note-jpeg-bytes"

    async def _fake_reader(image_bytes: bytes, mime_type: str = "image/jpeg") -> ParsedNoteSchema:
        assert image_bytes == raw_bytes
        return ParsedNoteSchema(
            items=[
                ParsedNoteLineItem(item="atta", qty=10, unit="kg"),
                ParsedNoteLineItem(item="chini", qty=5, unit="kg"),
                ParsedNoteLineItem(item="maida", qty=100, unit="kg"),
                ParsedNoteLineItem(item="  ", qty=1, unit=""),  # blank lines are dropped
            ]
        )

    monkeypatch.setattr(clerk_tools, "read_note_with_gemini", _fake_reader)
    atta_before = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert atta_before is not None

    for kwargs in (
        {"json": {"image_b64": "data:image/jpeg;base64," + base64.b64encode(raw_bytes).decode()}},
        {"files": {"file": ("note.jpg", raw_bytes, "image/jpeg")}},
    ):
        resp = api_ctx.client.post(f"/api/v1/shops/{demo_shop_id}/notes/read", **kwargs)
        assert resp.status_code == 200
        body = resp.json()
        assert body["note_id"].startswith("note_")
        assert [i["item"] for i in body["items"]] == ["atta", "chini", "maida"]
        atta, chini, maida = body["items"]
        assert atta["sku_id"] == "atta_5kg" and atta["qty"] == 10 and atta["unit"] == "kg"
        assert atta["sku_qty"] == 2  # 10 kg = 2 packets of 5 kg
        assert atta["current_qty"] == atta_before.current_qty
        assert chini["sku_id"] == "cheeni_1kg" and chini["sku_qty"] == 5
        assert maida["sku_id"] is None and maida["sku_qty"] is None
        assert body["unmatched_items"] == ["maida"]

    atta_after = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert atta_after is not None and atta_after.current_qty == atta_before.current_qty

    bad = api_ctx.client.post(f"/api/v1/shops/{demo_shop_id}/notes/read", json={"image_b64": "%%%"})
    assert bad.status_code == 400


def test_note_qty_converts_to_sku_units() -> None:
    """Written amounts become the SKU's unit via pack size; unknown units stay None."""
    from app.schemas.domain import SKU
    from app.tools.clerk_tools import _note_qty_in_sku_units

    def sku(unit: str, pack: float) -> SKU:
        return SKU(sku_id="x", name="x", unit=unit, pack_size=pack, current_qty=0)

    assert _note_qty_in_sku_units(10, "kg", sku("packet", 5)) == 2
    assert _note_qty_in_sku_units(3, "kg", sku("packet", 0.5)) == 6
    assert _note_qty_in_sku_units(7, "kg", sku("packet", 5)) == 2  # rounded up to whole packets
    assert _note_qty_in_sku_units(500, "g", sku("kg", 1)) == 0.5
    assert _note_qty_in_sku_units(2, "packet", sku("kg", 1)) == 2
    assert _note_qty_in_sku_units(2, "litre", sku("L", 1)) == 2
    assert _note_qty_in_sku_units(1, "dozen", sku("piece", 1)) == 12
    assert _note_qty_in_sku_units(12, "", sku("packet", 1)) == 12
    assert _note_qty_in_sku_units(2, "bori", sku("packet", 5)) is None
    assert _note_qty_in_sku_units(2, "litre", sku("kg", 1)) is None
    assert _note_qty_in_sku_units(0, "kg", sku("kg", 1)) is None


def test_add_note_to_stock_applies_once(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A read note adds its converted quantities once; a repeated call adds nothing."""
    portal = api_ctx.client.portal
    assert portal is not None

    async def _fake_reader(image_bytes: bytes, mime_type: str = "image/jpeg") -> ParsedNoteSchema:
        return ParsedNoteSchema(
            items=[
                ParsedNoteLineItem(item="atta", qty=10, unit="kg"),
                ParsedNoteLineItem(item="maida", qty=100, unit="kg"),
            ]
        )

    monkeypatch.setattr(clerk_tools, "read_note_with_gemini", _fake_reader)
    resp = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/notes/read",
        json={"image_b64": base64.b64encode(b"note").decode()},
    )
    note_id = resp.json()["note_id"]
    before = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert before is not None

    first = portal.call(clerk_tools.add_note_to_stock, demo_shop_id, note_id)
    assert first["added"] is True
    assert [(i["sku_id"], i["qty_delta"]) for i in first["items"]] == [("atta_5kg", 2)]
    assert first["skipped"] == ["maida"]

    again = portal.call(clerk_tools.add_note_to_stock, demo_shop_id, note_id)
    assert again["added"] is False and again["already_added"] is True

    after = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert after is not None and after.current_qty == before.current_qty + 2

    unknown = portal.call(clerk_tools.add_note_to_stock, demo_shop_id, "note_nope")
    assert unknown["added"] is False


def _read_fake_note(
    api_ctx: ApiTestContext, shop_id: str, monkeypatch: pytest.MonkeyPatch
) -> str:
    """Read a note saying 10 kg atta, 5 kg chini, 100 kg maida; returns its note_id."""

    async def _fake_reader(image_bytes: bytes, mime_type: str = "image/jpeg") -> ParsedNoteSchema:
        return ParsedNoteSchema(
            items=[
                ParsedNoteLineItem(item="atta", qty=10, unit="kg"),
                ParsedNoteLineItem(item="chini", qty=5, unit="kg"),
                ParsedNoteLineItem(item="maida", qty=100, unit="kg"),
            ]
        )

    monkeypatch.setattr(clerk_tools, "read_note_with_gemini", _fake_reader)
    resp = api_ctx.client.post(
        f"/api/v1/shops/{shop_id}/notes/read",
        json={"image_b64": base64.b64encode(b"note").decode()},
    )
    assert resp.status_code == 200
    return resp.json()["note_id"]


def test_stock_note_endpoint_adds_a_note_once(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The app's "Add to stock" button: POST notes/{id}/stock adds the list exactly once."""
    portal = api_ctx.client.portal
    assert portal is not None
    note_id = _read_fake_note(api_ctx, demo_shop_id, monkeypatch)
    atta_before = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert atta_before is not None
    url = f"/api/v1/shops/{demo_shop_id}/notes/{note_id}/stock"

    first = api_ctx.client.post(url)
    assert first.status_code == 200
    body = first.json()
    assert body["note_id"] == note_id and body["already_added"] is False
    assert [(i["sku_id"], i["qty_delta"]) for i in body["items"]] == [
        ("atta_5kg", 2),
        ("cheeni_1kg", 5),
    ]
    assert body["items"][0]["current_qty"] == atta_before.current_qty + 2
    assert body["skipped"] == ["maida"]

    again = api_ctx.client.post(url)
    assert again.status_code == 200
    assert again.json() == {
        "note_id": note_id,
        "already_added": True,
        "items": [],
        "skipped": [],
    }
    atta_after = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert atta_after is not None and atta_after.current_qty == atta_before.current_qty + 2

    missing = api_ctx.client.post(f"/api/v1/shops/{demo_shop_id}/notes/note_nope/stock")
    assert missing.status_code == 404


def test_update_stock_refuses_to_re_add_a_stocked_note(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """If the agent re-adds a stocked list item by item, update_stock refuses those lines."""
    portal = api_ctx.client.portal
    assert portal is not None
    note_id = _read_fake_note(api_ctx, demo_shop_id, monkeypatch)
    assert api_ctx.client.post(f"/api/v1/shops/{demo_shop_id}/notes/{note_id}/stock").status_code == 200
    atta = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    chini = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "cheeni_1kg")
    assert atta is not None and chini is not None

    # Same amounts as the list, in the SKU's unit (2 packets) or as written (5 kg).
    for item, qty in (("atta", 2), ("chini", 5), ("atta", 10)):
        refused = portal.call(clerk_tools.update_stock, demo_shop_id, item, qty, "restock")
        assert refused["updated"] is False and refused["already_added"] is True
        assert refused["note_id"] == note_id

    same_atta = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    same_chini = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "cheeni_1kg")
    assert same_atta is not None and same_atta.current_qty == atta.current_qty
    assert same_chini is not None and same_chini.current_qty == chini.current_qty

    # Other restocks and sales still work.
    other = portal.call(clerk_tools.update_stock, demo_shop_id, "atta", 3, "restock")
    assert other["updated"] is True and other["current_qty"] == atta.current_qty + 3
    sale = portal.call(clerk_tools.update_stock, demo_shop_id, "chini", -5, "sale")
    assert sale["updated"] is True and sale["current_qty"] == chini.current_qty - 5


def test_a_re_scanned_list_is_not_added_twice(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A second photo of the same list gets a new note_id but is still added only once."""
    from datetime import timedelta

    portal = api_ctx.client.portal
    assert portal is not None
    first_id = _read_fake_note(api_ctx, demo_shop_id, monkeypatch)
    second_id = _read_fake_note(api_ctx, demo_shop_id, monkeypatch)
    assert first_id != second_id
    url = f"/api/v1/shops/{demo_shop_id}/notes/{{}}/stock"
    assert api_ctx.client.post(url.format(first_id)).json()["already_added"] is False
    atta = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert atta is not None

    rescan = api_ctx.client.post(url.format(second_id))
    assert rescan.status_code == 200
    assert rescan.json()["already_added"] is True and rescan.json()["items"] == []
    same = portal.call(api_ctx.services.firestore.get_sku, demo_shop_id, "atta_5kg")
    assert same is not None and same.current_qty == atta.current_qty

    # A different list is added as usual.
    async def _other_reader(image_bytes: bytes, mime_type: str = "image/jpeg") -> ParsedNoteSchema:
        return ParsedNoteSchema(items=[ParsedNoteLineItem(item="atta", qty=5, unit="kg")])

    monkeypatch.setattr(clerk_tools, "read_note_with_gemini", _other_reader)
    other_id = api_ctx.client.post(
        f"/api/v1/shops/{demo_shop_id}/notes/read",
        json={"image_b64": base64.b64encode(b"other").decode()},
    ).json()["note_id"]
    other = api_ctx.client.post(url.format(other_id)).json()
    assert other["already_added"] is False
    assert [(i["sku_id"], i["qty_delta"]) for i in other["items"]] == [("atta_5kg", 1)]

    # Once the window has passed, the same list can come in again (a new delivery).
    monkeypatch.setattr(clerk_tools, "NOTE_REPEAT_WINDOW", timedelta(seconds=0))
    later = api_ctx.client.post(url.format(second_id)).json()
    assert later["already_added"] is False and len(later["items"]) == 2


def test_update_stock_allows_the_same_amount_once_the_window_passes(
    api_ctx: ApiTestContext,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The repeat guard only covers lists added in the last few minutes."""
    from datetime import timedelta

    portal = api_ctx.client.portal
    assert portal is not None
    note_id = _read_fake_note(api_ctx, demo_shop_id, monkeypatch)
    assert api_ctx.client.post(f"/api/v1/shops/{demo_shop_id}/notes/{note_id}/stock").status_code == 200

    monkeypatch.setattr(clerk_tools, "NOTE_REPEAT_WINDOW", timedelta(seconds=0))
    later = portal.call(clerk_tools.update_stock, demo_shop_id, "atta", 2, "restock")
    assert later["updated"] is True


def test_note_reader_falls_back_when_a_model_hangs(monkeypatch: pytest.MonkeyPatch) -> None:
    """A model that hangs is abandoned after the time limit and the fallback answers."""
    calls: list[str] = []

    async def _fake_once(client: Any, model: str, image_bytes: bytes, mime_type: str) -> ParsedNoteSchema:
        calls.append(model)
        if model == "slow-model":
            await asyncio.sleep(5)
        return ParsedNoteSchema(items=[ParsedNoteLineItem(item="atta", qty=1, unit="kg")])

    settings = Settings(
        LOCAL_DEV=True,
        GOOGLE_GENAI_USE_VERTEXAI=False,
        GOOGLE_API_KEY="test",
        SPECIALIST_MODEL_ID="slow-model",
        NOTE_FALLBACK_MODEL_ID="fast-model",
    )
    monkeypatch.setattr(clerk_tools, "get_settings", lambda: settings)
    monkeypatch.setattr(clerk_tools, "_read_note_once", _fake_once)

    parsed = asyncio.run(clerk_tools.read_note_with_gemini(b"x", timeout_s=0.05))
    assert calls == ["slow-model", "fast-model"]
    assert parsed.items[0].item == "atta"

    settings.NOTE_FALLBACK_MODEL_ID = "slow-model"
    with pytest.raises(clerk_tools.NoteReaderUnavailable):
        asyncio.run(clerk_tools.read_note_with_gemini(b"x", timeout_s=0.05))
