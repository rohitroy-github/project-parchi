"""OpenTelemetry Cloud Trace setup and Time-To-First-Audio (TTFA) latency timer."""

from __future__ import annotations

import time
from contextlib import contextmanager
from typing import Any, Iterator

from app.config import Settings, get_logger, get_settings

logger = get_logger(__name__)

try:
    from opentelemetry import trace
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    _OTEL_AVAILABLE = True
except ImportError:  # pragma: no cover - optional in minimal test envs
    trace = None  # type: ignore[assignment]
    _OTEL_AVAILABLE = False

_TELEMETRY_INITIALIZED = False


class _NoOpSpan:
    """Fallback span used when OpenTelemetry is unavailable."""

    def set_attribute(self, key: str, value: Any) -> None:
        return None

    def record_exception(self, exc: BaseException) -> None:
        return None


class _NoOpTracer:
    """Fallback tracer used when OpenTelemetry is unavailable."""

    @contextmanager
    def start_as_current_span(self, name: str, **kwargs: Any) -> Iterator[_NoOpSpan]:
        yield _NoOpSpan()


def setup_telemetry(app: Any | None = None, settings: Settings | None = None) -> None:
    """Initialize OpenTelemetry tracing with Cloud Trace exporter in GCP mode."""
    global _TELEMETRY_INITIALIZED
    cfg = settings or get_settings()

    if not _OTEL_AVAILABLE:
        logger.warning("OpenTelemetry packages unavailable; tracing disabled")
        return

    if not _TELEMETRY_INITIALIZED:
        resource = Resource.create(
            {
                "service.name": "parchi-backend",
                "cloud.region": cfg.GCP_REGION,
            }
        )
        provider = TracerProvider(resource=resource)

        if not cfg.LOCAL_DEV:
            try:
                from opentelemetry.exporter.cloud_trace import CloudTraceSpanExporter

                exporter = CloudTraceSpanExporter(project_id=cfg.GCP_PROJECT_ID)
                provider.add_span_processor(BatchSpanProcessor(exporter))
                logger.info(
                    "Cloud Trace exporter configured",
                    extra={"gcp_project_id": cfg.GCP_PROJECT_ID},
                )
            except Exception as exc:  # pragma: no cover - depends on GCP ADC
                logger.warning(
                    "Cloud Trace exporter init failed; continuing with local tracer",
                    extra={"error": str(exc)},
                )

        trace.set_tracer_provider(provider)
        _TELEMETRY_INITIALIZED = True

    if app is not None:
        try:
            from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor

            FastAPIInstrumentor.instrument_app(app)
        except Exception as exc:  # pragma: no cover
            logger.debug("FastAPI OpenTelemetry instrumentation skipped", extra={"error": str(exc)})


def get_tracer(name: str = "parchi") -> Any:
    """Return an OpenTelemetry tracer or a safe no-op fallback."""
    if _OTEL_AVAILABLE and trace is not None:
        return trace.get_tracer(name)
    return _NoOpTracer()


@contextmanager
def traced_span(
    name: str,
    attributes: dict[str, Any] | None = None,
    tracer_name: str = "parchi",
) -> Iterator[Any]:
    """Context manager wrapping an OpenTelemetry span with optional attributes."""
    tracer = get_tracer(tracer_name)
    with tracer.start_as_current_span(name) as span:
        if attributes and hasattr(span, "set_attribute"):
            for key, value in attributes.items():
                if value is not None:
                    span.set_attribute(key, value)
        yield span


class TTFATimer:
    """Measures Time-To-First-Audio (ms) per conversational turn."""

    def __init__(self) -> None:
        self._speech_end_ns: int | None = None
        self._first_audio_emitted: bool = False

    def mark_speech_end(self) -> None:
        """Record monotonic timestamp when user turn/transcription completes."""
        self._speech_end_ns = time.perf_counter_ns()
        self._first_audio_emitted = False

    def mark_first_audio(self) -> int | None:
        """Return TTFA in ms on the first outbound audio chunk for the active turn."""
        if self._speech_end_ns is None or self._first_audio_emitted:
            return None
        elapsed_ms = max(0, int((time.perf_counter_ns() - self._speech_end_ns) / 1_000_000))
        self._first_audio_emitted = True
        return elapsed_ms

    @property
    def has_emitted_audio(self) -> bool:
        """Return whether first audio has been emitted for the active turn."""
        return self._first_audio_emitted

    def reset(self) -> None:
        """Reset timer state between turns or interruptions."""
        self._speech_end_ns = None
        self._first_audio_emitted = False
