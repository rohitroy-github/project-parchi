"""Integration tests for shopkeeper auth, multi-tenant shop creation, inventory CRUD, and orders."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from app.api.pubsub_routes import set_sheets_client
from app.config import Settings
from app.main import create_app
from app.services.bigquery_client import BigQueryClient
from app.services.comms_adapter import CommsAdapter
from app.services.firestore_client import FirestoreClient
from app.services.gmail_client import GmailClient
from app.services.pubsub_client import PubSubClient
from app.services.sheets_client import SheetsClient
from app.services.storage_client import StorageClient
from app.tools import configure_services, reset_services
from app.tools.procurement_tools import stage_best_price_order
from scripts.seed_demo_data import seed_shop_demo_data


@pytest.fixture
def auth_client(test_settings: Settings, demo_shop_id: str) -> Iterator[TestClient]:
    """Isolated TestClient with seeded shop_demo_01 and in-memory auth/shop collections."""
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
    set_sheets_client(SheetsClient(settings=test_settings))
    configure_services(
        settings=test_settings,
        firestore=fs,
        bigquery=bq,
        storage=storage,
        pubsub=pubsub,
        gmail=gmail,
        comms=comms,
    )
    app = create_app(configure_default_services=False)
    try:
        with TestClient(app) as client:
            yield client
    finally:
        set_sheets_client(None)
        reset_services()


def test_signup_login_profile_and_unique_shop_id(auth_client: TestClient) -> None:
    """Verify signup creates unique shop_id, normalizes fields, and login/me/profile work."""
    signup_resp = auth_client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Ramesh Gupta",
            "shop_name": "Gupta Kirana Store",
            "phone": "+91 98765 43210",
            "email": "Ramesh@Example.COM",
            "password": "secret123",
            "gst_no": " 27aabcu9603r1zm ",
            "city": "Kolkata",
            "preferred_language": "hinglish",
        },
    )
    assert signup_resp.status_code == 201
    body = signup_resp.json()
    assert body["ok"] is True
    assert body["user"]["uid"].startswith("usr_")
    assert body["user"]["email"] == "ramesh@example.com"
    assert body["user"]["displayName"] == "Ramesh Gupta"
    assert body["shop_id"].startswith("shop_gupta_kirana_store_")
    assert body["profile"]["shop_id"] == body["shop_id"]
    assert body["profile"]["phone"] == "9876543210"
    assert body["profile"]["gst_no"] == "27AABCU9603R1ZM"
    assert body["profile"]["onboarded"] is True
    assert body["access_token"]

    shop_id = body["shop_id"]
    uid = body["user"]["uid"]
    token = body["access_token"]

    # Starter inventory is immediately available under the new shopkeeper's shop_id
    inv_resp = auth_client.get(f"/api/v1/shops/{shop_id}/inventory")
    assert inv_resp.status_code == 200
    assert inv_resp.json()["total_count"] == 28

    # Duplicate email returns 409 with frontend i18n messageKey
    dup_resp = auth_client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Another User",
            "shop_name": "Other Store",
            "phone": "9876543211",
            "email": "ramesh@example.com",
            "password": "secret123",
            "city": "Delhi",
        },
    )
    assert dup_resp.status_code == 409
    assert dup_resp.json()["messageKey"] == "auth.error.emailInUse"

    # Login succeeds with normalized email
    login_resp = auth_client.post(
        "/api/v1/auth/login",
        json={"email": "  RAMESH@example.com ", "password": "secret123"},
    )
    assert login_resp.status_code == 200
    assert login_resp.json()["shop_id"] == shop_id
    assert login_resp.json()["user"]["uid"] == uid

    # Wrong password returns 401 with auth.error.wrongCredentials
    bad_login = auth_client.post(
        "/api/v1/auth/login",
        json={"email": "ramesh@example.com", "password": "wrongpassword"},
    )
    assert bad_login.status_code == 401
    assert bad_login.json()["messageKey"] == "auth.error.wrongCredentials"

    # /auth/me validates Bearer token
    me_resp = auth_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["shop_id"] == shop_id

    unauth_resp = auth_client.get("/api/v1/auth/me")
    assert unauth_resp.status_code == 401

    # Profile GET & PUT persist language and voice_rate
    update_resp = auth_client.put(
        f"/api/v1/auth/profile/{uid}",
        json={"preferred_language": "hi", "voice_rate": 1.2},
    )
    assert update_resp.status_code == 200
    assert update_resp.json()["preferred_language"] == "hi"
    assert update_resp.json()["voice_rate"] == 1.2

    get_prof = auth_client.get(f"/api/v1/auth/profile/{uid}")
    assert get_prof.status_code == 200
    assert get_prof.json()["preferred_language"] == "hi"


def test_shop_isolation_inventory_crud_and_orders_history(auth_client: TestClient) -> None:
    """Verify two shopkeepers get distinct isolated shop_ids, persistent inventory CRUD, and orders."""
    shop_a = auth_client.post(
        "/api/v1/shops",
        json={
            "shopkeeper_name": "Asha Devi",
            "shop_name": "Asha General Store",
            "phone": "9811122233",
            "email": "asha@example.com",
            "city": "Patna",
            "seed_starter_inventory": False,
        },
    )
    assert shop_a.status_code == 201
    shop_a_id = shop_a.json()["shop"]["shop_id"]
    assert shop_a.json()["seeded_skus"] == 0

    # Empty inventory initially when seed_starter_inventory=False
    assert auth_client.get(f"/api/v1/shops/{shop_a_id}/inventory").json()["total_count"] == 0

    # Create SKU
    created = auth_client.post(
        f"/api/v1/shops/{shop_a_id}/inventory",
        json={
            "name": "Amul Paneer 200g",
            "aliases": ["paneer"],
            "unit": "packet",
            "current_qty": 10,
            "reorder_threshold": 4,
            "avg_daily_burn": 2,
        },
    )
    assert created.status_code == 201
    sku_id = created.json()["sku_id"]
    assert created.json()["days_left"] == 5.0

    # Update SKU
    updated = auth_client.put(
        f"/api/v1/shops/{shop_a_id}/inventory/{sku_id}",
        json={"current_qty": 4, "name": "Fresh Amul Paneer 200g"},
    )
    assert updated.status_code == 200
    assert updated.json()["current_qty"] == 4.0
    assert updated.json()["days_left"] == 2.0

    # Verify isolation against shop_demo_01
    demo_inv = auth_client.get("/api/v1/shops/shop_demo_01/inventory").json()
    assert demo_inv["total_count"] == 28
    assert all(item["sku_id"] != sku_id for item in demo_inv["items"])

    # Delete SKU
    deleted = auth_client.delete(f"/api/v1/shops/{shop_a_id}/inventory/{sku_id}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert auth_client.get(f"/api/v1/shops/{shop_a_id}/inventory").json()["total_count"] == 0

    # Orders history on shop_demo_01 after confirming a draft
    portal = auth_client.portal
    assert portal is not None
    staged = portal.call(
        stage_best_price_order,
        "shop_demo_01",
        "sess_orders_hist",
        [{"item_query": "tel", "qty": 15}],
    )
    confirm_resp = auth_client.post(
        f"/api/v1/shops/shop_demo_01/orders/{staged['draft_id']}/confirm"
    )
    assert confirm_resp.status_code == 200

    orders_resp = auth_client.get("/api/v1/shops/shop_demo_01/orders")
    assert orders_resp.status_code == 200
    assert orders_resp.json()["total_count"] == 1
    assert orders_resp.json()["orders"][0]["draft_id"] == staged["draft_id"]


def test_new_shop_can_order_with_the_item_keys_gemini_sends(auth_client: TestClient) -> None:
    """A freshly signed-up shop stages an order whichever key spelling the model uses."""
    signup_resp = auth_client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Asha Devi",
            "shop_name": "Asha General Store",
            "phone": "9811122233",
            "email": "asha@example.com",
            "password": "secret123",
            "city": "Kolkata",
        },
    )
    assert signup_resp.status_code == 201
    shop_id = signup_resp.json()["shop_id"]

    portal = auth_client.portal
    assert portal is not None
    for items in (
        # What Gemini tends to send: `item` / `name` and `quantity`.
        [{"item": "chini", "quantity": 10}, {"name": "sarson tel", "quantity": 5}],
        # The documented shape.
        [{"item_query": "chini", "qty": 10}, {"item_query": "sarson tel", "qty": 5}],
    ):
        staged = portal.call(stage_best_price_order, shop_id, "sess_new_shop", items)
        assert staged["status"] == "AWAITING_CONFIRMATION", staged
        assert staged["unmatched_items"] == []
        skus = {line["sku_id"] for order in staged["orders"] for line in order["items"]}
        assert skus == {"cheeni_1kg", "mustard_oil_1l"}
