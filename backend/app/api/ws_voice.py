"""WebSocket voice-and-vision bridge for ADK Gemini Live bidirectional streaming."""

from __future__ import annotations

import asyncio
import base64
import binascii
import re
import uuid
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from google.adk.agents import LiveRequestQueue
from google.adk.agents.run_config import RunConfig, StreamingMode
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
from pydantic import TypeAdapter, ValidationError

from app.agents.store_manager import store_manager
from app.config import get_logger
from app.schemas.protocol import (
    WSInboundAudioChunk,
    WSInboundMessage,
    WSInboundTextInput,
    WSInboundVideoFrame,
    WSOutboundAudioChunk,
    WSOutboundInterrupted,
    WSOutboundMetrics,
    WSOutboundTranscript,
    WSOutboundTurnComplete,
    WSOutboundUIEvent,
)
from app.telemetry import TTFATimer, traced_span
from app.tools import register_session_queue, unregister_session_queue

logger = get_logger(__name__)

router = APIRouter(tags=["voice"])

_APP_NAME = "parchi"
_INBOUND_ADAPTER: TypeAdapter[WSInboundMessage] = TypeAdapter(WSInboundMessage)
_DATA_URI_PREFIX_RE = re.compile(r"^data:image/[^;]+;base64,", re.IGNORECASE)


def _build_run_config() -> RunConfig:
    """Build BIDI RunConfig with audio transcription, resumption, and shop-tuned VAD."""
    return RunConfig(
        streaming_mode=StreamingMode.BIDI,
        response_modalities=["AUDIO"],
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
        session_resumption=types.SessionResumptionConfig(),
        realtime_input_config=types.RealtimeInputConfig(
            automatic_activity_detection=types.AutomaticActivityDetection(
                silence_duration_ms=400,
                prefix_padding_ms=150,
            )
        ),
    )


def _resolve_runner_and_session_service(
    websocket: WebSocket,
) -> tuple[Runner, Any, str]:
    """Resolve shared Runner and SessionService from app.state with local fallbacks."""
    app_state = getattr(websocket.app, "state", None)
    runner = getattr(app_state, "runner", None) if app_state is not None else None
    session_service = (
        getattr(app_state, "session_service", None) if app_state is not None else None
    )

    if session_service is None:
        if runner is not None and getattr(runner, "session_service", None) is not None:
            session_service = runner.session_service
        else:
            session_service = InMemorySessionService()

    if runner is None:
        runner = Runner(
            agent=store_manager,
            app_name=_APP_NAME,
            session_service=session_service,
        )

    app_name = getattr(runner, "app_name", None) or _APP_NAME
    return runner, session_service, app_name


def _decode_base64_payload(raw_data: str, *, strip_image_prefix: bool = False) -> bytes:
    """Decode base64 audio or JPEG payloads, optionally stripping a data URI prefix."""
    cleaned = raw_data.strip()
    if strip_image_prefix:
        cleaned = _DATA_URI_PREFIX_RE.sub("", cleaned, count=1).strip()
    if not cleaned:
        raise ValueError("Empty base64 payload")
    return base64.b64decode(cleaned)


def _extract_transcription(transcription: Any) -> tuple[str | None, bool]:
    """Extract text and finished flag from an ADK Transcription event payload."""
    if isinstance(transcription, dict):
        text = transcription.get("text")
        finished = bool(transcription.get("finished", False))
        return text, finished
    text = getattr(transcription, "text", None)
    finished = bool(getattr(transcription, "finished", False))
    return text, finished


async def _upstream_loop(
    *,
    websocket: WebSocket,
    shop_id: str,
    session_id: str,
    live_request_queue: LiveRequestQueue,
    ttfa_timer: TTFATimer,
) -> None:
    """Read client JSON frames from WebSocket and forward into ADK LiveRequestQueue."""
    while True:
        try:
            raw_frame = await websocket.receive_json()
        except WebSocketDisconnect:
            logger.info(
                "Client disconnected from voice WebSocket",
                extra={"shop_id": shop_id, "session_id": session_id},
            )
            return

        try:
            msg = _INBOUND_ADAPTER.validate_python(raw_frame)
        except ValidationError as exc:
            logger.warning(
                "Ignoring invalid inbound WebSocket frame",
                extra={"shop_id": shop_id, "session_id": session_id, "error": str(exc)},
            )
            continue

        if isinstance(msg, WSInboundAudioChunk):
            try:
                pcm_bytes = _decode_base64_payload(msg.data)
            except (binascii.Error, ValueError) as exc:
                logger.warning(
                    "Ignoring malformed audio_chunk payload",
                    extra={"shop_id": shop_id, "session_id": session_id, "error": str(exc)},
                )
                continue
            live_request_queue.send_realtime(
                types.Blob(data=pcm_bytes, mime_type="audio/pcm;rate=16000")
            )
        elif isinstance(msg, WSInboundVideoFrame):
            try:
                jpeg_bytes = _decode_base64_payload(msg.data, strip_image_prefix=True)
            except (binascii.Error, ValueError) as exc:
                logger.warning(
                    "Ignoring malformed video_frame payload",
                    extra={"shop_id": shop_id, "session_id": session_id, "error": str(exc)},
                )
                continue
            live_request_queue.send_realtime(
                types.Blob(data=jpeg_bytes, mime_type="image/jpeg")
            )
        elif isinstance(msg, WSInboundTextInput):
            ttfa_timer.mark_speech_end()
            live_request_queue.send_content(
                types.Content(role="user", parts=[types.Part(text=msg.text)])
            )


async def _downstream_loop(
    *,
    websocket: WebSocket,
    send_lock: asyncio.Lock,
    shop_id: str,
    session_id: str,
    runner: Runner,
    live_request_queue: LiveRequestQueue,
    run_config: RunConfig,
    ttfa_timer: TTFATimer,
) -> None:
    """Stream ADK run_live events back to the client WebSocket."""

    async def _send(payload: dict[str, Any]) -> None:
        async with send_lock:
            await websocket.send_json(payload)

    try:
        async for event in runner.run_live(
            user_id=shop_id,
            session_id=session_id,
            live_request_queue=live_request_queue,
            run_config=run_config,
        ):
            if getattr(event, "interrupted", False):
                await _send(WSOutboundInterrupted().model_dump(mode="json"))
                ttfa_timer.reset()

            input_transcription = getattr(event, "input_transcription", None)
            if input_transcription is not None:
                input_text, input_finished = _extract_transcription(input_transcription)
                if input_text:
                    await _send(
                        WSOutboundTranscript(
                            role="user",
                            text=input_text,
                            is_final=bool(input_finished),
                        ).model_dump(mode="json")
                    )
                if input_finished:
                    ttfa_timer.mark_speech_end()

            output_transcription = getattr(event, "output_transcription", None)
            if output_transcription is not None:
                output_text, output_finished = _extract_transcription(output_transcription)
                if output_text:
                    await _send(
                        WSOutboundTranscript(
                            role="assistant",
                            text=output_text,
                            is_final=bool(output_finished),
                        ).model_dump(mode="json")
                    )

            content = getattr(event, "content", None)
            if content is not None and getattr(content, "parts", None):
                for part in content.parts:
                    inline_data = getattr(part, "inline_data", None)
                    if inline_data is not None and getattr(inline_data, "data", None):
                        ttfa_ms = ttfa_timer.mark_first_audio()
                        if ttfa_ms is not None:
                            await _send(
                                WSOutboundMetrics(ttfa_ms=ttfa_ms).model_dump(mode="json")
                            )
                        audio_b64 = base64.b64encode(inline_data.data).decode("ascii")
                        await _send(
                            WSOutboundAudioChunk(data=audio_b64).model_dump(mode="json")
                        )
                    elif getattr(part, "text", None) and output_transcription is None:
                        is_partial = bool(getattr(event, "partial", False))
                        await _send(
                            WSOutboundTranscript(
                                role="assistant",
                                text=part.text,
                                is_final=not is_partial,
                            ).model_dump(mode="json")
                        )

            if getattr(event, "turn_complete", False):
                await _send(WSOutboundTurnComplete().model_dump(mode="json"))
                if ttfa_timer.has_emitted_audio:
                    ttfa_timer.reset()
    except WebSocketDisconnect:
        logger.info(
            "WebSocket disconnected while streaming downstream events",
            extra={"shop_id": shop_id, "session_id": session_id},
        )


async def _ui_forwarder_loop(
    *,
    websocket: WebSocket,
    send_lock: asyncio.Lock,
    shop_id: str,
    session_id: str,
    ui_queue: asyncio.Queue[WSOutboundUIEvent],
) -> None:
    """Drain structured UI card events for this session and forward over WebSocket."""
    try:
        while True:
            ui_event = await ui_queue.get()
            try:
                async with send_lock:
                    await websocket.send_json(ui_event.model_dump(mode="json"))
            finally:
                ui_queue.task_done()
    except WebSocketDisconnect:
        logger.info(
            "WebSocket disconnected while forwarding UI events",
            extra={"shop_id": shop_id, "session_id": session_id},
        )


@router.websocket("/ws/voice/{shop_id}")
async def voice_websocket(
    websocket: WebSocket,
    shop_id: str,
    session_id: str | None = None,
) -> None:
    """Bidirectional Gemini Live voice-and-vision WebSocket endpoint."""
    await websocket.accept()
    resolved_session_id = session_id or f"sess_{uuid.uuid4().hex[:12]}"

    runner, session_service, app_name = _resolve_runner_and_session_service(websocket)
    existing_session = await session_service.get_session(
        app_name=app_name,
        user_id=shop_id,
        session_id=resolved_session_id,
    )
    if existing_session is None:
        await session_service.create_session(
            app_name=app_name,
            user_id=shop_id,
            session_id=resolved_session_id,
            state={"shop_id": shop_id, "session_id": resolved_session_id},
        )

    ui_queue = register_session_queue(resolved_session_id)
    live_request_queue = LiveRequestQueue()
    ttfa_timer = TTFATimer()
    run_config = _build_run_config()
    send_lock = asyncio.Lock()

    logger.info(
        "Started voice WebSocket session",
        extra={"shop_id": shop_id, "session_id": resolved_session_id, "app_name": app_name},
    )

    tasks: list[asyncio.Task[None]] = []
    with traced_span(
        "ws.voice.session",
        attributes={"shop_id": shop_id, "session_id": resolved_session_id},
    ):
        try:
            tasks = [
                asyncio.create_task(
                    _upstream_loop(
                        websocket=websocket,
                        shop_id=shop_id,
                        session_id=resolved_session_id,
                        live_request_queue=live_request_queue,
                        ttfa_timer=ttfa_timer,
                    ),
                    name=f"ws-upstream-{resolved_session_id}",
                ),
                asyncio.create_task(
                    _downstream_loop(
                        websocket=websocket,
                        send_lock=send_lock,
                        shop_id=shop_id,
                        session_id=resolved_session_id,
                        runner=runner,
                        live_request_queue=live_request_queue,
                        run_config=run_config,
                        ttfa_timer=ttfa_timer,
                    ),
                    name=f"ws-downstream-{resolved_session_id}",
                ),
                asyncio.create_task(
                    _ui_forwarder_loop(
                        websocket=websocket,
                        send_lock=send_lock,
                        shop_id=shop_id,
                        session_id=resolved_session_id,
                        ui_queue=ui_queue,
                    ),
                    name=f"ws-ui-{resolved_session_id}",
                ),
            ]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                exc = task.exception()
                if exc is not None and not isinstance(
                    exc, (asyncio.CancelledError, WebSocketDisconnect)
                ):
                    logger.error(
                        "Voice WebSocket task failed",
                        extra={
                            "shop_id": shop_id,
                            "session_id": resolved_session_id,
                            "task": task.get_name(),
                            "error": str(exc),
                        },
                        exc_info=exc,
                    )
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            live_request_queue.close()
            unregister_session_queue(resolved_session_id)
            logger.info(
                "Closed voice WebSocket session",
                extra={"shop_id": shop_id, "session_id": resolved_session_id},
            )
