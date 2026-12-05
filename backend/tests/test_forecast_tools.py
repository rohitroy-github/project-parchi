"""Unit tests for demand forecasting and stockout risk tools."""

from __future__ import annotations

import pytest

from app.config import Settings
from app.schemas.domain import BurnRateRow, SKU
from app.services.bigquery_client import BigQueryClient
from app.services.firestore_client import FirestoreClient
from app.tools import configure_services, reset_services
from app.tools.forecast_tools import get_stockout_risks


@pytest.fixture(autouse=True)
def _reset_tool_services() -> None:
    yield
    reset_services()


@pytest.mark.asyncio
async def test_get_stockout_risks_with_seeded_demo_data(
    test_settings: Settings,
    seeded_services: tuple[FirestoreClient, BigQueryClient],
    demo_shop_id: str,
) -> None:
    """Verify stockout risk ranking, burn-rate lookup, and acceleration uplift on demo shop."""
    fs, bq = seeded_services
    configure_services(settings=test_settings, firestore=fs, bigquery=bq)

    result = await get_stockout_risks(demo_shop_id, horizon_days=5)

    assert result["shop_id"] == demo_shop_id
    assert result["horizon_days"] == 5
    assert result["at_risk_count"] == len(result["at_risk_skus"])
    assert len(result["all_alerts"]) >= 25
    assert result["at_risk_count"] > 0

    by_sku = {item["sku_id"]: item for item in result["all_alerts"]}

    assert by_sku["mustard_oil_1l"]["severity"] == "critical"
    assert by_sku["mustard_oil_1l"]["days_left"] <= 3.0
    assert by_sku["mustard_oil_1l"]["uplift_note"] is not None
    assert "7-day demand accelerating" in by_sku["mustard_oil_1l"]["uplift_note"]

    assert by_sku["atta_5kg"]["severity"] == "critical"
    assert by_sku["atta_5kg"]["uplift_note"] is not None

    assert by_sku["cheeni_1kg"]["severity"] == "warning"
    assert by_sku["cheeni_1kg"]["uplift_note"] is not None

    assert by_sku["chana_dal_1kg"]["severity"] == "ok"
    assert by_sku["chana_dal_1kg"]["uplift_note"] is None

    # Verify ordering: critical (0) -> warning (1) -> ok (2), then days_left ascending
    severity_rank = {"critical": 0, "warning": 1, "ok": 2}
    sort_keys = [
        (severity_rank[item["severity"]], item["days_left"])
        for item in result["all_alerts"]
    ]
    assert sort_keys == sorted(sort_keys)

    at_risk_keys = [
        (severity_rank[item["severity"]], item["days_left"])
        for item in result["at_risk_skus"]
    ]
    assert at_risk_keys == sorted(at_risk_keys)
    assert all(
        item["days_left"] <= 5 or item["severity"] in ("critical", "warning")
        for item in result["at_risk_skus"]
    )


@pytest.mark.asyncio
async def test_get_stockout_risks_fallbacks_and_edge_cases(
    test_settings: Settings,
) -> None:
    """Verify fallback to sku.avg_daily_burn, zero threshold, zero burn, and zero qty."""
    fs = FirestoreClient(settings=test_settings, use_in_memory=True)
    bq = BigQueryClient(settings=test_settings, use_in_memory=True)
    shop_id = "shop_edge_test"

    await fs.upsert_sku(
        shop_id,
        SKU(
            sku_id="zero_qty_sku",
            name="Empty Item",
            unit="packet",
            current_qty=0.0,
            reorder_threshold=0.0,
            avg_daily_burn=0.0,
            days_left=4.0,
        ),
    )
    await fs.upsert_sku(
        shop_id,
        SKU(
            sku_id="fallback_burn_sku",
            name="Fallback Burn Item",
            unit="kg",
            current_qty=8.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.0,
            days_left=4.0,
        ),
    )
    await fs.upsert_sku(
        shop_id,
        SKU(
            sku_id="healthy_sku",
            name="Healthy Item",
            unit="piece",
            current_qty=50.0,
            reorder_threshold=10.0,
            avg_daily_burn=2.0,
            days_left=25.0,
        ),
    )
    await fs.upsert_sku(
        shop_id,
        SKU(
            sku_id="zero_burn_nonzero_qty",
            name="Slow Mover",
            unit="piece",
            current_qty=10.0,
            reorder_threshold=0.0,
            avg_daily_burn=0.0,
            days_left=12.0,
        ),
    )

    configure_services(settings=test_settings, firestore=fs, bigquery=bq)

    result = await get_stockout_risks(shop_id, horizon_days=5)
    by_sku = {item["sku_id"]: item for item in result["all_alerts"]}

    assert by_sku["zero_qty_sku"]["severity"] == "critical"
    assert by_sku["zero_qty_sku"]["fill_ratio"] == 1.0
    assert by_sku["zero_qty_sku"]["days_left"] == 4.0

    assert by_sku["fallback_burn_sku"]["avg_daily_burn"] == 2.0
    assert by_sku["fallback_burn_sku"]["days_left"] == 4.0
    assert by_sku["fallback_burn_sku"]["fill_ratio"] == 0.8
    assert by_sku["fallback_burn_sku"]["severity"] == "warning"

    assert by_sku["healthy_sku"]["severity"] == "ok"
    assert by_sku["healthy_sku"]["fill_ratio"] == 5.0
    assert by_sku["healthy_sku"]["days_left"] == 25.0

    assert by_sku["zero_burn_nonzero_qty"]["fill_ratio"] == 1.0
    assert by_sku["zero_burn_nonzero_qty"]["severity"] == "warning"
    assert result["at_risk_count"] == 3


@pytest.mark.asyncio
async def test_get_stockout_risks_acceleration_threshold(
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify uplift_note triggers only when acceleration_ratio >= 1.15."""
    fs = FirestoreClient(settings=test_settings, use_in_memory=True)
    bq = BigQueryClient(settings=test_settings, use_in_memory=True)
    shop_id = "shop_accel_test"

    await fs.upsert_sku(
        shop_id,
        SKU(
            sku_id="sku_high_accel",
            name="Fast Mover",
            unit="kg",
            current_qty=10.0,
            reorder_threshold=5.0,
            avg_daily_burn=2.0,
            days_left=5.0,
        ),
    )
    await fs.upsert_sku(
        shop_id,
        SKU(
            sku_id="sku_low_accel",
            name="Steady Mover",
            unit="kg",
            current_qty=10.0,
            reorder_threshold=5.0,
            avg_daily_burn=2.0,
            days_left=5.0,
        ),
    )

    async def _fake_burn_rates(_shop_id: str) -> list[BurnRateRow]:
        return [
            BurnRateRow(
                shop_id=_shop_id,
                sku_id="sku_high_accel",
                sku_name="Fast Mover",
                avg_7d_burn=2.5,
                avg_30d_burn=2.0,
                acceleration_ratio=1.24,
            ),
            BurnRateRow(
                shop_id=_shop_id,
                sku_id="sku_low_accel",
                sku_name="Steady Mover",
                avg_7d_burn=2.2,
                avg_30d_burn=2.0,
                acceleration_ratio=1.10,
            ),
        ]

    monkeypatch.setattr(bq, "get_sku_burn_rates", _fake_burn_rates)
    configure_services(settings=test_settings, firestore=fs, bigquery=bq)

    result = await get_stockout_risks(shop_id, horizon_days=5)
    by_sku = {item["sku_id"]: item for item in result["all_alerts"]}

    assert by_sku["sku_high_accel"]["uplift_note"] == "7-day demand accelerating (1.2x vs 30d avg)"
    assert by_sku["sku_high_accel"]["days_left"] == 4.0
    assert by_sku["sku_low_accel"]["uplift_note"] is None


@pytest.mark.asyncio
async def test_get_stockout_risks_empty_inventory(test_settings: Settings) -> None:
    """Verify empty shop inventory returns empty alert lists safely."""
    fs = FirestoreClient(settings=test_settings, use_in_memory=True)
    bq = BigQueryClient(settings=test_settings, use_in_memory=True)
    configure_services(settings=test_settings, firestore=fs, bigquery=bq)

    result = await get_stockout_risks("empty_shop", horizon_days=5)

    assert result == {
        "shop_id": "empty_shop",
        "horizon_days": 5,
        "at_risk_count": 0,
        "at_risk_skus": [],
        "all_alerts": [],
    }
