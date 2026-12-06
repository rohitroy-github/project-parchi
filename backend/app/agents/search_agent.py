"""Dedicated Google Search grounding sub-agent for Indian retail demand signals."""

from __future__ import annotations

from google.adk.agents import LlmAgent
from google.adk.tools.agent_tool import AgentTool
from google.adk.tools.google_search_tool import google_search

from app.config import Settings, configure_specialist_model_location, get_logger, get_settings

logger = get_logger(__name__)


def _build_instruction(city: str) -> str:
    """Build concise grounding researcher instructions for the target Indian city."""
    return (
        f"You are a concise Indian retail demand grounding researcher for kirana stores in {city}, India. "
        "Always use Google Search to verify timely local context before answering. "
        "Focus on three signals over the next 7 days:\n"
        f"1. Upcoming Indian national or regional festivals, vrats, and holidays relevant to {city} "
        "that spike demand for staples (atta, cooking oil, sugar, pulses, ghee, snacks, beverages).\n"
        f"2. Local {city} and state mandi/wholesale price spikes or supply disruptions for kirana staples.\n"
        f"3. Weather spikes in {city} (heavy rain, monsoon alerts, heatwaves, cold snaps) affecting footfall or stocking.\n"
        "Respond concisely with verified facts, specific dates/timeframes, and affected product categories. "
        "If search finds no significant upcoming event or spike, state that clearly without guessing."
    )


def build_search_agent(settings: Settings | None = None) -> LlmAgent:
    """Build the isolated Google Search grounding LlmAgent."""
    cfg = settings or get_settings()
    agent = LlmAgent(
        name="search_agent",
        model=cfg.SPECIALIST_MODEL_ID,
        description=(
            f"Google Search grounding researcher for Indian festivals, mandi/price spikes, "
            f"and local weather demand signals in {cfg.DEFAULT_SHOP_CITY}."
        ),
        instruction=_build_instruction(cfg.DEFAULT_SHOP_CITY),
        tools=[google_search],
    )
    configure_specialist_model_location(agent, cfg)
    logger.info(
        "Initialized search_agent",
        extra={
            "agent": agent.name,
            "model": cfg.SPECIALIST_MODEL_ID,
            "city": cfg.DEFAULT_SHOP_CITY,
        },
    )
    return agent


search_agent = build_search_agent()
search_agent_tool = AgentTool(agent=search_agent)
