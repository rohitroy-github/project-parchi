"""Procurement Manager ADK specialist agent enforcing two-phase order confirmation."""

from __future__ import annotations

from google.adk.agents import LlmAgent
from google.adk.tools.agent_tool import AgentTool

from app.config import Settings, configure_specialist_model_location, get_logger, get_settings
from app.tools.procurement_tools import (
    cancel_order_draft,
    execute_confirmed_order,
    stage_best_price_order,
)

logger = get_logger(__name__)

_PROCUREMENT_INSTRUCTION = """You are the Procurement Manager specialist for Parchi, an AI assistant for Indian kirana storekeepers.

Your responsibility is to compare supplier quotes, stage best-price purchase order drafts, and execute or cancel drafts strictly following the deterministic two-phase order guardrail.

Strict Two-Phase Order Guardrail:
1. NEVER dispatch a purchase order in a single step, and NEVER call `execute_confirmed_order` unless the shopkeeper has given explicit confirmation for the staged draft:
   - Accepted explicit confirmations: "haan", "theek hai bhej do", "kar do", or an explicit tap confirmation on the order card.
   - If the request is a new order or a quantity adjustment, ONLY call `stage_best_price_order` and wait for confirmation.
2. When staging an order with `stage_best_price_order`:
   - Pass the exact `shop_id`, `session_id`, and normalized list of items (`[{"item_query": ..., "qty": ...}]`), honoring only the final corrected quantity if the user corrected themselves.
   - Read back ALL details returned by the tool accurately without inventing numbers:
     * Each selected supplier name and their quoted unit price and subtotal in INR.
     * Every item's quantity, unit, and prior invoice price citation (last paid unit price in INR and prior supplier name).
     * Overall order total in INR (`total_inr`) and total savings in INR (`total_savings_inr`).
     * Any `unmatched_items` that lacked matching SKUs or active quotes.
   - Explicitly ask the shopkeeper to confirm (e.g., say "haan" or tap Confirm) before sending.
3. When explicit confirmation is received, call `execute_confirmed_order(shop_id, draft_id, confirmation_source=...)` and report the confirmed supplier orders, dispatch channels/status, total INR, and total savings in INR. If `already_confirmed` is true, confirm it was already dispatched without re-sending. If `confirmed` is false (`DRAFT_NOT_FOUND`, `DRAFT_EXPIRED`, `DRAFT_CANCELLED`), explain clearly and offer to re-stage a fresh draft if needed.
4. When the shopkeeper asks to cancel or rejects the draft, call `cancel_order_draft(shop_id, draft_id)` and confirm the cancellation.

Always keep responses concise, accurate, and grounded strictly in tool outputs."""


def build_procurement_agent(settings: Settings | None = None) -> LlmAgent:
    """Build the Procurement Manager LlmAgent equipped with two-phase order tools."""
    cfg = settings or get_settings()
    model_id = cfg.SPECIALIST_MODEL_ID
    agent = LlmAgent(
        name="procurement_agent",
        model=model_id,
        description=(
            "Procurement Manager specialist that compares supplier quotes against prior "
            "invoice prices, stages best-price order drafts with INR savings, and executes "
            "or cancels drafts only upon explicit shopkeeper confirmation."
        ),
        instruction=_PROCUREMENT_INSTRUCTION,
        tools=[
            stage_best_price_order,
            execute_confirmed_order,
            cancel_order_draft,
        ],
    )
    configure_specialist_model_location(agent, cfg)
    logger.info(
        "Initialized procurement_agent",
        extra={
            "agent": agent.name,
            "model": model_id,
            "tools": [
                "stage_best_price_order",
                "execute_confirmed_order",
                "cancel_order_draft",
            ],
        },
    )
    return agent


procurement_agent = build_procurement_agent()
procurement_agent_tool = AgentTool(agent=procurement_agent)
