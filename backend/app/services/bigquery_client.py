"""BigQuery client for burn-rate velocity view queries and sales row streaming."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from datetime import date, timedelta
from typing import Any

from app.config import Settings, get_logger, get_settings
from app.schemas.domain import BurnRateRow, SalesDailyRow

logger = get_logger(__name__)

try:
    from google.cloud import bigquery

    _HAS_BIGQUERY = True
except ImportError:  # pragma: no cover
    bigquery = None  # type: ignore[assignment]
    _HAS_BIGQUERY = False


class BigQueryClient:
    """Async wrapper around BigQuery for velocity analytics and sales ingestion."""

    def __init__(
        self,
        settings: Settings | None = None,
        use_in_memory: bool | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        if use_in_memory is None:
            self.use_in_memory = self.settings.LOCAL_DEV or not _HAS_BIGQUERY
        else:
            self.use_in_memory = use_in_memory

        self._client: Any | None = None
        self._memory_rows: list[SalesDailyRow] = []

    def _get_client(self) -> Any:
        if self._client is None:
            if not _HAS_BIGQUERY or bigquery is None:
                raise RuntimeError("google-cloud-bigquery is not installed")
            self._client = bigquery.Client(project=self.settings.GCP_PROJECT_ID)
        return self._client

    @property
    def sales_table_id(self) -> str:
        return f"{self.settings.GCP_PROJECT_ID}.{self.settings.BIGQUERY_DATASET}.sales_daily"

    @property
    def burn_rate_view_id(self) -> str:
        return f"{self.settings.GCP_PROJECT_ID}.{self.settings.BIGQUERY_DATASET}.v_sku_burn_rate"

    async def insert_sales_rows(self, rows: list[SalesDailyRow]) -> int:
        """Stream sales rows into parchi_analytics.sales_daily."""
        if not rows:
            return 0

        if self.use_in_memory:
            self._memory_rows.extend(rows)
            logger.info(
                "Inserted sales rows (in-memory)",
                extra={"count": len(rows), "table": self.sales_table_id},
            )
            return len(rows)

        payload = [r.model_dump(mode="json") for r in rows]

        def _insert() -> int:
            client = self._get_client()
            errors = client.insert_rows_json(self.sales_table_id, payload)
            if errors:
                raise RuntimeError(f"BigQuery streaming insert errors: {errors}")
            return len(payload)

        return await asyncio.to_thread(_insert)

    async def load_sales_rows_batch(self, rows: list[SalesDailyRow]) -> int:
        """Batch-load sales rows cleanly (preferred for idempotent seeding)."""
        if not rows:
            return 0

        if self.use_in_memory:
            self._memory_rows.extend(rows)
            return len(rows)

        payload = [r.model_dump(mode="json") for r in rows]

        def _load() -> int:
            client = self._get_client()
            job_config = bigquery.LoadJobConfig(
                source_format=bigquery.SourceFormat.NEWLINE_DELIMITED_JSON,
                write_disposition=bigquery.WriteDisposition.WRITE_APPEND,
            )
            job = client.load_table_from_json(payload, self.sales_table_id, job_config=job_config)
            job.result()
            return len(payload)

        return await asyncio.to_thread(_load)

    async def get_sku_burn_rates(self, shop_id: str) -> list[BurnRateRow]:
        """Query v_sku_burn_rate for 7d/30d burn velocity and acceleration ratio."""
        if self.use_in_memory:
            return self._compute_in_memory_burn_rates(shop_id)

        sql = f"""
            SELECT
                shop_id,
                sku_id,
                sku_name,
                COALESCE(avg_7d_burn, 0.0) AS avg_7d_burn,
                COALESCE(avg_30d_burn, 0.0) AS avg_30d_burn,
                COALESCE(acceleration_ratio, 1.0) AS acceleration_ratio
            FROM `{self.burn_rate_view_id}`
            WHERE shop_id = @shop_id
        """

        def _query() -> list[BurnRateRow]:
            client = self._get_client()
            job_config = bigquery.QueryJobConfig(
                query_parameters=[
                    bigquery.ScalarQueryParameter("shop_id", "STRING", shop_id)
                ]
            )
            results = client.query(sql, job_config=job_config).result()
            return [
                BurnRateRow(
                    shop_id=row["shop_id"],
                    sku_id=row["sku_id"],
                    sku_name=row["sku_name"],
                    avg_7d_burn=float(row["avg_7d_burn"]),
                    avg_30d_burn=float(row["avg_30d_burn"]),
                    acceleration_ratio=float(row["acceleration_ratio"]),
                )
                for row in results
            ]

        return await asyncio.to_thread(_query)

    def _compute_in_memory_burn_rates(self, shop_id: str) -> list[BurnRateRow]:
        """Replicate v_sku_burn_rate SQL logic over in-memory sales rows."""
        today = date.today()
        cutoff_7d = today - timedelta(days=7)
        cutoff_30d = today - timedelta(days=30)

        grouped: dict[tuple[str, str], dict[str, float]] = defaultdict(
            lambda: {"sum_7d": 0.0, "sum_30d": 0.0}
        )
        for row in self._memory_rows:
            if row.shop_id != shop_id:
                continue
            sale_dt = date.fromisoformat(row.sale_date)
            key = (row.sku_id, row.sku_name)
            if sale_dt >= cutoff_30d:
                grouped[key]["sum_30d"] += row.qty_sold
            if sale_dt >= cutoff_7d:
                grouped[key]["sum_7d"] += row.qty_sold

        output: list[BurnRateRow] = []
        for (sku_id, sku_name), stats in sorted(grouped.items()):
            avg_7d = round(stats["sum_7d"] / 7.0, 3)
            avg_30d = round(stats["sum_30d"] / 30.0, 3)
            accel = round(avg_7d / avg_30d, 3) if avg_30d > 0 else 1.0
            output.append(
                BurnRateRow(
                    shop_id=shop_id,
                    sku_id=sku_id,
                    sku_name=sku_name,
                    avg_7d_burn=avg_7d,
                    avg_30d_burn=avg_30d,
                    acceleration_ratio=accel,
                )
            )
        return output
