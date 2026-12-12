"""Unit tests for the deterministic two-phase procurement guardrail and ADK agents."""

from __future__ import annotations

from datetime import timedelta
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from google.adk.tools.agent_tool import AgentTool
from google.adk.tools.google_search_tool import google_search

from app.agents import (
    build_store_manager,
    clerk_agent,
    forecaster_agent,
    procurement_agent,
    search_agent,
    store_manager,
)
from app.agents.clerk_agent import build_clerk_agent
from app.agents.forecaster_agent import build_forecaster_agent
from app.agents.procurement_agent import build_procurement_agent
from app.agents.search_agent import build_search_agent
from app.config import Settings, get_settings
from app.schemas.domain import utc_now
from app.services.bigquery_client import BigQueryClient
from app.services.comms_adapter import CommsAdapter
from app.services.firestore_client import FirestoreClient
from app.services.gmail_client import GmailClient
from app.services.pubsub_client import PubSubClient
from app.services.storage_client import StorageClient
from app.tools import (
    ToolServices,
    configure_services,
    drain_session_events,
    get_session_queue,
    register_session_queue,
    reset_services,
)
from app.tools.procurement_tools import (
    cancel_order_draft,
    execute_confirmed_order,
    stage_best_price_order,
)

DEMO_SESSION_ID = "sess_demo_01"


@pytest_asyncio.fixture
async def procurement_services(
    test_settings: Settings,
    seeded_services: tuple[FirestoreClient, BigQueryClient],
) -> ToolServices:
    """Configure full local/in-memory ToolServices and register sess_demo_01 queue."""
    fs, bq = seeded_services
    storage = StorageClient(settings=test_settings, use_local_fallback=True)
    pubsub = PubSubClient(settings=test_settings, use_local_fallback=True)
    gmail = GmailClient(settings=test_settings)
    comms = CommsAdapter(settings=test_settings, gmail_client=gmail)

    services = configure_services(
        settings=test_settings,
        firestore=fs,
        bigquery=bq,
        storage=storage,
        pubsub=pubsub,
        gmail=gmail,
        comms=comms,
    )
    register_session_queue(DEMO_SESSION_ID)
    try:
        yield services
    finally:
        reset_services()


@pytest.mark.asyncio
async def test_stage_best_price_order_selects_optimal_suppliers_and_saves_draft(
    procurement_services: ToolServices,
    demo_shop_id: str,
) -> None:
    """(a) Staging tel (15 L) + cheeni (20 kg) picks optimal quotes, saves draft, and emits UI card."""
    fs = procurement_services.firestore

    staged = await stage_best_price_order(
        shop_id=demo_shop_id,
        session_id=DEMO_SESSION_ID,
        items=[
            {"item_query": "tel", "qty": 15},
            {"item_query": "cheeni", "qty": 20},
        ],
    )

    draft_id = staged["draft_id"]
    assert isinstance(draft_id, str) and draft_id.startswith("draft_")
    assert staged["shop_id"] == demo_shop_id
    assert staged["status"] == "AWAITING_CONFIRMATION"
    assert staged["unmatched_items"] == []
    assert staged["total_inr"] == 2955.0
    assert staged["total_savings_inr"] == 145.0

    groups_by_supplier = {group["supplier_name"]: group for group in staged["orders"]}
    assert set(groups_by_supplier.keys()) == {"Sharma Wholesale", "Gupta Traders"}

    sharma_group = groups_by_supplier["Sharma Wholesale"]
    assert sharma_group["channel"] == "whatsapp"
    assert sharma_group["subtotal_inr"] == 2115.0
    assert len(sharma_group["items"]) == 1
    oil_item = sharma_group["items"][0]
    assert oil_item["sku_id"] == "mustard_oil_1l"
    assert oil_item["qty"] == 15.0
    assert oil_item["unit"] == "L"
    assert oil_item["unit_price_inr"] == 141.0
    assert oil_item["line_total_inr"] == 2115.0
    assert oil_item["line_savings_inr"] == 105.0
    assert oil_item["last_price_inr"] == 148.0
    assert oil_item["last_supplier_name"] == "Gupta Traders"

    gupta_group = groups_by_supplier["Gupta Traders"]
    assert gupta_group["channel"] == "call"
    assert gupta_group["subtotal_inr"] == 840.0
    assert len(gupta_group["items"]) == 1
    cheeni_item = gupta_group["items"][0]
    assert cheeni_item["sku_id"] == "cheeni_1kg"
    assert cheeni_item["qty"] == 20.0
    assert cheeni_item["unit"] == "kg"
    assert cheeni_item["unit_price_inr"] == 42.0
    assert cheeni_item["line_total_inr"] == 840.0
    assert cheeni_item["line_savings_inr"] == 40.0
    assert cheeni_item["last_price_inr"] == 44.0

    # Persisted in pending_confirmations as AWAITING_CONFIRMATION, with zero confirmed orders
    saved_draft = await fs.get_order_draft(demo_shop_id, draft_id)
    assert saved_draft is not None
    assert saved_draft.status == "AWAITING_CONFIRMATION"
    assert saved_draft.total_inr == 2955.0
    assert saved_draft.total_savings_inr == 145.0
    assert await fs.list_confirmed_orders(demo_shop_id) == []

    # Verify ORDER_DRAFT_CREATED emitted onto sess_demo_01 queue
    assert get_session_queue(DEMO_SESSION_ID) is not None
    events = drain_session_events(DEMO_SESSION_ID)
    assert len(events) == 1
    assert events[0].type == "ui_event"
    assert events[0].event == "ORDER_DRAFT_CREATED"
    assert events[0].payload["draft_id"] == draft_id
    assert events[0].payload["status"] == "AWAITING_CONFIRMATION"
    assert events[0].payload["total_inr"] == 2955.0
    assert events[0].payload["total_savings_inr"] == 145.0


@pytest.mark.asyncio
async def test_execute_confirmed_order_and_double_haan_idempotency(
    procurement_services: ToolServices,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """(b) Confirming dispatches 2 orders once; second confirmation is idempotent without re-dispatch."""
    fs = procurement_services.firestore
    dispatch_spy = AsyncMock(wraps=procurement_services.comms.dispatch_order)
    gmail_spy = AsyncMock(wraps=procurement_services.gmail.send_purchase_order)
    monkeypatch.setattr(procurement_services.comms, "dispatch_order", dispatch_spy)
    monkeypatch.setattr(procurement_services.gmail, "send_purchase_order", gmail_spy)

    staged = await stage_best_price_order(
        shop_id=demo_shop_id,
        session_id=DEMO_SESSION_ID,
        items=[
            {"item_query": "tel", "qty": 15},
            {"item_query": "cheeni", "qty": 20},
        ],
    )
    draft_id = staged["draft_id"]
    drain_session_events(DEMO_SESSION_ID)  # Clear ORDER_DRAFT_CREATED before confirm step
    assert dispatch_spy.await_count == 0

    # First confirmation ("haan")
    first_confirm = await execute_confirmed_order(
        shop_id=demo_shop_id,
        draft_id=draft_id,
        confirmation_source="voice",
        session_id=DEMO_SESSION_ID,
    )
    assert first_confirm["confirmed"] is True
    assert first_confirm["already_confirmed"] is False
    assert first_confirm["draft_id"] == draft_id
    assert first_confirm["status"] == "CONFIRMED"
    assert first_confirm["total_inr"] == 2955.0
    assert first_confirm["total_savings_inr"] == 145.0
    assert len(first_confirm["orders"]) == 2

    draft = await fs.get_order_draft(demo_shop_id, draft_id)
    assert draft is not None
    assert draft.status == "CONFIRMED"

    confirmed_docs = await fs.list_confirmed_orders(demo_shop_id, draft_id=draft_id)
    assert len(confirmed_docs) == 2
    assert {o.dispatch_status for o in confirmed_docs} == {"MOCK_DISPATCHED"}
    assert {o.supplier_name for o in confirmed_docs} == {"Sharma Wholesale", "Gupta Traders"}
    assert dispatch_spy.await_count == 2
    assert gmail_spy.await_count == 2

    # UI event ORDER_DISPATCHED emitted
    ui_events = drain_session_events(DEMO_SESSION_ID)
    assert len(ui_events) == 1
    assert ui_events[0].event == "ORDER_DISPATCHED"
    assert ui_events[0].payload["draft_id"] == draft_id
    assert ui_events[0].payload["status"] == "CONFIRMED"
    assert len(ui_events[0].payload["orders"]) == 2

    # Pub/Sub order.confirmed events published (1 per ConfirmedOrder) + seller inventory.updated events
    order_events = [
        evt
        for evt in procurement_services.pubsub.published_events
        if evt.event_type == "order.confirmed"
    ]
    assert len(order_events) == 2
    assert all(evt.shop_id == demo_shop_id for evt in order_events)
    assert {evt.payload["draft_id"] for evt in order_events} == {draft_id}

    seller_inv_events = [
        evt
        for evt in procurement_services.pubsub.published_events
        if evt.event_type == "inventory.updated"
    ]
    assert len(seller_inv_events) == 2
    assert {evt.shop_id for evt in seller_inv_events} == {
        "shop_sharma_wholesale",
        "shop_gupta_traders",
    }

    # Verify peer seller shops' inventory & quote quantities decremented atomically
    sharma_oil = await fs.get_sku("shop_sharma_wholesale", "mustard_oil_1l")
    gupta_cheeni = await fs.get_sku("shop_gupta_traders", "cheeni_1kg")
    assert sharma_oil is not None and sharma_oil.current_qty == 185.0
    assert gupta_cheeni is not None and gupta_cheeni.current_qty == 180.0
    sharma_quote = await fs.get_resale_quote("shop_sharma_wholesale", "quote_mustard_sharma")
    gupta_quote = await fs.get_resale_quote("shop_gupta_traders", "quote_cheeni_gupta")
    assert sharma_quote is not None and sharma_quote.qty == 35.0
    assert gupta_quote is not None and gupta_quote.qty == 30.0

    # Second confirmation (double-"haan" idempotency) must NOT re-dispatch or duplicate orders
    second_confirm = await execute_confirmed_order(
        shop_id=demo_shop_id,
        draft_id=draft_id,
        confirmation_source="voice",
        session_id=DEMO_SESSION_ID,
    )
    assert second_confirm["confirmed"] is True
    assert second_confirm["already_confirmed"] is True
    assert second_confirm["draft_id"] == draft_id
    assert second_confirm["status"] == "CONFIRMED"
    assert len(second_confirm["orders"]) == 2

    assert dispatch_spy.await_count == 2
    assert gmail_spy.await_count == 2
    assert len(await fs.list_confirmed_orders(demo_shop_id)) == 2
    assert len(procurement_services.pubsub.published_events) == 4
    assert drain_session_events(DEMO_SESSION_ID) == []


@pytest.mark.asyncio
async def test_expired_and_cancelled_drafts_cannot_be_dispatched(
    procurement_services: ToolServices,
    demo_shop_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """(c) Expired and cancelled drafts are rejected with confirmed=False and 0 orders."""
    fs = procurement_services.firestore
    dispatch_spy = AsyncMock(wraps=procurement_services.comms.dispatch_order)
    monkeypatch.setattr(procurement_services.comms, "dispatch_order", dispatch_spy)

    # 1. Expired draft (expires_at in the past)
    staged_exp = await stage_best_price_order(
        shop_id=demo_shop_id,
        session_id=DEMO_SESSION_ID,
        items=[{"item_query": "tel", "qty": 15}],
    )
    expired_draft_id = staged_exp["draft_id"]
    draft_obj = await fs.get_order_draft(demo_shop_id, expired_draft_id)
    assert draft_obj is not None
    await fs.create_order_draft(
        demo_shop_id,
        draft_obj.model_copy(update={"expires_at": utc_now() - timedelta(minutes=10)}),
    )
    drain_session_events(DEMO_SESSION_ID)

    exp_result = await execute_confirmed_order(
        shop_id=demo_shop_id,
        draft_id=expired_draft_id,
        session_id=DEMO_SESSION_ID,
    )
    assert exp_result["confirmed"] is False
    assert exp_result["error_code"] == "DRAFT_EXPIRED"
    assert dispatch_spy.await_count == 0
    assert await fs.list_confirmed_orders(demo_shop_id) == []
    assert procurement_services.pubsub.published_events == []
    assert drain_session_events(DEMO_SESSION_ID) == []
    refreshed_exp = await fs.get_order_draft(demo_shop_id, expired_draft_id)
    assert refreshed_exp is not None
    assert refreshed_exp.status == "EXPIRED"

    # 2. Cancelled draft via cancel_order_draft
    staged_cancel = await stage_best_price_order(
        shop_id=demo_shop_id,
        session_id=DEMO_SESSION_ID,
        items=[{"item_query": "cheeni", "qty": 20}],
    )
    cancelled_draft_id = staged_cancel["draft_id"]
    drain_session_events(DEMO_SESSION_ID)

    cancel_res = await cancel_order_draft(demo_shop_id, cancelled_draft_id)
    assert cancel_res["cancelled"] is True
    assert cancel_res["status"] == "CANCELLED"

    cancel_exec = await execute_confirmed_order(
        shop_id=demo_shop_id,
        draft_id=cancelled_draft_id,
        session_id=DEMO_SESSION_ID,
    )
    assert cancel_exec["confirmed"] is False
    assert cancel_exec["error_code"] == "DRAFT_CANCELLED"
    assert dispatch_spy.await_count == 0
    assert await fs.list_confirmed_orders(demo_shop_id) == []
    assert procurement_services.pubsub.published_events == []
    assert drain_session_events(DEMO_SESSION_ID) == []
    refreshed_cancel = await fs.get_order_draft(demo_shop_id, cancelled_draft_id)
    assert refreshed_cancel is not None
    assert refreshed_cancel.status == "CANCELLED"

    # 3. Missing draft also fails safely without dispatch
    missing_exec = await execute_confirmed_order(
        shop_id=demo_shop_id,
        draft_id="draft_nonexistent",
        session_id=DEMO_SESSION_ID,
    )
    assert missing_exec["confirmed"] is False
    assert missing_exec["error_code"] == "DRAFT_NOT_FOUND"
    assert dispatch_spy.await_count == 0
    assert await fs.list_confirmed_orders(demo_shop_id) == []


def test_adk_agents_import_and_use_settings_model_ids() -> None:
    """(d) ADK agents import cleanly, read model IDs from Settings, and isolate google_search."""
    settings = get_settings()

    assert store_manager.model == settings.LIVE_MODEL_ID
    assert clerk_agent.model == settings.SPECIALIST_MODEL_ID
    assert forecaster_agent.model == settings.SPECIALIST_MODEL_ID
    assert procurement_agent.model == settings.SPECIALIST_MODEL_ID
    assert search_agent.model == settings.SPECIALIST_MODEL_ID

    # search_agent must contain only the built-in google_search tool
    assert len(search_agent.tools) == 1
    assert search_agent.tools[0] is google_search

    # store_manager must never mix google_search directly with custom function tools
    assert google_search not in store_manager.tools
    wrapped_agent_names = {
        tool.agent.name for tool in store_manager.tools if isinstance(tool, AgentTool)
    }
    assert {"forecaster_agent", "search_agent"}.issubset(wrapped_agent_names)

    # Builders must honor overridden Settings rather than hardcoded model IDs
    custom_settings = Settings(
        GCP_PROJECT_ID="parchi-custom-test",
        GCS_BILLS_BUCKET="parchi-custom-bills",
        LIVE_MODEL_ID="gemini-custom-live",
        SPECIALIST_MODEL_ID="gemini-custom-specialist",
        DEFAULT_SHOP_CITY="Jaipur",
    )
    assert build_store_manager(custom_settings).model == "gemini-custom-live"
    assert build_clerk_agent(custom_settings).model == "gemini-custom-specialist"
    assert build_forecaster_agent(custom_settings).model == "gemini-custom-specialist"
    assert build_procurement_agent(custom_settings).model == "gemini-custom-specialist"
    custom_search = build_search_agent(custom_settings)
    assert custom_search.model == "gemini-custom-specialist"
    assert custom_search.tools == [google_search]
