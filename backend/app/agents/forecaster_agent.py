"""Demand Forecaster ADK specialist agent combining burn-rate risks with local search grounding."""

from __future__ import annotations

from google.adk.agents import LlmAgent
from google.adk.tools.agent_tool import AgentTool

from app.agents.search_agent import build_search_agent, search_agent_tool
from app.config import Settings, configure_specialist_model_location, get_logger, get_settings
from app.tools.forecast_tools import get_stockout_risks

logger = get_logger(__name__)


def _build_instruction(city: str) -> str:
    """Build demand forecaster instructions for the configured shop city."""
    return (
        f"You are the Parchi Demand Forecaster specialist for Indian kirana stores in {city}, India. "
        "Whenever asked about stockout risks, demand spikes, or what to reorder:\n"
        "1. Call `get_stockout_risks` with the shop's `shop_id` (and `horizon_days` if specified, default 5) "
        "to inspect current inventory levels, BigQuery 7-day vs 30-day burn rates, and baseline severity.\n"
        f"2. Call `search_agent` to check upcoming Indian festivals, vrats/holidays, mandi disruptions, "
        f"and local weather spikes in {city} over the next 7 days.\n"
        "3. Combine both signals and apply a transparent demand uplift note whenever local context or "
        "acceleration warrants it (e.g., 'Holi week cooking oil & atta spike', 'Diwali sweets & sugar demand', "
        "'monsoon rain stocking surge', or the 7-day burn-rate acceleration note from `get_stockout_risks`). "
        "Do not invent unverified festivals, weather alerts, or stock numbers.\n"
        "4. Return prioritized stockout alerts ordered by severity (`critical` first, then `warning`) and "
        "lowest `days_left`, clearly listing each at-risk SKU's name, current quantity and unit, estimated "
        "`days_left`, severity, and transparent uplift note so the store manager can act immediately."
    )


def build_forecaster_agent(settings: Settings | None = None) -> LlmAgent:
    """Build the Demand Forecaster LlmAgent equipped with stockout and search tools."""
    cfg = settings or get_settings()
    search_tool = (
        search_agent_tool
        if settings is None
        else AgentTool(agent=build_search_agent(cfg))
    )
    agent = LlmAgent(
        name="forecaster_agent",
        model=cfg.SPECIALIST_MODEL_ID,
        description=(
            f"Demand Forecaster specialist that combines SKU burn-rate stockout risks with "
            f"upcoming Indian festivals and weather spikes in {cfg.DEFAULT_SHOP_CITY}."
        ),
        instruction=_build_instruction(cfg.DEFAULT_SHOP_CITY),
        tools=[get_stockout_risks, search_tool],
    )
    configure_specialist_model_location(agent, cfg)
    logger.info(
        "Initialized forecaster_agent",
        extra={
            "agent": agent.name,
            "model": cfg.SPECIALIST_MODEL_ID,
            "city": cfg.DEFAULT_SHOP_CITY,
        },
    )
    return agent


forecaster_agent = build_forecaster_agent()
forecaster_agent_tool = AgentTool(agent=forecaster_agent)
