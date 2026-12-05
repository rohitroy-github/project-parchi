# Parchi Backend — Engineering & Architecture Rules

## Project Context
Parchi is a voice-first inventory, khata, forecasting, and procurement backend for Indian small retail shopkeepers (kirana stores), built with Python 3.12, FastAPI, Google Agent Development Kit (`google-adk`), Gemini Live API, and Google Cloud Platform.

## Mandatory Stack & SDK Rules
- **Framework:** Python 3.12, FastAPI, Uvicorn, Pydantic v2, `google-adk`, `google-genai`.
- **Google Cloud Services Only (except optional WhatsApp adapter):**
  - Vertex AI / Gemini Live API for voice + camera streaming
  - Cloud Firestore (Native Mode) for live operational state
  - BigQuery for 30-day sales history and burn-rate SQL views
  - Cloud Storage (GCS) for supplier bill snapshots
  - Cloud Pub/Sub for async Google Sheets sync and BigQuery ingestion
  - Cloud Run for container hosting (`--session-affinity`, `--min-instances=1`)
  - Secret Manager for API keys / OAuth tokens
  - Cloud Trace + OpenTelemetry for agent/tool spans and latency tracking
  - Google Sheets API & Gmail API for shopkeeper ledger sync and supplier POs
- **Model IDs Must Be Environment Variables:** Never hardcode model strings inside agent files. Read from `app/config.py`:
  - `LIVE_MODEL_ID` (default: `gemini-4-live`, fallback: `gemini-3.8-live` or `gemini-2.5-flash-native-audio-preview-12-2025` depending on regional Vertex AI / AI Studio availability)
  - `SPECIALIST_MODEL_ID` (default: `gemini-4-hydrogen`, fallback: `gemini-3.8-flash`)
- **Exact ADK Imports:**
  - `from google.adk.agents import Agent, LlmAgent, LiveRequestQueue`
  - `from google.adk.agents.run_config import RunConfig, StreamingMode`
  - `from google.adk.runners import Runner`
  - `from google.adk.tools.agent_tool import AgentTool`
  - `from google.adk.tools.google_search_tool import google_search`
  - `from google.genai import types`

## Non-Negotiable Architectural Invariants
1. **Single Live Audio Stream:** Only the root `store_manager` agent runs on `runner.run_live()` with `StreamingMode.BIDI`. Wrap the 3 specialist agents (`clerk_agent`, `forecaster_agent`, `procurement_agent`) as `AgentTool` instances (or async tool functions) so the live audio stream does not drop during specialist calls.
2. **Google Search Tool Isolation:** Wrap `google_search` in its own dedicated search sub-agent via `AgentTool` (or `GoogleSearchAgentTool`) rather than mixing built-in `google_search` directly with custom function tools on the same agent.
3. **Deterministic Two-Phase Order Guardrail:** Procurement orders MUST NEVER be dispatched in a single step. `stage_best_price_order` creates a `pending_confirmations/{draft_id}` document with `status="AWAITING_CONFIRMATION"` and emits a WebSocket `ORDER_DRAFT_CREATED` UI event. `execute_confirmed_order` MUST atomically transition that status to `CONFIRMED` inside a Firestore transaction before calling Gmail/WhatsApp.
4. **Latency Protection:** Never run Google Sheets API or BigQuery streaming inserts synchronously inside a voice tool call. Publish an event to Cloud Pub/Sub (with an in-process async fallback when `LOCAL_DEV=true`) and return immediately to the Live API.
5. **Demo Toggle:** Support `MOCK_EXTERNAL_COMMS=true|false` for WhatsApp/phone calls so demos remain reliable while Gmail API and Firestore run live.
6. **Code Quality:** Use async functions for I/O where supported, strict Pydantic schemas for all tool returns and API payloads, structured JSON logging, and unit tests in `tests/` for every tool and guardrail.