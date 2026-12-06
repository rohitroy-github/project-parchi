"""Application configuration and structured JSON logging."""

from __future__ import annotations

import json
import logging
import os
import sys
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed runtime settings loaded from environment variables or .env."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # GCP & Vertex AI
    GCP_PROJECT_ID: str = Field(default="parchi-kirana-dev")
    GCP_REGION: str = Field(default="asia-south1")
    VERTEX_SPECIALIST_LOCATION: str = Field(default="global")
    GOOGLE_GENAI_USE_VERTEXAI: bool = Field(default=True)
    GOOGLE_API_KEY: str | None = Field(default=None)

    # Gemini Models (never hardcode in agent files)
    LIVE_MODEL_ID: str = Field(default="gemini-4-live")
    SPECIALIST_MODEL_ID: str = Field(default="gemini-4-hydrogen")
    # Reading a handwritten list: each model gets NOTE_READ_TIMEOUT_S, then the
    # lighter fallback is tried, so a busy model never leaves the app spinning.
    NOTE_FALLBACK_MODEL_ID: str = Field(default="gemini-3.5-flash-lite")
    NOTE_READ_TIMEOUT_S: float = Field(default=12.0, gt=0)

    # Data Stores & Messaging
    FIRESTORE_DATABASE: str = Field(default="(default)")
    BIGQUERY_DATASET: str = Field(default="parchi_analytics")
    GCS_BILLS_BUCKET: str = Field(default="parchi-bills-dev")
    PUBSUB_TOPIC_EVENTS: str = Field(default="parchi-events")

    # Google Workspace Integrations
    GOOGLE_SHEET_ID: str | None = Field(default=None)
    GMAIL_SENDER_EMAIL: str | None = Field(default=None)
    GMAIL_CREDENTIALS_JSON: str | None = Field(default=None)
    DEMO_SUPPLIER_EMAIL: str = Field(default="demo.supplier@example.com")

    # Runtime Behavior & Toggles
    MOCK_EXTERNAL_COMMS: bool = Field(default=True)
    USE_VERTEX_SESSIONS: bool = Field(default=False)
    AGENT_ENGINE_ID: str | None = Field(default=None)
    LOCAL_DEV: bool = Field(default=False)
    DEFAULT_SHOP_CITY: str = Field(default="Kolkata")
    LOG_LEVEL: str = Field(default="INFO")
    AUTH_SECRET_KEY: str = Field(default="parchi-dev-auth-secret-change-in-prod")
    AUTH_TOKEN_TTL_SECONDS: int = Field(default=604800)

    # Optional External Comms Credentials (used when MOCK_EXTERNAL_COMMS=False)
    WHATSAPP_PHONE_NUMBER_ID: str | None = Field(default=None)
    WHATSAPP_ACCESS_TOKEN: str | None = Field(default=None)
    TWILIO_ACCOUNT_SID: str | None = Field(default=None)
    TWILIO_AUTH_TOKEN: str | None = Field(default=None)
    TWILIO_FROM_NUMBER: str | None = Field(default=None)


class JsonLogFormatter(logging.Formatter):
    """Formats log records as single-line structured JSON for Cloud Logging."""

    _RESERVED = {
        "name",
        "msg",
        "args",
        "levelname",
        "levelno",
        "pathname",
        "filename",
        "module",
        "exc_info",
        "exc_text",
        "stack_info",
        "lineno",
        "funcName",
        "created",
        "msecs",
        "relativeCreated",
        "thread",
        "threadName",
        "processName",
        "process",
        "message",
        "taskName",
    }

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(),
            "severity": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        extra = {
            k: v
            for k, v in record.__dict__.items()
            if k not in self._RESERVED and not k.startswith("_")
        }
        if extra:
            payload["context"] = extra
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str, ensure_ascii=False)


def configure_logging(level: str = "INFO") -> None:
    """Configure root logger with structured JSON formatting."""
    root = logging.getLogger()
    root.setLevel(getattr(logging, level.upper(), logging.INFO))
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonLogFormatter())
    root.handlers.clear()
    root.addHandler(handler)


def get_logger(name: str) -> logging.Logger:
    """Return a module logger; ensures structured handler is configured."""
    root = logging.getLogger()
    if not root.handlers:
        configure_logging(get_settings().LOG_LEVEL)
    return logging.getLogger(name)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings singleton."""
    return Settings()


def sync_genai_environment(settings: Settings | None = None) -> None:
    """Propagate Settings GenAI/Vertex fields to os.environ for google-adk SDKs."""
    cfg = settings or get_settings()
    os.environ.setdefault(
        "GOOGLE_GENAI_USE_VERTEXAI",
        "TRUE" if cfg.GOOGLE_GENAI_USE_VERTEXAI else "FALSE",
    )
    if cfg.GOOGLE_GENAI_USE_VERTEXAI:
        os.environ.setdefault("GOOGLE_CLOUD_PROJECT", cfg.GCP_PROJECT_ID)
        os.environ.setdefault("GOOGLE_CLOUD_LOCATION", cfg.GCP_REGION)
        if os.environ.get("GOOGLE_API_KEY") in ("", "UNSET"):
            os.environ.pop("GOOGLE_API_KEY", None)
    elif cfg.GOOGLE_API_KEY and cfg.GOOGLE_API_KEY != "UNSET":
        os.environ.setdefault("GOOGLE_API_KEY", cfg.GOOGLE_API_KEY)


def configure_specialist_model_location(agent: Any, settings: Settings | None = None) -> None:
    """Bind ADK's cached Gemini client for specialist agents to VERTEX_SPECIALIST_LOCATION."""
    cfg = settings or get_settings()
    if not cfg.GOOGLE_GENAI_USE_VERTEXAI:
        return
    if cfg.VERTEX_SPECIALIST_LOCATION == cfg.GCP_REGION:
        return
    try:
        from google.adk.models.google_llm import Gemini

        model_name = getattr(agent, "model", None)
        cache = getattr(agent, "_model_cache", None)
        if isinstance(model_name, str) and model_name and isinstance(cache, dict):
            cache[f"model:{model_name}"] = Gemini(
                model=model_name,
                client_kwargs={"location": cfg.VERTEX_SPECIALIST_LOCATION},
            )
    except Exception:  # pragma: no cover - defensive fallback
        return None
