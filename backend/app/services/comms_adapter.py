"""External communications adapter for WhatsApp Cloud API, Twilio Voice, and Mock mode."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

import httpx

from app.config import Settings, get_logger, get_settings
from app.schemas.domain import DispatchStatus, SupplierOrderGroup
from app.services.gmail_client import GmailClient

logger = get_logger(__name__)


@dataclass
class CommsDispatchResult:
    """Outcome of dispatching a supplier Purchase Order over a channel."""

    channel: str
    dispatch_status: DispatchStatus
    external_ref: str
    detail: str = ""


class CommsAdapter:
    """Dispatches supplier POs via WhatsApp, voice call, or Gmail with mock toggle."""

    def __init__(
        self,
        settings: Settings | None = None,
        gmail_client: GmailClient | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.gmail_client = gmail_client or GmailClient(self.settings)

    def _format_po_summary(
        self,
        shop_id: str,
        order_id: str,
        group: SupplierOrderGroup,
    ) -> str:
        items_text = ", ".join(
            f"{item.sku_name} x{item.qty:g} {item.unit} @ Rs.{item.unit_price_inr:.0f}"
            for item in group.items
        )
        return (
            f"Namaste {group.supplier_name}! Parchi PO {order_id} ({shop_id}): "
            f"{items_text}. Total Rs.{group.subtotal_inr:.2f}. "
            f"Delivery: {group.delivery_eta_text}."
        )

    async def dispatch_order(
        self,
        shop_id: str,
        order_id: str,
        draft_id: str,
        group: SupplierOrderGroup,
    ) -> CommsDispatchResult:
        """Dispatch a supplier order via its preferred channel."""
        channel = group.channel

        if channel == "gmail":
            res = await self.gmail_client.send_purchase_order(
                shop_id=shop_id,
                order_id=order_id,
                draft_id=draft_id,
                group=group,
            )
            status: DispatchStatus = (
                "DISPATCHED" if res["status"] == "SENT" else "MOCK_DISPATCHED"
            )
            return CommsDispatchResult(
                channel="gmail",
                dispatch_status=status,
                external_ref=str(res.get("message_id", "")),
                detail=f"Email to {res.get('recipient')}",
            )

        if self.settings.MOCK_EXTERNAL_COMMS:
            return self._mock_dispatch(shop_id, order_id, group)

        if channel == "whatsapp":
            return await self._send_whatsapp(shop_id, order_id, group)
        if channel == "call":
            return await self._place_twilio_call(shop_id, order_id, group)

        return CommsDispatchResult(
            channel=channel,
            dispatch_status="FAILED",
            external_ref="",
            detail=f"Unsupported channel: {channel}",
        )

    def _mock_dispatch(
        self,
        shop_id: str,
        order_id: str,
        group: SupplierOrderGroup,
    ) -> CommsDispatchResult:
        prefix = "wamid.mock_" if group.channel == "whatsapp" else "CA_mock_"
        sid = f"{prefix}{uuid.uuid4().hex[:14]}"
        summary = self._format_po_summary(shop_id, order_id, group)
        logger.info(
            "Mocked external supplier dispatch",
            extra={
                "channel": group.channel,
                "target": group.contact_target,
                "external_ref": sid,
                "summary": summary,
            },
        )
        return CommsDispatchResult(
            channel=group.channel,
            dispatch_status="MOCK_DISPATCHED",
            external_ref=sid,
            detail=f"Mocked {group.channel} to {group.contact_target}",
        )

    async def _send_whatsapp(
        self,
        shop_id: str,
        order_id: str,
        group: SupplierOrderGroup,
    ) -> CommsDispatchResult:
        phone_id = self.settings.WHATSAPP_PHONE_NUMBER_ID
        token = self.settings.WHATSAPP_ACCESS_TOKEN
        if not phone_id or not token:
            logger.warning("WhatsApp credentials missing; falling back to mock dispatch")
            return self._mock_dispatch(shop_id, order_id, group)

        url = f"https://graph.facebook.com/v20.0/{phone_id}/messages"
        payload = {
            "messaging_product": "whatsapp",
            "to": group.contact_target.lstrip("+"),
            "type": "text",
            "text": {"body": self._format_po_summary(shop_id, order_id, group)},
        }
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(
                    url,
                    headers={"Authorization": f"Bearer {token}"},
                    json=payload,
                )
                resp.raise_for_status()
                body = resp.json()
                msg_id = (body.get("messages") or [{}])[0].get("id", "")
                return CommsDispatchResult(
                    channel="whatsapp",
                    dispatch_status="DISPATCHED",
                    external_ref=msg_id or f"wamid_{uuid.uuid4().hex[:12]}",
                    detail=f"WhatsApp sent to {group.contact_target}",
                )
        except Exception as exc:
            logger.error("WhatsApp dispatch failed", extra={"error": str(exc)})
            return CommsDispatchResult(
                channel="whatsapp",
                dispatch_status="FAILED",
                external_ref="",
                detail=str(exc),
            )

    async def _place_twilio_call(
        self,
        shop_id: str,
        order_id: str,
        group: SupplierOrderGroup,
    ) -> CommsDispatchResult:
        sid = self.settings.TWILIO_ACCOUNT_SID
        token = self.settings.TWILIO_AUTH_TOKEN
        from_num = self.settings.TWILIO_FROM_NUMBER
        if not sid or not token or not from_num:
            logger.warning("Twilio credentials missing; falling back to mock dispatch")
            return self._mock_dispatch(shop_id, order_id, group)

        url = f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Calls.json"
        summary = self._format_po_summary(shop_id, order_id, group)
        twiml = f"<Response><Say language='en-IN'>{summary}</Say></Response>"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.post(
                    url,
                    auth=(sid, token),
                    data={"To": group.contact_target, "From": from_num, "Twiml": twiml},
                )
                resp.raise_for_status()
                body = resp.json()
                return CommsDispatchResult(
                    channel="call",
                    dispatch_status="DISPATCHED",
                    external_ref=body.get("sid", ""),
                    detail=f"Twilio call placed to {group.contact_target}",
                )
        except Exception as exc:
            logger.error("Twilio call dispatch failed", extra={"error": str(exc)})
            return CommsDispatchResult(
                channel="call",
                dispatch_status="FAILED",
                external_ref="",
                detail=str(exc),
            )
