"""Tests for shopkeeper-only excess-stock resale, inter-shop ordering, and khata user_id."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.pubsub_routes import set_sheets_client
from app.config import Settings
from app.main import create_app
from app.schemas.domain import ConfirmedOrder, KhataUser, SKU, SupplierQuote
from app.services.bigquery_client import BigQueryClient
from app.services.comms_adapter import CommsAdapter
from app.services.firestore_client import FirestoreClient, gcp_firestore
from app.services.geo import (
    encode_geohash,
    geohash_neighbors,
    geohash_query_prefixes,
    haversine_km,
    normalize_city,
)
from app.services.gmail_client import GmailClient
from app.services.pubsub_client import PubSubClient
from app.services.sheets_client import SheetsClient
from app.services.storage_client import StorageClient
from app.tools import ToolServices, configure_services, reset_services
from app.tools.procurement_tools import stage_best_price_order
from scripts.seed_demo_data import seed_shop_demo_data


@pytest.fixture
def api_env(test_settings: Settings, demo_shop_id: str) -> Iterator[tuple[TestClient, ToolServices]]:
    """Isolated FastAPI TestClient wired to seeded in-memory services."""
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
    services = configure_services(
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
            yield client, services
    finally:
        set_sheets_client(None)
        reset_services()


def test_receive_creates_missing_inventory_and_is_idempotent(
    api_env: tuple[TestClient, ToolServices], demo_shop_id: str,
) -> None:
    client, services = api_env
    order = ConfirmedOrder.model_validate({
        "order_id": "ord_salt",
        "draft_id": "draft_salt",
        "supplier_id": "shop_seller",
        "supplier_name": "Salt Seller",
        "items": [{
            "sku_id": "salt_1kg",
            "sku_name": "Salt 1kg",
            "qty": 2,
            "unit": "packet",
            "unit_price_inr": 25,
            "last_price_inr": 27,
            "last_supplier_name": "",
            "line_total_inr": 50,
            "line_savings_inr": 4,
        }],
        "total_inr": 50,
        "savings_inr": 4,
        "dispatch_channel": "whatsapp",
        "dispatch_status": "MOCK_DISPATCHED",
        "external_ref": "mock_salt",
    })
    assert client.portal is not None
    client.portal.call(services.firestore.save_confirmed_order, demo_shop_id, order)

    url = f"/api/v1/shops/{demo_shop_id}/orders/{order.order_id}/receive"
    response = client.post(url)
    assert response.status_code == 200
    assert response.json()["order"]["received"] is True
    assert response.json()["already_received"] is False
    assert response.json()["updated_skus"] == ["salt_1kg"]
    salt = client.portal.call(services.firestore.get_sku, demo_shop_id, "salt_1kg")
    assert salt is not None
    assert salt.name == "Salt 1kg"
    assert salt.unit == "packet"
    assert salt.current_qty == 2
    assert salt.last_cost_price == 25
    assert salt.last_supplier_id == "shop_seller"
    assert salt.last_supplier_name == "Salt Seller"

    repeat = client.post(url)
    assert repeat.status_code == 200
    assert repeat.json()["already_received"] is True
    assert repeat.json()["updated_skus"] == []
    assert client.portal.call(services.firestore.get_sku, demo_shop_id, "salt_1kg") == salt


def test_geo_helpers_encode_neighbors_and_distance() -> None:
    """Verify city normalization, geohash encoding, neighbor expansion, and Haversine distance."""
    assert normalize_city("  New   Delhi ") == "new delhi"
    gh = encode_geohash(22.5726, 88.3639, precision=7)
    assert len(gh) == 7
    neighbors = geohash_neighbors(gh)
    assert len(neighbors) == 9
    assert gh in neighbors
    prefixes = geohash_query_prefixes(22.5726, 88.3639, radius_km=10.0)
    assert all(len(p) == 4 for p in prefixes)
    dist = haversine_km(22.5726, 88.3639, 22.5890, 88.3740)
    assert 1.5 <= dist <= 3.0


def test_independent_vendor_routes_and_quote_mutations_removed(
    api_env: tuple[TestClient, ToolServices],
) -> None:
    """Verify independent vendor routes and non-shop supplier-quote write routes are removed."""
    client, _ = api_env

    assert client.post("/api/v1/auth/signup-vendor", json={}).status_code == 404
    assert client.post("/api/v1/vendors", json={}).status_code == 404
    assert client.get("/api/v1/vendors").status_code == 404
    assert client.get("/api/v1/vendors/vnd_1").status_code == 404
    assert client.put("/api/v1/vendors/vnd_1", json={}).status_code == 404

    # Top-level supplier-quotes is read-only discovery; write methods are disallowed
    assert client.post("/api/v1/supplier-quotes", json={}).status_code == 405
    assert client.put("/api/v1/supplier-quotes/q_1", json={}).status_code == 405
    assert client.delete("/api/v1/supplier-quotes/q_1").status_code == 405


def test_khata_user_id_entries_for_suppliers_and_shopkeepers(
    api_env: tuple[TestClient, ToolServices],
    demo_shop_id: str,
) -> None:
    """Verify shops/{shop_id}/khata tracks debt owed to suppliers and peer shopkeepers (never customers)."""
    client, services = api_env
    fs = services.firestore
    assert fs._memory is not None

    # supplier_id/supplier_name coercion resolves into user_id/user_name, default party_type='supplier'
    alias_user = KhataUser.model_validate(
        {"supplier_id": "mandi_01", "supplier_name": "Mandi Wholesale", "balance_due_inr": 100.0}
    )
    assert alias_user.user_id == "mandi_01"
    assert alias_user.user_name == "Mandi Wholesale"
    assert alias_user.party_type == "supplier"

    # Sign up another shopkeeper
    other_shop = client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Bikram Sen",
            "shop_name": "Sen Enterprise",
            "phone": "9831112233",
            "email": "bikram@example.com",
            "password": "password123",
            "city": "Kolkata",
            "latitude": 22.5800,
            "longitude": 88.3700,
        },
    )
    assert other_shop.status_code == 201
    other_uid = other_shop.json()["user"]["uid"]
    other_shop_id = other_shop.json()["shop_id"]
    assert other_shop.json()["role"] == "shopkeeper"
    assert "vendor_id" not in other_shop.json()

    # Create payable khata accounts under shop_demo_01 (one peer shopkeeper, one external supplier)
    resp = client.post(
        f"/api/v1/shops/{demo_shop_id}/khata",
        json={
            "user_id": other_uid,
            "user_name": "Bikram Sen (Sen Enterprise)",
            "party_type": "shopkeeper",
            "shop_id": other_shop_id,
            "balance_due_inr": 500.0,
        },
    )
    assert resp.status_code == 201

    sup_resp = client.post(
        f"/api/v1/shops/{demo_shop_id}/khata",
        json={
            "supplier_id": "burrabazar_dal_house",
            "supplier_name": "Burrabazar Dal House",
            "party_type": "supplier",
            "phone": "9830001122",
            "balance_due_inr": 1000.0,
        },
    )
    assert sup_resp.status_code == 201

    # Retail 'customer' and removed 'vendor' party_types are rejected with 422
    for invalid_party in ("customer", "vendor"):
        bad_party = client.post(
            f"/api/v1/shops/{demo_shop_id}/khata",
            json={"user_name": "Invalid Party", "party_type": invalid_party},
        )
        assert bad_party.status_code == 422

    # Record credit (debt incurred) & payment (repayment) entries
    credit_resp = client.post(
        f"/api/v1/shops/{demo_shop_id}/khata/{other_uid}/entries",
        json={"amount_inr": 250.0, "entry_type": "credit", "note": "Inter-shop sugar debt"},
    )
    assert credit_resp.status_code == 201
    assert credit_resp.json()["user"]["user_id"] == other_uid
    assert credit_resp.json()["user"]["balance_due_inr"] == 750.0
    assert credit_resp.json()["entry"]["user_id"] == other_uid

    repay_resp = client.post(
        f"/api/v1/shops/{demo_shop_id}/khata/burrabazar_dal_house/entries",
        json={"amount_inr": 400.0, "entry_type": "payment", "note": "UPI repayment to supplier"},
    )
    assert repay_resp.status_code == 201
    assert repay_resp.json()["user"]["balance_due_inr"] == 600.0

    # GET single khata account, list with party_type filter & total_payable_inr, and DELETE
    single = client.get(f"/api/v1/shops/{demo_shop_id}/khata/{other_uid}")
    assert single.status_code == 200
    assert single.json()["balance_due_inr"] == 750.0

    suppliers_only = client.get(f"/api/v1/shops/{demo_shop_id}/khata", params={"party_type": "supplier"})
    assert suppliers_only.status_code == 200
    assert all(u["party_type"] == "supplier" for u in suppliers_only.json()["users"])

    all_payables = client.get(f"/api/v1/shops/{demo_shop_id}/khata")
    assert all_payables.status_code == 200
    expected_total = round(sum(u["balance_due_inr"] for u in all_payables.json()["users"]), 2)
    assert all_payables.json()["total_payable_inr"] == expected_total

    entries_resp = client.get(f"/api/v1/shops/{demo_shop_id}/khata/{other_uid}/entries")
    assert entries_resp.status_code == 200
    assert entries_resp.json()["user_id"] == other_uid
    assert entries_resp.json()["total_count"] == 1
    assert len(fs._memory.entries_collection(demo_shop_id, other_uid)) == 1

    deleted = client.delete(f"/api/v1/shops/{demo_shop_id}/khata/burrabazar_dal_house")
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted": True, "user_id": "burrabazar_dal_house"}
    assert client.get(f"/api/v1/shops/{demo_shop_id}/khata/burrabazar_dal_house").status_code == 404
    assert client.delete(f"/api/v1/shops/{demo_shop_id}/khata/burrabazar_dal_house").status_code == 404

    khata_events = [e for e in services.pubsub.published_events if e.event_type == "khata.updated"]
    assert len(khata_events) == 2
    assert khata_events[0].payload["user_id"] == other_uid
    assert khata_events[0].payload["party_type"] == "shopkeeper"


def test_excess_stock_validation_and_shared_quote_sync(
    api_env: tuple[TestClient, ToolServices],
) -> None:
    """Shopkeepers can only sell excess stock present in their inventory and stay synced."""
    client, services = api_env
    fs = services.firestore
    assert fs._memory is not None

    signup_resp = client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Asha Devi",
            "shop_name": "Asha Kirana",
            "phone": "9830100001",
            "email": "asha.sync@example.com",
            "password": "password123",
            "city": "  Kolkata ",
            "latitude": 22.5726,
            "longitude": 88.3639,
            "seed_starter_inventory": False,
        },
    )
    assert signup_resp.status_code == 201
    shop_a = signup_resp.json()["shop_id"]
    owner_a = signup_resp.json()["user"]["uid"]

    # Add 40 packets of atta_5kg to inventory (user's exact scenario)
    inv_create = client.post(
        f"/api/v1/shops/{shop_a}/inventory",
        json={
            "sku_id": "atta_5kg",
            "name": "Aashirvaad Atta 5 kg",
            "aliases": ["atta", "aata"],
            "unit": "packet",
            "pack_size": 5.0,
            "current_qty": 40.0,
            "reorder_threshold": 8.0,
            "avg_daily_burn": 2.0,
            "last_cost_price": 235.0,
        },
    )
    assert inv_create.status_code == 201

    # 1. Listing an item NOT in shop inventory fails with 404
    missing_item = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"sku_id": "nonexistent_sku", "qty": 5, "price": 100.0},
    )
    assert missing_item.status_code == 404

    # 2. Listing with incompatible unit fails with 400
    bad_unit = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"sku_id": "atta_5kg", "qty": 10, "unit": "L", "price": 218.0},
    )
    assert bad_unit.status_code == 400

    # 3. Listing more than available inventory (50 > 40) fails with 409
    too_much = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"sku_id": "atta_5kg", "qty": 50, "price": 218.0},
    )
    assert too_much.status_code == 409

    # 4. List 10 packs of atta (omitting unit defaults to inventory SKU unit 'packet')
    create_resp = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={
            "sku_id": "atta_5kg",
            "qty": 10,
            "price": 218.0,
            "note": "Surplus festive stock",
        },
    )
    assert create_resp.status_code == 201

    # Also test creating a resale quote using Hinglish item name ('atta') without sku_id
    by_alias = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"item": "atta", "qty": 5, "price": 219.0},
    )
    assert by_alias.status_code == 201
    assert by_alias.json()["sku_id"] == "atta_5kg"
    assert client.delete(f"/api/v1/shops/{shop_a}/resale-quotes/{by_alias.json()['quote_id']}").status_code == 200
    created = create_resp.json()
    quote_id = created["quote_id"]
    assert created["id"] == quote_id
    assert created["shop_id"] == shop_a
    assert created["owner_id"] == owner_a
    assert created["article_id"] == "atta_5kg"
    assert created["sku_id"] == "atta_5kg"
    assert created["unit"] == "packet"
    assert created["source_type"] == "shop_resale"
    assert created["price"] == 218.0
    assert created["unit_price_inr"] == 218.0
    assert created["supplier_price"] == 235.0
    assert created["normalized_city"] == "kolkata"
    assert created["geopoint"] == {"latitude": 22.5726, "longitude": 88.3639}
    assert created["geohash"] == encode_geohash(22.5726, 88.3639, precision=9)

    # Attempting to list 35 more while 10 are already active (10 + 35 > 40) fails with 409
    over_alloc = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"sku_id": "atta_5kg", "qty": 35, "price": 220.0},
    )
    assert over_alloc.status_code == 409

    # Exact identical document exists in BOTH collections
    assert fs._memory.collection(shop_a, "resale_quotes")[quote_id] == fs._memory.supplier_quotes[quote_id]

    # Update qty 10 -> 15 and mark sold manually -> deducts 15 from inventory (40 -> 25)
    update_resp = client.put(
        f"/api/v1/shops/{shop_a}/resale-quotes/{quote_id}",
        json={"price": 212.0, "qty": 15, "status": "sold"},
    )
    assert update_resp.status_code == 200
    assert update_resp.json()["price"] == 212.0
    assert update_resp.json()["status"] == "sold"
    assert fs._memory.collection(shop_a, "resale_quotes")[quote_id] == fs._memory.supplier_quotes[quote_id]

    inv_after_sold = client.get(f"/api/v1/shops/{shop_a}/inventory").json()["items"][0]
    assert inv_after_sold["current_qty"] == 25.0

    # Toggling sold -> active restores those 15 packets back (25 -> 40)
    reopen_resp = client.put(
        f"/api/v1/shops/{shop_a}/resale-quotes/{quote_id}",
        json={"status": "active"},
    )
    assert reopen_resp.status_code == 200
    assert client.get(f"/api/v1/shops/{shop_a}/inventory").json()["items"][0]["current_qty"] == 40.0

    # Delete removes from both collections
    del_resp = client.delete(f"/api/v1/shops/{shop_a}/resale-quotes/{quote_id}")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "quote_id": quote_id}
    assert quote_id not in fs._memory.collection(shop_a, "resale_quotes")
    assert quote_id not in fs._memory.supplier_quotes
    assert client.delete(f"/api/v1/shops/{shop_a}/resale-quotes/{quote_id}").status_code == 404


def test_shop_to_shop_order_stage_confirm_deduction_and_receive(
    api_env: tuple[TestClient, ToolServices],
) -> None:
    """End-to-end shopkeeper-to-shopkeeper excess stock selling, ordering, deduction, and receipt."""
    client, _ = api_env

    # Shop A in Kolkata (Park Street) with 40 packets of atta + 50 L mustard oil
    shop_a = client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Mohan Gupta",
            "shop_name": "Gupta Kirana",
            "phone": "9830100011",
            "email": "mohan.geo@example.com",
            "password": "password123",
            "city": "Kolkata",
            "latitude": 22.5530,
            "longitude": 88.3520,
            "seed_starter_inventory": False,
        },
    ).json()["shop_id"]

    client.post(
        f"/api/v1/shops/{shop_a}/inventory",
        json={
            "sku_id": "atta_5kg",
            "name": "Aashirvaad Atta 5 kg",
            "aliases": ["atta"],
            "unit": "packet",
            "pack_size": 5.0,
            "current_qty": 40.0,
            "reorder_threshold": 8.0,
            "avg_daily_burn": 2.0,
            "last_cost_price": 235.0,
        },
    )
    client.post(
        f"/api/v1/shops/{shop_a}/inventory",
        json={
            "sku_id": "mustard_oil_1l",
            "name": "Fortune Mustard Oil 1L",
            "aliases": ["tel", "sarson tel"],
            "unit": "L",
            "pack_size": 1.0,
            "current_qty": 50.0,
            "reorder_threshold": 10.0,
            "avg_daily_burn": 2.5,
            "last_cost_price": 148.0,
        },
    )

    # Shop B in Kolkata (Esplanade — ~1.6 km from Shop A)
    shop_b = client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Ritu Sen",
            "shop_name": "Sen Bazaar",
            "phone": "9830100022",
            "email": "ritu.geo@example.com",
            "password": "password123",
            "city": "Kolkata",
            "latitude": 22.5675,
            "longitude": 88.3500,
        },
    ).json()["shop_id"]

    # Shop C in Patna (outside Kolkata)
    shop_patna = client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Kundan Jha",
            "shop_name": "Patna Mart",
            "phone": "9830100033",
            "email": "kundan@example.com",
            "password": "password123",
            "city": "Patna",
            "latitude": 25.5941,
            "longitude": 85.1376,
            "seed_starter_inventory": False,
        },
    ).json()["shop_id"]
    client.post(
        f"/api/v1/shops/{shop_patna}/inventory",
        json={
            "sku_id": "mustard_oil_1l",
            "name": "Fortune Mustard Oil 1L",
            "unit": "L",
            "current_qty": 50.0,
            "last_cost_price": 148.0,
        },
    )

    # Shop directory listing by city
    kolkata_shops = client.get("/api/v1/shops", params={"city": "kolkata"})
    assert kolkata_shops.status_code == 200
    kolkata_ids = {s["shop_id"] for s in kolkata_shops.json()["shops"]}
    assert {shop_a, shop_b}.issubset(kolkata_ids)
    assert shop_patna not in kolkata_ids

    # Shop A offers 10 packets of atta (at 215 INR) and 20 L mustard oil (at 135 INR)
    q_atta = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"sku_id": "atta_5kg", "qty": 10, "price": 215.0},
    )
    assert q_atta.status_code == 201
    q_atta_id = q_atta.json()["quote_id"]

    q_oil = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"sku_id": "mustard_oil_1l", "qty": 20, "price": 135.0},
    )
    assert q_oil.status_code == 201

    # Patna shop posts a cheaper quote that MUST NOT show up in Kolkata city/nearest queries
    q_patna = client.post(
        f"/api/v1/shops/{shop_patna}/resale-quotes",
        json={"sku_id": "mustard_oil_1l", "qty": 30, "price": 120.0},
    )
    assert q_patna.status_code == 201

    # 1. Cross-shop city query
    city_resp = client.get(
        "/api/v1/supplier-quotes",
        params={"city": "  kolkata ", "article_id": "mustard_oil_1l", "status": "active"},
    )
    assert city_resp.status_code == 200
    city_prices = [q["price"] for q in city_resp.json()["quotes"]]
    assert city_prices == sorted(city_prices)
    assert city_prices[0] == 135.0
    assert 120.0 not in city_prices

    # 2. Nearest-supplier query around Esplanade (radius 5 km)
    nearest_resp = client.get(
        "/api/v1/supplier-quotes/nearest",
        params={"lat": 22.5675, "lng": 88.3500, "radius_km": 5.0, "article_id": "mustard_oil_1l"},
    )
    assert nearest_resp.status_code == 200
    nearest_quotes = nearest_resp.json()["quotes"]
    distances = [q["distance_km"] for q in nearest_quotes]
    assert distances == sorted(distances)
    assert all(q["normalized_city"] == "kolkata" for q in nearest_quotes)

    # 3. Shop B's /resale-quotes/nearby excludes Shop B and sees Shop A
    nearby_b = client.get(f"/api/v1/shops/{shop_b}/resale-quotes/nearby")
    assert nearby_b.status_code == 200
    assert any(q["quote_id"] == q_atta_id for q in nearby_b.json()["quotes"])

    # 4. Shop B stages an order via REST for 10 packets of atta from Shop A's quote
    b_atta_before = next(
        i["current_qty"]
        for i in client.get(f"/api/v1/shops/{shop_b}/inventory").json()["items"]
        if i["sku_id"] == "atta_5kg"
    )
    stage_resp = client.post(
        f"/api/v1/shops/{shop_b}/orders/stage",
        json={"items": [{"quote_id": q_atta_id, "qty": 10}]},
    )
    assert stage_resp.status_code == 200
    stage_body = stage_resp.json()
    assert stage_body["status"] == "AWAITING_CONFIRMATION"
    assert stage_body["orders"][0]["seller_shop_id"] == shop_a
    assert stage_body["orders"][0]["supplier_name"] == "Gupta Kirana"
    assert stage_body["total_inr"] == 2150.0
    draft_id = stage_body["draft_id"]

    # Confirm Shop B's order on credit -> Shop A's quote becomes sold (qty=0), inventory drops 40 -> 30,
    # and Shop B's khata records 2150.0 debt owed to Shop A ('Gupta Kirana')
    confirm_resp = client.post(
        f"/api/v1/shops/{shop_b}/orders/{draft_id}/confirm",
        json={"confirmation_source": "tap", "on_credit": True},
    )
    assert confirm_resp.status_code == 200
    order_id = confirm_resp.json()["orders"][0]["order_id"]

    shop_b_khata = client.get(f"/api/v1/shops/{shop_b}/khata/{shop_a}")
    assert shop_b_khata.status_code == 200
    assert shop_b_khata.json()["party_type"] == "shopkeeper"
    assert shop_b_khata.json()["shop_id"] == shop_a
    assert shop_b_khata.json()["balance_due_inr"] == 2150.0

    updated_quote = client.get(f"/api/v1/supplier-quotes/{q_atta_id}").json()
    assert updated_quote["qty"] == 0.0
    assert updated_quote["status"] == "sold"

    a_atta_after = next(
        i["current_qty"]
        for i in client.get(f"/api/v1/shops/{shop_a}/inventory").json()["items"]
        if i["sku_id"] == "atta_5kg"
    )
    assert a_atta_after == 30.0

    # Seller Shop A sees the incoming resale order on GET /sales-orders
    sales_orders = client.get(f"/api/v1/shops/{shop_a}/sales-orders")
    assert sales_orders.status_code == 200
    assert sales_orders.json()["total_count"] == 1
    assert sales_orders.json()["orders"][0]["buyer_shop_id"] == shop_b

    # Buyer Shop B marks order received -> adds 10 packets to Shop B inventory (idempotently)
    recv_1 = client.post(f"/api/v1/shops/{shop_b}/orders/{order_id}/receive")
    assert recv_1.status_code == 200
    assert recv_1.json()["already_received"] is False
    assert recv_1.json()["order"]["received"] is True
    assert recv_1.json()["updated_skus"] == ["atta_5kg"]

    recv_2 = client.post(f"/api/v1/shops/{shop_b}/orders/{order_id}/receive")
    assert recv_2.status_code == 200
    assert recv_2.json()["already_received"] is True

    b_atta_after = next(
        i["current_qty"]
        for i in client.get(f"/api/v1/shops/{shop_b}/inventory").json()["items"]
        if i["sku_id"] == "atta_5kg"
    )
    assert b_atta_after == b_atta_before + 10.0

    # 5. Voice tool procurement for Shop B also picks Shop A's cheapest mustard oil (135 INR)
    portal = client.portal
    assert portal is not None
    staged_b = portal.call(
        stage_best_price_order,
        shop_b,
        "sess_shop_b",
        [{"item_query": "sarson tel", "qty": 10}],
    )
    assert staged_b["status"] == "AWAITING_CONFIRMATION"
    assert staged_b["orders"][0]["supplier_name"] == "Gupta Kirana"
    assert staged_b["orders"][0]["items"][0]["unit_price_inr"] == 135.0

    # 6. Staging more qty than offered fails cleanly (no quote has >= 60 L)
    too_big = client.post(
        f"/api/v1/shops/{shop_b}/orders/stage",
        json={"items": [{"sku_id": "mustard_oil_1l", "qty": 60}]},
    )
    assert too_big.status_code == 200
    assert too_big.json()["status"] == "NO_MATCHING_ITEMS"

    # 7. If seller deletes/exhausts a quote after staging, confirming fails safely with 409
    q_oil_id = q_oil.json()["quote_id"]
    race_stage = client.post(
        f"/api/v1/shops/{shop_b}/orders/stage",
        json={"items": [{"quote_id": q_oil_id, "qty": 5}]},
    )
    assert race_stage.status_code == 200
    race_draft_id = race_stage.json()["draft_id"]
    assert client.delete(f"/api/v1/shops/{shop_a}/resale-quotes/{q_oil_id}").status_code == 200
    race_confirm = client.post(
        f"/api/v1/shops/{shop_b}/orders/{race_draft_id}/confirm",
        json={"confirmation_source": "tap"},
    )
    assert race_confirm.status_code == 409


@pytest.mark.asyncio
async def test_live_firestore_sdk_transactions_and_queries(test_settings: Settings) -> None:
    """Verify non-memory Firestore code paths write GeoPoint payloads, inventory-backed quotes, and khata entries."""

    class _FakeSnap:
        def __init__(self, data: dict[str, Any] | None) -> None:
            self._data = data
            self.exists = data is not None

        def to_dict(self) -> dict[str, Any] | None:
            return dict(self._data) if self._data is not None else None

    class _FakeDocRef:
        def __init__(self, store: dict[str, dict[str, Any]], path: str) -> None:
            self._store = store
            self.path = path

        async def get(self, transaction: Any = None) -> _FakeSnap:
            return _FakeSnap(self._store.get(self.path))

        async def set(self, data: dict[str, Any], merge: bool = False) -> None:
            if merge and self.path in self._store:
                self._store[self.path] = {**self._store[self.path], **data}
            else:
                self._store[self.path] = dict(data)

        async def delete(self) -> None:
            self._store.pop(self.path, None)

        def collection(self, name: str) -> "_FakeColRef":
            return _FakeColRef(self._store, f"{self.path}/{name}")

    class _FakeQuery:
        def __init__(
            self,
            store: dict[str, dict[str, Any]],
            prefix: str,
            filters: list[tuple[str, str, Any]] | None = None,
            orders: list[str] | None = None,
        ) -> None:
            self._store = store
            self._prefix = prefix
            self.filters = filters or []
            self.orders = orders or []

        def where(self, field: str, op: str, value: Any) -> "_FakeQuery":
            return _FakeQuery(
                self._store,
                self._prefix,
                [*self.filters, (field, op, value)],
                self.orders,
            )

        def order_by(self, field: str) -> "_FakeQuery":
            return _FakeQuery(
                self._store,
                self._prefix,
                self.filters,
                [*self.orders, field],
            )

        async def stream(self):
            for path, doc in list(self._store.items()):
                if not path.startswith(self._prefix + "/"):
                    continue
                if "/" in path[len(self._prefix) + 1 :]:
                    continue
                ok = True
                for field, op, value in self.filters:
                    actual = doc.get(field)
                    if op == "==" and actual != value:
                        ok = False
                    elif op == ">=" and (actual is None or actual < value):
                        ok = False
                    elif op == "<=" and (actual is None or actual > value):
                        ok = False
                if ok:
                    yield _FakeSnap(doc)

    class _FakeColRef(_FakeQuery):
        def __init__(self, store: dict[str, dict[str, Any]], prefix: str) -> None:
            super().__init__(store, prefix)

        def document(self, doc_id: str) -> _FakeDocRef:
            return _FakeDocRef(self._store, f"{self._prefix}/{doc_id}")

    class _FakeTxn:
        def __init__(self, store: dict[str, dict[str, Any]]) -> None:
            self._store = store
            self.ops: list[tuple[str, str, dict[str, Any] | None]] = []

        def set(self, ref: _FakeDocRef, data: dict[str, Any], merge: bool = False) -> None:
            self.ops.append(("set", ref.path, dict(data)))
            if merge and ref.path in self._store:
                self._store[ref.path] = {**self._store[ref.path], **data}
            else:
                self._store[ref.path] = dict(data)

        def delete(self, ref: _FakeDocRef) -> None:
            self.ops.append(("delete", ref.path, None))
            self._store.pop(ref.path, None)

    class _FakeDB:
        def __init__(self) -> None:
            self.store: dict[str, dict[str, Any]] = {}

        def collection(self, name: str) -> _FakeColRef:
            return _FakeColRef(self.store, name)

        def transaction(self) -> _FakeTxn:
            return _FakeTxn(self.store)

    orig_decorator = getattr(gcp_firestore, "async_transactional", None)
    if orig_decorator is not None:
        gcp_firestore.async_transactional = lambda fn: (lambda txn: fn(txn))

    try:
        fs = FirestoreClient(settings=test_settings, use_in_memory=False)
        fake_db = _FakeDB()
        fs._db = fake_db

        # 1. Khata write uses shops/shop_x/khata/usr_123/entries/...
        await fs.upsert_khata_user(
            "shop_x",
            KhataUser(user_id="usr_123", user_name="Ramesh Shop", party_type="shopkeeper"),
        )
        updated_user, entry = await fs.record_khata_entry_atomic(
            "shop_x",
            "usr_123",
            amount_inr=300.0,
            entry_type="credit",
            note="Inter-shop balance",
        )
        assert updated_user.balance_due_inr == 300.0
        assert f"shops/shop_x/khata/usr_123/entries/{entry.entry_id}" in fake_db.store

        # 2. Seed SKU in shop_x inventory (40 packets of atta)
        await fs.upsert_sku(
            "shop_x",
            SKU(
                sku_id="atta_5kg",
                name="Aashirvaad Atta 5 kg",
                unit="packet",
                pack_size=5.0,
                current_qty=40.0,
                avg_daily_burn=2.0,
                days_left=20.0,
            ),
        )

        # 3. Inventory-backed resale quote create/update/fulfill/delete syncs both docs with GeoPoint
        quote = SupplierQuote(
            quote_id="rq_shared_01",
            shop_id="shop_x",
            owner_id="usr_owner",
            source_type="shop_resale",
            article_id="atta_5kg",
            sku_id="atta_5kg",
            item="Aashirvaad Atta 5 kg",
            qty=10.0,
            unit="packet",
            price=225.0,
            city="Kolkata",
            latitude=22.5726,
            longitude=88.3639,
        )
        await fs.create_resale_quote_from_inventory_atomic("shop_x", quote)
        r_doc = fake_db.store["shops/shop_x/resale_quotes/rq_shared_01"]
        s_doc = fake_db.store["supplier_quotes/rq_shared_01"]
        assert r_doc == s_doc
        assert r_doc["normalized_city"] == "kolkata"
        if gcp_firestore is not None:
            assert isinstance(r_doc["geopoint"], gcp_firestore.GeoPoint)

        # Query city via Firestore query path
        queried = await fs.query_supplier_quotes(
            city="Kolkata",
            article_id="atta_5kg",
            status="active",
        )
        assert len(queried) == 1
        assert queried[0].quote_id == "rq_shared_01"

        # Query nearest via Firestore geohash path
        nearest = await fs.query_supplier_quotes(
            latitude=22.5726,
            longitude=88.3639,
            radius_km=5.0,
            article_id="atta_5kg",
            sort_by="distance",
        )
        assert len(nearest) == 1
        assert nearest[0].distance_km == 0.0

        # Update via inventory-backed atomic method
        await fs.update_resale_quote_from_inventory_atomic("shop_x", "rq_shared_01", {"price": 219.0})
        assert fake_db.store["shops/shop_x/resale_quotes/rq_shared_01"] == fake_db.store["supplier_quotes/rq_shared_01"]
        assert fake_db.store["supplier_quotes/rq_shared_01"]["price"] == 219.0

        # Fulfill 4 packets via order transaction -> quote qty 10 -> 6, inventory 40 -> 36
        u_quote, u_sku = await fs.fulfill_resale_quote_order_atomic("shop_x", "rq_shared_01", "atta_5kg", 4.0)
        assert u_quote.qty == 6.0
        assert u_sku.current_qty == 36.0
        assert fake_db.store["shops/shop_x/inventory/atta_5kg"]["current_qty"] == 36.0
        assert fake_db.store["supplier_quotes/rq_shared_01"]["qty"] == 6.0

        # Delete removes both
        assert await fs.delete_resale_quote_atomic("shop_x", "rq_shared_01") is True
        assert "shops/shop_x/resale_quotes/rq_shared_01" not in fake_db.store
        assert "supplier_quotes/rq_shared_01" not in fake_db.store

        purchase = ConfirmedOrder.model_validate({
            "order_id": "ord_new_sku",
            "draft_id": "draft_new_sku",
            "supplier_id": "shop_x",
            "supplier_name": "Seller Shop",
            "items": [{
                "sku_id": "atta_5kg",
                "sku_name": "Atta 5kg",
                "qty": 4,
                "unit": "packet",
                "unit_price_inr": 219,
                "last_price_inr": 225,
                "last_supplier_name": "",
                "line_total_inr": 876,
                "line_savings_inr": 24,
            }],
            "total_inr": 876,
            "savings_inr": 24,
            "dispatch_channel": "whatsapp",
            "dispatch_status": "MOCK_DISPATCHED",
            "external_ref": "mock_new_sku",
        })
        await fs.save_confirmed_order("shop_buyer", purchase)
        received, already_received, updated = await fs.mark_confirmed_order_received_atomic(
            "shop_buyer", purchase.order_id
        )
        assert received.received is True
        assert already_received is False
        assert len(updated) == 1
        created = await fs.get_sku("shop_buyer", "atta_5kg")
        assert created is not None
        assert created.current_qty == 4
        assert created.last_cost_price == 219
        assert created.last_supplier_name == "Seller Shop"
        _, already_received, updated = await fs.mark_confirmed_order_received_atomic(
            "shop_buyer", purchase.order_id
        )
        assert already_received is True
        assert updated == []
        assert await fs.get_sku("shop_buyer", "atta_5kg") == created
    finally:
        if orig_decorator is not None:
            gcp_firestore.async_transactional = orig_decorator
