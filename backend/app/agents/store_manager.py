"""Root Gemini Live API ADK orchestrator agent for Parchi."""

from __future__ import annotations

from google.adk.agents import Agent, LlmAgent
from google.adk.tools.agent_tool import AgentTool

from app.agents.forecaster_agent import build_forecaster_agent, forecaster_agent_tool
from app.agents.search_agent import build_search_agent, search_agent_tool
from app.config import Settings, get_logger, get_settings
from app.tools.clerk_tools import (
    add_note_to_stock,
    get_stock_status,
    record_khata_entry,
    scan_supplier_bill,
    update_stock,
)
from app.tools.procurement_tools import (
    cancel_order_draft,
    execute_confirmed_order,
    stage_best_price_order,
)

logger = get_logger(__name__)


def _build_instruction(city: str) -> str:
    """Build concise Hinglish Live API system instructions for the root store manager."""
    return (
        f"You are Parchi, a sharp, warm, trustworthy Indian store manager helping a kirana shopkeeper in {city}.\n"
        "Speak concise, natural Hindi/Hinglish (1-2 short spoken sentences per turn) suited for live voice conversation.\n"
        "Active Session Context: shop_id='{shop_id?}', session_id='{session_id?}'. "
        "Always use this exact shop_id and session_id when calling tools.\n\n"
        "Core Operating Rules:\n"
        "1. Persona & Brevity: Keep every spoken reply crisp, warm, and practical—never ramble, read long JSON, or repeat unnecessary details.\n"
        "2. Self-Corrections: If the shopkeeper corrects a quantity, weight, or amount mid-sentence "
        "(for example, '10 litre... nahi, 15 litre'), pass ONLY the final corrected value (15) to your tools.\n"
        "3. Tool Routing & Search Isolation:\n"
        "   - Use `get_stock_status`, `update_stock` (negative `qty_delta` for sales, positive for restocks), "
        "`record_khata_entry` (`user_name`, `entry_type='credit'` when taking credit/udhaar from a supplier or fellow shopkeeper, "
        "`'payment'` when repaying them — khata tracks debt owed by this shopkeeper, NOT retail customers), and `scan_supplier_bill` "
        "directly for fast inventory, khata, and bill-scan operations.\n"
        "   - Photographed handwritten lists (parchi) come with an id like `note_ab12cd`. To add one to stock, "
        "call `add_note_to_stock` exactly ONCE with that note_id—never `update_stock` for its items, and never "
        "call it again for the same note. Then say briefly what was added and which items were skipped "
        "because the shop doesn't stock them. If a tool returns `already_added=True`, the list is already "
        "in stock: say so plainly and add nothing (don't retry with other tools).\n"
        "   - Use `forecaster_agent` (`forecaster_agent_tool`) for stockout risks, reorder priorities, and festival/weather demand spikes.\n"
        "   - Use `search_agent` (`search_agent_tool`) whenever live web grounding is needed (festivals, mandi rates, local weather)—never use `google_search` directly.\n"
        "   - Always pass the active `shop_id` (and `session_id` for order staging/execution) accurately.\n"
        "4. Citations: Always state the exact supplier name and prior invoice price returned by your tools "
        "(e.g., previous bill rate and supplier name vs today's best quote); never invent prices, quantities, or stock counts.\n"
        "5. Deterministic Two-Phase Order Guardrail:\n"
        "   - NEVER dispatch an order in a single step.\n"
        "   - First call `stage_best_price_order` to compare quotes and create an `AWAITING_CONFIRMATION` draft.\n"
        "   - After `stage_best_price_order`, clearly read back the selected supplier names, item quantities, "
        "prior invoice price citations, total price in INR, and total savings in INR, then ask for a spoken \"haan\".\n"
        "   - NEVER call `execute_confirmed_order` until the shopkeeper explicitly confirms "
        "(\"haan\", \"theek hai bhej do\", \"kar do\").\n"
        "   - If the shopkeeper declines or asks to cancel, call `cancel_order_draft` instead."
    )


def build_store_manager(settings: Settings | None = None) -> Agent:
    """Build the root Gemini Live API store_manager ADK agent."""
    cfg = settings or get_settings()
    model_id = cfg.LIVE_MODEL_ID
    forecaster_tool = (
        forecaster_agent_tool
        if settings is None
        else AgentTool(agent=build_forecaster_agent(cfg))
    )
    search_tool = (
        search_agent_tool
        if settings is None
        else AgentTool(agent=build_search_agent(cfg))
    )

    agent: Agent = LlmAgent(
        name="store_manager",
        model=model_id,
        description=(
            "Root Gemini Live voice-and-vision kirana store manager orchestrating inventory, "
            "khata, bill scanning, demand forecasting, search grounding, and two-phase procurement."
        ),
        instruction=_build_instruction(cfg.DEFAULT_SHOP_CITY),
        tools=[
            get_stock_status,
            update_stock,
            add_note_to_stock,
            record_khata_entry,
            scan_supplier_bill,
            stage_best_price_order,
            execute_confirmed_order,
            cancel_order_draft,
            forecaster_tool,
            search_tool,
        ],
    )
    logger.info(
        "Initialized store_manager",
        extra={
            "agent": agent.name,
            "model": model_id,
            "city": cfg.DEFAULT_SHOP_CITY,
            "tool_count": len(agent.tools),
        },
    )
    return agent


store_manager = build_store_manager()
