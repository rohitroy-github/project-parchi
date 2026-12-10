"""Stock & Khata Clerk specialist ADK agent for inventory, khata, and bill OCR."""

from __future__ import annotations

from google.adk.agents import LlmAgent
from google.adk.tools.agent_tool import AgentTool

from app.config import Settings, configure_specialist_model_location, get_logger, get_settings
from app.tools.clerk_tools import (
    get_stock_status,
    record_khata_entry,
    scan_supplier_bill,
    update_stock,
)

logger = get_logger(__name__)

_CLERK_INSTRUCTION = (
    "You are the Stock & Khata Clerk for an Indian kirana store (Parchi). "
    "Handle inventory lookups, stock updates, customer khata ledger entries, and supplier bill scans "
    "using your tools.\n"
    "Rules:\n"
    "1. Always pass the exact `shop_id` provided in the request.\n"
    "2. Use `get_stock_status` to check current stock, days left, and alert severity for Hinglish or English items.\n"
    "3. Use `update_stock` with negative `qty_delta` for sales and positive `qty_delta` for restocks, "
    "and include a clear `reason` (e.g., 'sale', 'restock', 'adjustment').\n"
    "4. Use `record_khata_entry` with `user_name` and `entry_type='credit'` for udhaar/credit and "
    "`entry_type='payment'` for repayments/jama (works for customers, other shopkeepers, and vendors).\n"
    "5. Use `scan_supplier_bill` when given a base64 supplier invoice image to extract items and restock inventory.\n"
    "6. If the user self-corrects a quantity or amount, use only the final corrected number.\n"
    "7. Never invent stock levels, balances, or SKU matches—report exact tool results concisely."
)


def build_clerk_agent(settings: Settings | None = None) -> LlmAgent:
    """Build the Stock & Khata Clerk specialist LlmAgent."""
    cfg = settings or get_settings()
    agent = LlmAgent(
        name="clerk_agent",
        model=cfg.SPECIALIST_MODEL_ID,
        description=(
            "Specialist kirana clerk for checking stock status, updating inventory quantities, "
            "recording customer khata credit/payment entries, and scanning supplier bills."
        ),
        instruction=_CLERK_INSTRUCTION,
        tools=[
            get_stock_status,
            update_stock,
            record_khata_entry,
            scan_supplier_bill,
        ],
    )
    configure_specialist_model_location(agent, cfg)
    logger.info(
        "Initialized clerk_agent",
        extra={
            "agent": agent.name,
            "model": cfg.SPECIALIST_MODEL_ID,
        },
    )
    return agent


clerk_agent = build_clerk_agent()
clerk_agent_tool = AgentTool(agent=clerk_agent)
