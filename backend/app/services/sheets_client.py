"""Google Sheets API client for asynchronous ledger and PO synchronization."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any

from app.config import Settings, get_logger, get_settings

logger = get_logger(__name__)

_SHEETS_SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]


class SheetsClient:
    """Appends rows to StockLog, Orders, and Khata tabs in Google Sheets."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._service: Any | None = None
        self.recorded_rows: list[tuple[str, list[Any]]] = []

    def _get_service(self) -> Any | None:
        if self._service is not None:
            return self._service
        if not self.settings.GOOGLE_SHEET_ID:
            return None
        try:
            import google.auth
            from googleapiclient.discovery import build

            creds, _ = google.auth.default(scopes=_SHEETS_SCOPES)
            self._service = build("sheets", "v4", credentials=creds, cache_discovery=False)
            return self._service
        except Exception as exc:  # pragma: no cover - depends on GCP ADC
            logger.warning("Google Sheets service unavailable", extra={"error": str(exc)})
            return None

    async def append_row(self, tab_name: str, row_values: list[Any]) -> dict[str, Any]:
        """Append a single row to the given Google Sheet tab."""
        self.recorded_rows.append((tab_name, row_values))

        if self.settings.LOCAL_DEV or not self.settings.GOOGLE_SHEET_ID:
            logger.info(
                "Recorded Google Sheet row locally",
                extra={"tab": tab_name, "row": row_values},
            )
            return {"status": "LOCAL_RECORDED", "tab": tab_name, "values": row_values}

        service = self._get_service()
        if service is None:
            return {"status": "SKIPPED_NO_CREDENTIALS", "tab": tab_name}

        sheet_id = self.settings.GOOGLE_SHEET_ID

        def _append() -> dict[str, Any]:
            result = (
                service.spreadsheets()
                .values()
                .append(
                    spreadsheetId=sheet_id,
                    range=f"{tab_name}!A1",
                    valueInputOption="USER_ENTERED",
                    insertDataOption="INSERT_ROWS",
                    body={"values": [row_values]},
                )
                .execute()
            )
            return {"status": "APPENDED", "tab": tab_name, "updates": result.get("updates", {})}

        return await asyncio.to_thread(_append)

    async def append_stock_log(
        self,
        shop_id: str,
        sku_id: str,
        sku_name: str,
        qty_delta: float,
        new_qty: float,
        reason: str,
    ) -> dict[str, Any]:
        """Append a stock change row to StockLog."""
        ts = datetime.now(timezone.utc).isoformat()
        return await self.append_row(
            "StockLog",
            [ts, shop_id, sku_id, sku_name, qty_delta, new_qty, reason],
        )

    async def append_order_row(
        self,
        shop_id: str,
        order_id: str,
        draft_id: str,
        supplier_name: str,
        total_inr: float,
        savings_inr: float,
        channel: str,
        dispatch_status: str,
    ) -> dict[str, Any]:
        """Append a confirmed PO row to Orders."""
        ts = datetime.now(timezone.utc).isoformat()
        return await self.append_row(
            "Orders",
            [
                ts,
                shop_id,
                order_id,
                draft_id,
                supplier_name,
                total_inr,
                savings_inr,
                channel,
                dispatch_status,
            ],
        )

    async def append_khata_row(
        self,
        shop_id: str,
        user_id: str = "",
        user_name: str = "",
        entry_type: str = "",
        amount_inr: float = 0.0,
        balance_due_inr: float = 0.0,
        note: str = "",
        *,
        customer_id: str = "",
        customer_name: str = "",
    ) -> dict[str, Any]:
        """Append a khata ledger entry row to Khata."""
        ts = datetime.now(timezone.utc).isoformat()
        resolved_id = user_id or customer_id
        resolved_name = user_name or customer_name
        return await self.append_row(
            "Khata",
            [ts, shop_id, resolved_id, resolved_name, entry_type, amount_inr, balance_due_inr, note],
        )
