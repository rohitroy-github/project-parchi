"""Tests for khata user_id migration, shopkeeper/independent vendors, and synced supplier_quotes."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.pubsub_routes import set_sheets_client
from app.config import Settings
from app.main import create_app
from app.schemas.domain import KhataUser, SupplierQuote
from app.services.bigquery_client import BigQueryClient
from app.services.firestore_client import FirestoreClient, gcp_firestore
from app.services.geo import (
    encode_geohash,
    geohash_neighbors,
    geohash_query_prefixes,
    haversine_km,
    normalize_city,
)
from app.services.pubsub_client import PubSubClient
from app.services.sheets_client import SheetsClient
from app.services.storage_client import StorageClient
from app.services.comms_adapter import CommsAdapter
from app.services.gmail_client import GmailClient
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


def test_khata_user_id_entries_for_shopkeepers_and_independent_vendors(
    api_env: tuple[TestClient, ToolServices],
    demo_shop_id: str,
) -> None:
    """Verify shops/{shop_id}/khata/{user_id}/entries stores shopkeepers, vendors, and customers."""
    client, services = api_env
    fs = services.firestore
    assert fs._memory is not None

    # Legacy customer_id/customer_name coercion still resolves into user_id/user_name
    legacy = KhataUser.model_validate(
        {"customer_id": "legacy_01", "customer_name": "Legacy Buyer", "balance_due_inr": 100.0}
    )
    assert legacy.user_id == "legacy_01"
    assert legacy.user_name == "Legacy Buyer"

    # Sign up another shopkeeper (user = shopkeeper = vendor)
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

    # Register an independent vendor (no shop opened)
    ind_vendor = client.post(
        "/api/v1/auth/signup-vendor",
        json={
            "vendor_name": "Bengal Agro Wholesale",
            "owner_name": "Suman Das",
            "phone": "9832223344",
            "email": "suman.vendor@example.com",
            "password": "password123",
            "city": "Kolkata",
            "latitude": 22.5650,
            "longitude": 88.3580,
        },
    )
    assert ind_vendor.status_code == 201
    ind_uid = ind_vendor.json()["user"]["uid"]

    # Create khata accounts under shop_demo_01 keyed by user_id
    for payload in (
        {
            "user_id": other_uid,
            "user_name": "Bikram Sen (Sen Enterprise)",
            "party_type": "shopkeeper",
            "shop_id": other_shop_id,
            "vendor_id": other_uid,
            "balance_due_inr": 500.0,
        },
        {
            "user_id": ind_uid,
            "user_name": "Bengal Agro Wholesale",
            "party_type": "vendor",
            "vendor_id": ind_uid,
            "balance_due_inr": 0.0,
        },
    ):
        resp = client.post(f"/api/v1/shops/{demo_shop_id}/khata", json=payload)
        assert resp.status_code == 201

    # Record credit + payment entries under shops/{shop_id}/khata/{user_id}/entries
    credit_resp = client.post(
        f"/api/v1/shops/{demo_shop_id}/khata/{other_uid}/entries",
        json={"amount_inr": 250.0, "entry_type": "credit", "note": "Inter-shop sugar credit"},
    )
    assert credit_resp.status_code == 201
    assert credit_resp.json()["user"]["user_id"] == other_uid
    assert credit_resp.json()["user"]["balance_due_inr"] == 750.0
    assert credit_resp.json()["entry"]["user_id"] == other_uid

    pay_resp = client.post(
        f"/api/v1/shops/{demo_shop_id}/khata/{ind_uid}/entries",
        json={"amount_inr": 1000.0, "entry_type": "credit", "note": "Wholesale credit"},
    )
    assert pay_resp.status_code == 201
    assert pay_resp.json()["user"]["balance_due_inr"] == 1000.0

    # Verify entries are stored under khata/{user_id}/entries
    entries_resp = client.get(f"/api/v1/shops/{demo_shop_id}/khata/{other_uid}/entries")
    assert entries_resp.status_code == 200
    assert entries_resp.json()["user_id"] == other_uid
    assert entries_resp.json()["total_count"] == 1
    assert len(fs._memory.entries_collection(demo_shop_id, other_uid)) == 1

    # Verify Pub/Sub event emitted user_id
    khata_events = [e for e in services.pubsub.published_events if e.event_type == "khata.updated"]
    assert len(khata_events) == 2
    assert khata_events[0].payload["user_id"] == other_uid
    assert khata_events[0].payload["party_type"] == "shopkeeper"


def test_shopkeeper_is_vendor_and_independent_vendor_without_shop(
    api_env: tuple[TestClient, ToolServices],
) -> None:
    """Verify shopkeepers become vendors automatically and independent vendors exist without shops."""
    client, services = api_env

    # 1. Shopkeeper signup creates user + shop + vendor
    sk_resp = client.post(
        "/api/v1/auth/signup",
        json={
            "shopkeeper_name": "Ananya Roy",
            "shop_name": "Roy Provision Store",
            "phone": "9830099887",
            "email": "ananya@example.com",
            "password": "password123",
            "city": "Howrah",
            "latitude": 22.5958,
            "longitude": 88.2636,
            "seed_starter_inventory": False,
        },
    )
    assert sk_resp.status_code == 201
    sk_body = sk_resp.json()
    sk_uid = sk_body["user"]["uid"]
    assert sk_body["role"] == "shopkeeper"
    assert sk_body["vendor_id"] == sk_uid
    assert sk_body["profile"]["is_vendor"] is True
    assert sk_body["profile"]["has_shop"] is True
    assert sk_body["profile"]["normalized_city"] == "howrah"
    assert sk_body["profile"]["geohash"]

    sk_vendor = client.get(f"/api/v1/vendors/{sk_uid}")
    assert sk_vendor.status_code == 200
    assert sk_vendor.json()["vendor"]["vendor_type"] == "shopkeeper"
    assert sk_vendor.json()["vendor"]["shop_id"] == sk_body["shop_id"]

    # 2. Independent vendor signup creates user + vendor with NO shop
    iv_resp = client.post(
        "/api/v1/auth/signup-vendor",
        json={
            "vendor_name": "Eastern Spice Mills",
            "owner_name": "Pradip Ghosh",
            "phone": "9830011999",
            "email": "pradip@example.com",
            "password": "password123",
            "city": "Howrah",
            "latitude": 22.5900,
            "longitude": 88.2700,
        },
    )
    assert iv_resp.status_code == 201
    iv_body = iv_resp.json()
    iv_uid = iv_body["user"]["uid"]
    assert iv_body["role"] == "vendor"
    assert iv_body["shop_id"] is None
    assert iv_body["vendor_id"] == iv_uid
    assert iv_body["profile"]["has_shop"] is False
    assert iv_body["profile"]["is_vendor"] is True
    assert iv_body["profile"]["shop_id"] is None

    # Login and /auth/me work for independent vendor
    login_resp = client.post(
        "/api/v1/auth/login",
        json={"email": "pradip@example.com", "password": "password123"},
    )
    assert login_resp.status_code == 200
    assert login_resp.json()["shop_id"] is None
    assert login_resp.json()["vendor_id"] == iv_uid
    assert login_resp.json()["role"] == "vendor"

    me_resp = client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {login_resp.json()['access_token']}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["shop_id"] is None
    assert me_resp.json()["vendor_id"] == iv_uid

    # Independent vendor can also be created directly via /api/v1/vendors without auth
    standalone_resp = client.post(
        "/api/v1/vendors",
        json={
            "vendor_id": "standalone_mandi_01",
            "vendor_name": "Howrah Mandi Direct",
            "owner_name": "Kalyan Saha",
            "phone": "9830055443",
            "city": "Howrah",
            "latitude": 22.5850,
            "longitude": 88.2750,
        },
    )
    assert standalone_resp.status_code == 201
    assert standalone_resp.json()["vendor"]["shop_id"] is None
    assert standalone_resp.json()["vendor"]["vendor_type"] == "independent"

    # Filter vendors by city and vendor_type
    howrah_ind = client.get("/api/v1/vendors?city=howrah&vendor_type=independent")
    assert howrah_ind.status_code == 200
    ids = {v["vendor_id"] for v in howrah_ind.json()["vendors"]}
    assert {iv_uid, "standalone_mandi_01"}.issubset(ids)
    assert sk_uid not in ids


def test_identical_shared_quote_id_sync_create_update_delete(
    api_env: tuple[TestClient, ToolServices],
) -> None:
    """Creating, updating, and deleting a shop resale quote keeps resale_quotes and supplier_quotes identical."""
    client, services = api_env
    fs = services.firestore
    assert fs._memory is not None

    # Create two shops in Kolkata
    shop_a_signup = client.post(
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
        },
    )
    assert shop_a_signup.status_code == 201
    shop_a = shop_a_signup.json()["shop_id"]
    owner_a = shop_a_signup.json()["user"]["uid"]

    # Create quote from inventory article atta_5kg
    create_resp = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={
            "article_id": "atta_5kg",
            "qty": 20,
            "unit": "packet",
            "price": 218.0,
            "note": "Surplus festive stock",
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    quote_id = created["quote_id"]
    assert created["id"] == quote_id
    assert created["shop_id"] == shop_a
    assert created["owner_id"] == owner_a
    assert created["article_id"] == "atta_5kg"
    assert created["sku_id"] == "atta_5kg"
    assert created["price"] == 218.0
    assert created["unit_price_inr"] == 218.0
    assert created["supplier_price"] == 235.0
    assert created["normalized_city"] == "kolkata"
    assert created["geopoint"] == {"latitude": 22.5726, "longitude": 88.3639}
    assert created["geohash"] == encode_geohash(22.5726, 88.3639, precision=9)

    # Assert exact identical document exists in BOTH collections
    resale_raw = fs._memory.collection(shop_a, "resale_quotes").get(quote_id)
    supplier_raw = fs._memory.supplier_quotes.get(quote_id)
    assert resale_raw is not None
    assert supplier_raw is not None
    assert resale_raw == supplier_raw

    # Update via shop resale endpoint -> identical update in both
    update_resp = client.put(
        f"/api/v1/shops/{shop_a}/resale-quotes/{quote_id}",
        json={"price": 212.0, "qty": 15, "status": "sold"},
    )
    assert update_resp.status_code == 200
    assert update_resp.json()["price"] == 212.0
    assert update_resp.json()["unit_price_inr"] == 212.0
    assert update_resp.json()["status"] == "sold"

    resale_after_upd = fs._memory.collection(shop_a, "resale_quotes").get(quote_id)
    supplier_after_upd = fs._memory.supplier_quotes.get(quote_id)
    assert resale_after_upd == supplier_after_upd
    assert supplier_after_upd is not None
    assert supplier_after_upd["price"] == 212.0
    assert supplier_after_upd["status"] == "sold"

    # Update via top-level /api/v1/supplier-quotes/{quote_id} -> syncs back to resale_quotes
    top_upd = client.put(
        f"/api/v1/supplier-quotes/{quote_id}",
        json={"status": "active", "price": 215.0},
    )
    assert top_upd.status_code == 200
    assert fs._memory.collection(shop_a, "resale_quotes")[quote_id] == fs._memory.supplier_quotes[quote_id]
    assert fs._memory.collection(shop_a, "resale_quotes")[quote_id]["price"] == 215.0

    # Delete via shop resale endpoint -> deleted in both
    del_resp = client.delete(f"/api/v1/shops/{shop_a}/resale-quotes/{quote_id}")
    assert del_resp.status_code == 204
    assert quote_id not in fs._memory.collection(shop_a, "resale_quotes")
    assert quote_id not in fs._memory.supplier_quotes

    # Second delete returns 404
    del_again = client.delete(f"/api/v1/shops/{shop_a}/resale-quotes/{quote_id}")
    assert del_again.status_code == 404


def test_cross_shop_city_and_nearest_supplier_queries_and_procurement(
    api_env: tuple[TestClient, ToolServices],
) -> None:
    """Query unified supplier_quotes by normalized city, radius/geohash, and procurement."""
    client, services = api_env

    # Shop A in Kolkata (near Park Street: 22.5530, 88.3520)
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
        },
    ).json()["shop_id"]

    # Shop B in Kolkata (near Esplanade: 22.5675, 88.3500 — ~1.6 km from Shop A)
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

    # Shop C in distant Kolkata suburbs / Siliguri (~450 km away) and Patna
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

    # Shop A posts a very cheap active resale quote for mustard_oil_1l (135 INR vs Sharma Wholesale 141 INR)
    q_a = client.post(
        f"/api/v1/shops/{shop_a}/resale-quotes",
        json={"article_id": "mustard_oil_1l", "qty": 20, "unit": "L", "price": 135.0},
    )
    assert q_a.status_code == 201

    # Independent vendor without shop_id/owner_id posts an even closer quote in Kolkata (138 INR, ~0.5 km from Esplanade)
    q_ind = client.post(
        "/api/v1/supplier-quotes",
        json={
            "vendor_id": "esplanade_oil_depot",
            "supplier_name": "Esplanade Oil Depot",
            "article_id": "mustard_oil_1l",
            "item": "Fortune Mustard Oil 1L",
            "qty": 100,
            "unit": "L",
            "price": 138.0,
            "city": "  KOLKATA ",
            "latitude": 22.5690,
            "longitude": 88.3530,
            "contact_target": "9830999888",
        },
    )
    assert q_ind.status_code == 201
    assert q_ind.json()["shop_id"] is None
    assert q_ind.json()["owner_id"] is None
    assert q_ind.json()["normalized_city"] == "kolkata"

    # Patna shop posts a cheaper quote that MUST NOT show up in Kolkata city or 10 km Kolkata radius queries
    q_patna = client.post(
        f"/api/v1/shops/{shop_patna}/resale-quotes",
        json={"article_id": "mustard_oil_1l", "qty": 30, "unit": "L", "price": 120.0},
    )
    assert q_patna.status_code == 201

    # 1. Cross-shop city query without shop_id or owner_id
    city_resp = client.get(
        "/api/v1/supplier-quotes",
        params={"city": "  kolkata ", "article_id": "mustard_oil_1l", "status": "active"},
    )
    assert city_resp.status_code == 200
    city_quotes = city_resp.json()["quotes"]
    prices = [q["price"] for q in city_quotes]
    assert prices == sorted(prices)
    assert prices[0] == 135.0  # Shop A's resale quote
    assert 138.0 in prices     # Independent vendor quote
    assert 120.0 not in prices # Patna quote excluded

    # 2. Nearest-supplier query around Esplanade (radius 5 km)
    nearest_resp = client.get(
        "/api/v1/supplier-quotes/nearest",
        params={
            "lat": 22.5675,
            "lng": 88.3500,
            "radius_km": 5.0,
            "article_id": "mustard_oil_1l",
        },
    )
    assert nearest_resp.status_code == 200
    nearest_quotes = nearest_resp.json()["quotes"]
    assert len(nearest_quotes) >= 3
    distances = [q["distance_km"] for q in nearest_quotes]
    assert distances == sorted(distances)
    assert nearest_quotes[0]["supplier_name"] == "Esplanade Oil Depot"
    assert all(q["normalized_city"] == "kolkata" for q in nearest_quotes)

    # 3. Shop B's /resale-quotes/nearby excludes Shop B and sees Shop A + independent vendors
    nearby_b = client.get(f"/api/v1/shops/{shop_b}/resale-quotes/nearby")
    assert nearby_b.status_code == 200
    assert any(q["quote_id"] == q_a.json()["quote_id"] for q in nearby_b.json()["quotes"])
    assert any(q["quote_id"] == q_ind.json()["quote_id"] for q in nearby_b.json()["quotes"])

    # 4. Procurement for Shop B picks Shop A's cheapest active resale quote (135 INR)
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

    # 5. Procurement for Shop A excludes Shop A's own resale quote and picks Esplanade Oil Depot (138 INR)
    staged_a = portal.call(
        stage_best_price_order,
        shop_a,
        "sess_shop_a",
        [{"item_query": "sarson tel", "qty": 10}],
    )
    assert staged_a["orders"][0]["supplier_name"] == "Esplanade Oil Depot"
    assert staged_a["orders"][0]["items"][0]["unit_price_inr"] == 138.0


@pytest.mark.asyncio
async def test_live_firestore_sdk_transactions_and_queries(test_settings: Settings) -> None:
    """Verify non-memory Firestore code paths write identical GeoPoint payloads and khata/{user_id}/entries."""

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

    # Monkeypatch async_transactional decorator behavior for fake transaction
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

        # 2. Resale quote atomic create/update/delete syncs identical docs with GeoPoint
        quote = SupplierQuote(
            quote_id="rq_shared_01",
            shop_id="shop_x",
            owner_id="usr_owner",
            source_type="shop_resale",
            article_id="atta_5kg",
            item="Aashirvaad Atta 5 kg",
            qty=10.0,
            unit="packet",
            price=225.0,
            city="Kolkata",
            latitude=22.5726,
            longitude=88.3639,
        )
        await fs.create_resale_quote_atomic("shop_x", quote)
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

        # Update syncs both
        await fs.update_resale_quote_atomic("shop_x", "rq_shared_01", {"price": 219.0})
        assert fake_db.store["shops/shop_x/resale_quotes/rq_shared_01"] == fake_db.store["supplier_quotes/rq_shared_01"]
        assert fake_db.store["supplier_quotes/rq_shared_01"]["price"] == 219.0

        # Delete removes both
        assert await fs.delete_resale_quote_atomic("shop_x", "rq_shared_01") is True
        assert "shops/shop_x/resale_quotes/rq_shared_01" not in fake_db.store
        assert "supplier_quotes/rq_shared_01" not in fake_db.store
    finally:
        if orig_decorator is not None:
            gcp_firestore.async_transactional = orig_decorator
