"""Gmail API client for sending supplier Purchase Orders."""

from __future__ import annotations

import asyncio
import base64
import json
import uuid
from email.message import EmailMessage
from pathlib import Path
from typing import Any

from app.config import Settings, get_logger, get_settings
from app.schemas.domain import SupplierOrderGroup

logger = get_logger(__name__)

_GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.send"]


class GmailClient:
    """Async Gmail API sender for supplier Purchase Orders and audit copies."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._service: Any | None = None

    def _load_credentials(self) -> Any | None:
        raw = self.settings.GMAIL_CREDENTIALS_JSON
        if not raw or raw.strip() in ("", "{}", "UNSET"):
            return None
        try:
            from google.oauth2.credentials import Credentials as UserCredentials
            from google.oauth2.service_account import Credentials as ServiceCredentials

            if raw.strip().startswith("{"):
                info = json.loads(raw)
            else:
                path = Path(raw)
                if not path.exists():
                    logger.warning("Gmail credentials file not found", extra={"path": raw})
                    return None
                info = json.loads(path.read_text(encoding="utf-8"))

            if info.get("type") == "service_account":
                creds = ServiceCredentials.from_service_account_info(info, scopes=_GMAIL_SCOPES)
                if self.settings.GMAIL_SENDER_EMAIL:
                    creds = creds.with_subject(self.settings.GMAIL_SENDER_EMAIL)
                return creds
            return UserCredentials.from_authorized_user_info(info, scopes=_GMAIL_SCOPES)
        except Exception as exc:
            logger.warning("Failed to load Gmail credentials", extra={"error": str(exc)})
            return None

    def _get_service(self) -> Any | None:
        if self._service is not None:
            return self._service
        creds = self._load_credentials()
        if creds is None:
            return None
        try:
            from googleapiclient.discovery import build

            self._service = build("gmail", "v1", credentials=creds, cache_discovery=False)
            return self._service
        except Exception as exc:  # pragma: no cover
            logger.warning("Failed to build Gmail service", extra={"error": str(exc)})
            return None

    def build_po_message(
        self,
        shop_id: str,
        order_id: str,
        draft_id: str,
        group: SupplierOrderGroup,
        recipient_email: str,
    ) -> EmailMessage:
        """Build a clear RFC 2822 Purchase Order email."""
        sender = self.settings.GMAIL_SENDER_EMAIL or "parchi-orders@localhost"
        msg = EmailMessage()
        msg["To"] = recipient_email
        msg["From"] = sender
        msg["Subject"] = (
            f"[Parchi PO {order_id}] Restock Order for {shop_id} — Rs. {group.subtotal_inr:.2f}"
        )

        lines = [
            f"Namaste {group.supplier_name},",
            "",
            f"Please confirm and dispatch the following Purchase Order from shop '{shop_id}':",
            f"Order ID: {order_id} (Draft: {draft_id})",
            f"Expected Delivery: {group.delivery_eta_text}",
            "",
            "Items:",
        ]
        for idx, item in enumerate(group.items, start=1):
            lines.append(
                f"  {idx}. {item.sku_name} — {item.qty:g} {item.unit} "
                f"@ Rs. {item.unit_price_inr:.2f}/{item.unit} = Rs. {item.line_total_inr:.2f}"
            )
        lines.extend(
            [
                "",
                f"Total Order Value: Rs. {group.subtotal_inr:.2f}",
                "",
                "Thank you,",
                "Parchi Kirana Store Manager",
            ]
        )
        msg.set_content("\n".join(lines))
        return msg

    async def send_purchase_order(
        self,
        shop_id: str,
        order_id: str,
        draft_id: str,
        group: SupplierOrderGroup,
        to_email: str | None = None,
    ) -> dict[str, Any]:
        """Send PO email via Gmail API, or return structured mock if unconfigured in LOCAL_DEV."""
        recipient = to_email or (
            group.contact_target
            if group.channel == "gmail" and "@" in group.contact_target
            else self.settings.DEMO_SUPPLIER_EMAIL
        )
        if self.settings.LOCAL_DEV and self.settings.DEMO_SUPPLIER_EMAIL:
            recipient = self.settings.DEMO_SUPPLIER_EMAIL

        msg = self.build_po_message(shop_id, order_id, draft_id, group, recipient)
        service = self._get_service()

        if service is None:
            mock_id = f"gmail_mock_{uuid.uuid4().hex[:10]}"
            logger.info(
                "Gmail credentials unavailable; recorded mock PO email",
                extra={"order_id": order_id, "recipient": recipient, "message_id": mock_id},
            )
            return {
                "status": "MOCK_SENT",
                "message_id": mock_id,
                "recipient": recipient,
            }

        raw_b64 = base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")

        def _send() -> dict[str, Any]:
            result = (
                service.users()
                .messages()
                .send(userId="me", body={"raw": raw_b64})
                .execute()
            )
            return {
                "status": "SENT",
                "message_id": result.get("id", ""),
                "recipient": recipient,
            }

        return await asyncio.to_thread(_send)
