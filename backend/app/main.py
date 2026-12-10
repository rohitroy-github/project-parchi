"""FastAPI entrypoint, lifespan setup, CORS configuration, and router wiring."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from google.adk.runners import Runner
from google.adk.sessions import BaseSessionService, InMemorySessionService, VertexAiSessionService

import app.tools as tools_registry
from app.agents.store_manager import store_manager
from app.api.auth_routes import router as auth_router
from app.api.khata_routes import router as khata_router
from app.api.pubsub_routes import process_parchi_event, router as pubsub_router
from app.api.quotes_routes import router as quotes_router
from app.api.rest_routes import router as rest_router
from app.api.vendor_routes import router as vendor_router
from app.api.ws_voice import router as ws_router
from app.config import configure_logging, get_logger, get_settings, sync_genai_environment
from app.telemetry import setup_telemetry
from app.tools import configure_services, get_services

logger = get_logger(__name__)

APP_NAME = "parchi"
_VOICE_CLIENT_HTML = Path(__file__).resolve().parent.parent / "scripts" / "test_voice_client.html"


@asynccontextmanager
async def lifespan(fastapi_app: FastAPI) -> AsyncIterator[None]:
    """Initialize logging, telemetry, services, session store, and shared ADK Runner."""
    settings = get_settings()
    configure_logging(settings.LOG_LEVEL)
    sync_genai_environment(settings)
    setup_telemetry(app=fastapi_app, settings=settings)

    configure_default = getattr(fastapi_app.state, "configure_default_services", True)
    if configure_default and tools_registry._SERVICES is None:
        services = configure_services(settings=settings)
    else:
        services = get_services()

    if settings.LOCAL_DEV:
        services.pubsub.register_local_handler(process_parchi_event)  # type: ignore[arg-type]
        if configure_default and services.firestore._memory is not None:
            from scripts.seed_demo_data import DEMO_SHOP_ID, seed_shop_demo_data

            await seed_shop_demo_data(
                firestore_client=services.firestore,
                bigquery_client=services.bigquery,
                shop_id=DEMO_SHOP_ID,
                demo_email=settings.DEMO_SUPPLIER_EMAIL,
                seed_bigquery=True,
            )

    if settings.USE_VERTEX_SESSIONS:
        session_service: BaseSessionService = VertexAiSessionService(
            project=settings.GCP_PROJECT_ID,
            location=settings.GCP_REGION,
            agent_engine_id=settings.AGENT_ENGINE_ID,
        )
    else:
        session_service = InMemorySessionService()

    runner = Runner(
        agent=store_manager,
        app_name=APP_NAME,
        session_service=session_service,
    )

    fastapi_app.state.runner = runner
    fastapi_app.state.session_service = session_service
    fastapi_app.state.app_name = APP_NAME
    fastapi_app.state.settings = settings

    logger.info(
        "Parchi Backend initialized",
        extra={
            "app_name": APP_NAME,
            "local_dev": settings.LOCAL_DEV,
            "use_vertex_sessions": settings.USE_VERTEX_SESSIONS,
            "live_model": settings.LIVE_MODEL_ID,
            "specialist_model": settings.SPECIALIST_MODEL_ID,
        },
    )

    try:
        yield
    finally:
        logger.info("Parchi Backend shutting down", extra={"app_name": APP_NAME})


def create_app(configure_default_services: bool = True) -> FastAPI:
    """Construct the configured FastAPI application instance."""
    application = FastAPI(
        title="Parchi Backend",
        description="Voice-first inventory, khata, forecasting, and procurement API for kirana stores.",
        version="1.0.0",
        lifespan=lifespan,
    )
    application.state.configure_default_services = configure_default_services

    application.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    application.include_router(auth_router)
    application.include_router(vendor_router)
    application.include_router(khata_router)
    application.include_router(quotes_router)
    application.include_router(rest_router)
    application.include_router(pubsub_router)
    application.include_router(ws_router)

    @application.get("/demo", include_in_schema=False)
    async def serve_local_voice_client() -> FileResponse:
        """Serve the local browser voice/vision test harness when LOCAL_DEV=true."""
        if not get_settings().LOCAL_DEV or not _VOICE_CLIENT_HTML.exists():
            raise HTTPException(status_code=404, detail="Not found")
        return FileResponse(_VOICE_CLIENT_HTML, media_type="text/html")

    return application


app = create_app()
