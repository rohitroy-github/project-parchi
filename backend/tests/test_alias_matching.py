"""Unit tests for Hinglish SKU & Khata alias resolution and seeded demo data."""

from __future__ import annotations

import pytest

from app.services.bigquery_client import BigQueryClient
from app.services.firestore_client import FirestoreClient
from scripts.seed_demo_data import seed_shop_demo_data


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("query", "expected_sku_id"),
    [
        # Mandatory core demo aliases
        ("tel", "mustard_oil_1l"),
        ("cheeni", "cheeni_1kg"),
        ("atta", "atta_5kg"),
        # Case, whitespace, and punctuation variations
        ("  Tel  ", "mustard_oil_1l"),
        ("CHEENI", "cheeni_1kg"),
        ("Atta!", "atta_5kg"),
        # Hinglish transliterations and multi-word aliases
        ("sarson tel", "mustard_oil_1l"),
        ("sarso tel", "mustard_oil_1l"),
        ("mustard oil", "mustard_oil_1l"),
        ("chini", "cheeni_1kg"),
        ("sugar", "cheeni_1kg"),
        ("shakkar", "cheeni_1kg"),
        ("aata", "atta_5kg"),
        ("5kg atta", "atta_5kg"),
        ("5 kg atta", "atta_5kg"),
        ("aashirvaad atta", "atta_5kg"),
        ("dal", "chana_dal_1kg"),
        ("chana dal", "chana_dal_1kg"),
    ],
)
async def test_hinglish_sku_alias_lookup(
    firestore_client: FirestoreClient,
    demo_shop_id: str,
    query: str,
    expected_sku_id: str,
) -> None:
    """Verify Hinglish, transliterated, and English item queries resolve accurately."""
    sku, score = await firestore_client.resolve_sku(demo_shop_id, query)
    assert sku is not None, f"Expected match for query={query!r}"
    assert sku.sku_id == expected_sku_id
    assert score >= 72.0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("query", "expected_customer_id"),
    [
        ("sharma ji", "sharma_ji"),
        ("Sharma Ji", "sharma_ji"),
        ("sharma", "sharma_ji"),
        ("sharmaji", "sharma_ji"),
    ],
)
async def test_hinglish_khata_customer_lookup(
    firestore_client: FirestoreClient,
    demo_shop_id: str,
    query: str,
    expected_customer_id: str,
) -> None:
    """Verify Hinglish customer alias lookup resolves Sharma ji cleanly."""
    customer, score = await firestore_client.resolve_customer(demo_shop_id, query)
    assert customer is not None, f"Expected match for customer query={query!r}"
    assert customer.customer_id == expected_customer_id
    assert score >= 72.0


@pytest.mark.asyncio
@pytest.mark.parametrize("query", ["", "   ", "iphone 16 pro", "bluetooth speaker"])
async def test_unmatched_query_returns_none(
    firestore_client: FirestoreClient,
    demo_shop_id: str,
    query: str,
) -> None:
    """Verify unrelated or empty queries do not produce false-positive SKU matches."""
    sku, score = await firestore_client.resolve_sku(demo_shop_id, query)
    assert sku is None
    assert score == 0.0


@pytest.mark.asyncio
async def test_demo_seed_spec_contracts_and_idempotency(
    seeded_services: tuple[FirestoreClient, BigQueryClient],
    demo_shop_id: str,
) -> None:
    """Verify seeded SKUs, quotes, khata balance, BQ burn rates, and idempotent re-seed."""
    fs, bq = seeded_services

    inventory = await fs.list_inventory(demo_shop_id)
    assert 25 <= len(inventory) <= 30

    atta = await fs.get_sku(demo_shop_id, "atta_5kg")
    assert atta is not None
    assert atta.current_qty == 6.0
    assert atta.unit == "packet"
    assert atta.avg_daily_burn == 2.0
    assert atta.days_left == 3.0
    assert atta.reorder_threshold == 8.0

    oil = await fs.get_sku(demo_shop_id, "mustard_oil_1l")
    assert oil is not None
    assert oil.current_qty == 7.0
    assert oil.unit == "L"
    assert oil.avg_daily_burn == 2.5
    assert oil.days_left == 2.8
    assert oil.last_cost_price == 148.0
    assert oil.last_supplier_name == "Gupta Traders"

    sharma = await fs.get_khata_user(demo_shop_id, "sharma_ji")
    assert sharma is not None
    assert sharma.user_id == "sharma_ji"
    assert sharma.balance_due_inr == 450.0

    oil_quotes = await fs.list_quotes_for_sku(demo_shop_id, "mustard_oil_1l")
    by_supplier = {q.supplier_name: q for q in oil_quotes}
    assert by_supplier["Sharma Wholesale"].unit_price_inr == 141.0
    assert by_supplier["Sharma Wholesale"].preferred_channel == "whatsapp"
    assert by_supplier["Gupta Traders"].unit_price_inr == 147.0

    # Verify expected 15L savings math from BACKEND_SPEC.md Section 3.3
    savings_15l = (oil.last_cost_price - by_supplier["Sharma Wholesale"].unit_price_inr) * 15
    assert savings_15l == 105.0
    assert by_supplier["Sharma Wholesale"].unit_price_inr * 15 == 2115.0

    burn_rates = await bq.get_sku_burn_rates(demo_shop_id)
    assert len(burn_rates) == len(inventory)

    # Re-seeding must stay idempotent
    await seed_shop_demo_data(fs, bq, shop_id=demo_shop_id, seed_bigquery=False)
    assert len(await fs.list_inventory(demo_shop_id)) == len(inventory)


@pytest.mark.asyncio
async def test_atomic_stock_and_khata_transactions(
    firestore_client: FirestoreClient,
    demo_shop_id: str,
) -> None:
    """Verify atomic stock update recomputes days_left and khata updates balance."""
    updated_sku = await firestore_client.update_stock_atomic(
        demo_shop_id,
        "mustard_oil_1l",
        qty_delta=-2.0,
        reason="sale",
    )
    assert updated_sku.current_qty == 5.0
    assert updated_sku.days_left == 2.0

    updated_user, entry = await firestore_client.record_khata_entry_atomic(
        demo_shop_id,
        "sharma_ji",
        amount_inr=150.0,
        entry_type="credit",
        note="2kg atta credit",
    )
    assert updated_user.user_id == "sharma_ji"
    assert updated_user.balance_due_inr == 600.0
    assert entry.user_id == "sharma_ji"
    assert entry.amount_inr == 150.0
    assert entry.entry_type == "credit"
    entries = await firestore_client.list_khata_entries(demo_shop_id, "sharma_ji")
    assert len(entries) == 1
    assert entries[0].entry_id == entry.entry_id
