"""Demand forecasting tools combining Firestore inventory with BigQuery burn velocity."""

from __future__ import annotations

import asyncio
from typing import Any

from google.adk.tools import ToolContext

from app.config import get_logger
from app.schemas.domain import Alert, AlertSeverity, BurnRateRow, SKU
from app.telemetry import traced_span
from app.tools import get_services, resolve_shop_id

logger = get_logger(__name__)

_SEVERITY_PRIORITY: dict[AlertSeverity, int] = {
    "critical": 0,
    "warning": 1,
    "ok": 2,
}
_ACCELERATION_UPLIFT_THRESHOLD = 1.15


def _determine_severity(
    *,
    current_qty: float,
    days_left: float,
    fill_ratio: float,
    horizon_days: int,
) -> AlertSeverity:
    """Classify SKU stockout severity from days left, fill ratio, and current quantity."""
    if days_left <= 3.0 or fill_ratio <= 0.5 or current_qty <= 0:
        return "critical"
    if days_left <= horizon_days or fill_ratio <= 1.0:
        return "warning"
    return "ok"


def _build_sku_alert(
    sku: SKU,
    burn_row: BurnRateRow | None,
    horizon_days: int,
) -> Alert:
    """Compute burn-rate adjusted stockout alert metrics for a single SKU."""
    effective_burn = (
        burn_row.avg_7d_burn
        if burn_row is not None and burn_row.avg_7d_burn > 0
        else sku.avg_daily_burn
    )
    days_left = (
        round(sku.current_qty / effective_burn, 2)
        if effective_burn > 0
        else sku.days_left
    )
    fill_ratio = (
        round(sku.current_qty / sku.reorder_threshold, 2)
        if sku.reorder_threshold > 0
        else 1.0
    )
    acceleration_ratio = burn_row.acceleration_ratio if burn_row is not None else 1.0
    uplift_note = (
        f"7-day demand accelerating ({acceleration_ratio:.1f}x vs 30d avg)"
        if acceleration_ratio >= _ACCELERATION_UPLIFT_THRESHOLD
        else None
    )
    severity = _determine_severity(
        current_qty=sku.current_qty,
        days_left=days_left,
        fill_ratio=fill_ratio,
        horizon_days=horizon_days,
    )
    return Alert(
        sku_id=sku.sku_id,
        name=sku.name,
        current_qty=sku.current_qty,
        unit=sku.unit,
        reorder_threshold=sku.reorder_threshold,
        avg_daily_burn=round(effective_burn, 3),
        days_left=max(0.0, days_left),
        fill_ratio=max(0.0, fill_ratio),
        severity=severity,
        uplift_note=uplift_note,
    )


def _alert_sort_key(alert: dict[str, Any]) -> tuple[int, float, str]:
    """Sort alerts by severity priority, then days_left ascending, then sku_id."""
    return (
        _SEVERITY_PRIORITY.get(alert["severity"], 2),
        float(alert["days_left"]),
        str(alert["sku_id"]),
    )


async def get_stockout_risks(
    shop_id: str,
    horizon_days: int = 5,
    tool_context: ToolContext | None = None,
) -> dict:
    """Analyze inventory against BigQuery 7d/30d burn rates to flag stockout risks."""
    shop_id = resolve_shop_id(shop_id, tool_context)
    services = get_services()
    with traced_span(
        "tool.get_stockout_risks",
        attributes={"shop_id": shop_id, "horizon_days": horizon_days},
    ) as span:
        skus, burn_rows = await asyncio.gather(
            services.firestore.list_inventory(shop_id),
            services.bigquery.get_sku_burn_rates(shop_id),
        )

        burn_by_sku = {row.sku_id: row for row in burn_rows}

        all_alerts: list[dict[str, Any]] = []
        at_risk: list[dict[str, Any]] = []

        for sku in skus:
            alert = _build_sku_alert(sku, burn_by_sku.get(sku.sku_id), horizon_days)
            alert_dict = alert.model_dump(mode="json")
            all_alerts.append(alert_dict)
            if alert.days_left <= horizon_days or alert.severity in ("critical", "warning"):
                at_risk.append(alert_dict)

        all_alerts.sort(key=_alert_sort_key)
        at_risk.sort(key=_alert_sort_key)

        span.set_attribute("total_skus", len(all_alerts))
        span.set_attribute("at_risk_count", len(at_risk))
        logger.info(
            "Computed stockout risks",
            extra={
                "shop_id": shop_id,
                "horizon_days": horizon_days,
                "total_skus": len(all_alerts),
                "at_risk_count": len(at_risk),
            },
        )

        return {
            "shop_id": shop_id,
            "horizon_days": horizon_days,
            "at_risk_count": len(at_risk),
            "at_risk_skus": at_risk,
            "all_alerts": all_alerts,
        }
