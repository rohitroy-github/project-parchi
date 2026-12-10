# Parchi Backend — Complete Implementation Specification

## 1. Repository File Tree
Build the following exact directory layout inside `backend/`:

backend/
├── app/
│   ├── __init__.py
│   ├── main.py                      # FastAPI entrypoint, lifespan, CORS, routers
│   ├── config.py                    # Pydantic BaseSettings loading all env vars
│   ├── telemetry.py                 # OpenTelemetry Cloud Trace setup + TTFA timer
│   ├── schemas/
│   │   ├── __init__.py
│   │   ├── domain.py                # SKU, KhataEntry, Invoice, Quote, OrderDraft, Alert
│   │   └── protocol.py              # WS inbound/outbound message & REST request/response models
│   ├── services/
│   │   ├── __init__.py
│   │   ├── firestore_client.py      # Async/sync Firestore repo + transactions + Hinglish alias matcher
│   │   ├── bigquery_client.py       # BigQuery velocity view queries + row streaming
│   │   ├── storage_client.py        # GCS upload for supplier bill images
│   │   ├── pubsub_client.py         # Pub/Sub publisher + local async fallback
│   │   ├── gmail_client.py          # Gmail API PO sender (OAuth/service account)
│   │   ├── sheets_client.py         # Google Sheets API ledger/order row appender
│   │   └── comms_adapter.py         # WhatsApp Cloud API / Twilio / Mock dispatcher
│   ├── tools/
│   │   ├── __init__.py
│   │   ├── clerk_tools.py           # Stock, khata, stock lookup, bill OCR tools
│   │   ├── forecast_tools.py        # BigQuery burn rate + festival/weather combiner
│   │   └── procurement_tools.py     # Quote comparator + 2-phase stage/execute tools
│   ├── agents/
│   │   ├── __init__.py
│   │   ├── search_agent.py          # Dedicated Google Search grounding sub-agent (AgentTool)
│   │   ├── clerk_agent.py           # Stock & Khata Clerk ADK agent
│   │   ├── forecaster_agent.py      # Demand Forecaster ADK agent
│   │   ├── procurement_agent.py     # Procurement Manager ADK agent
│   │   └── store_manager.py         # Root Gemini Live API ADK orchestrator
│   └── api/
│       ├── __init__.py
│       ├── ws_voice.py              # WS /ws/voice/{shop_id} (4-phase ADK Bidi bridge)
│       ├── rest_routes.py           # Alerts, confirm/cancel draft, fallback bill scan, health
│       └── pubsub_routes.py         # POST /internal/pubsub/events (Sheets + BQ async worker)
├── scripts/
│   ├── setup_gcp.sh                 # gcloud commands for APIs, Firestore, BQ, GCS, Pub/Sub, Secrets
│   ├── create_bq_views.sql          # BigQuery dataset, sales_daily table, v_sku_burn_rate view
│   └── seed_demo_data.py            # Idempotent seeder for demo shop (`shop_demo_01`)
├── tests/
│   ├── conftest.py
│   ├── test_alias_matching.py       # Hinglish SKU resolution tests
│   ├── test_procurement_guardrail.py# 2-phase commit, savings math, double-"haan" idempotency
│   ├── test_bill_ocr_schema.py      # Structured JSON parsing tests
│   └── test_rest_api.py             # FastAPI TestClient route tests
├── Dockerfile
├── cloudbuild.yaml
├── requirements.txt
└── .env.example

---

## 2. Configuration & Environment Variables (`app/config.py` & `.env.example`)
Define a `Settings(BaseSettings)` class with:
- `GCP_PROJECT_ID: str`
- `GCP_REGION: str = "asia-south1"` (or `us-central1` if Vertex AI Live model requires it)
- `GOOGLE_GENAI_USE_VERTEXAI: bool = True`
- `GOOGLE_API_KEY: str | None = None` (used only when `GOOGLE_GENAI_USE_VERTEXAI=False`)
- `LIVE_MODEL_ID: str = "gemini-4-live"`
- `SPECIALIST_MODEL_ID: str = "gemini-4-hydrogen"`
- `FIRESTORE_DATABASE: str = "(default)"`
- `BIGQUERY_DATASET: str = "parchi_analytics"`
- `GCS_BILLS_BUCKET: str`
- `PUBSUB_TOPIC_EVENTS: str = "parchi-events"`
- `GOOGLE_SHEET_ID: str | None = None`
- `GMAIL_SENDER_EMAIL: str | None = None`
- `GMAIL_CREDENTIALS_JSON: str | None = None`
- `DEMO_SUPPLIER_EMAIL: str` (test inbox that receives real PO emails during demo)
- `MOCK_EXTERNAL_COMMS: bool = True` (mocks WhatsApp/Voice call while returning realistic SIDs)
- `USE_VERTEX_SESSIONS: bool = False` (switch between `InMemorySessionService` locally and `VertexAiSessionService` in GCP)
- `AGENT_ENGINE_ID: str | None = None`
- `LOCAL_DEV: bool = False`
- `DEFAULT_SHOP_CITY: str = "Kolkata"`

---

## 3. Data Layer Contracts

### 3.1 Cloud Firestore Collections (`shops/{shop_id}/...` and Top-Level Collections)
- Top-level `users/{uid}`:
  - `uid`, `role` ("shopkeeper" | "vendor"), `is_vendor` (bool), `has_shop` (bool), `vendor_id`, `shop_id` (str | None), `city`, `normalized_city`, `latitude`, `longitude`, `geopoint`, `geohash`, `shopkeeper_name`, `shop_name`, `phone`, `email`, `gst_no`, `preferred_language`, `voice_rate`.
- Top-level `vendors/{vendor_id}`:
  - `vendor_id`, `user_id` (str | None), `shop_id` (str | None — null for independent vendors), `vendor_type` ("shopkeeper" | "independent"), `vendor_name`, `owner_name`, `phone`, `email`, `city`, `normalized_city`, `latitude`, `longitude`, `geopoint`, `geohash`, `preferred_channel`, `contact_target`, `active`.
- Top-level `supplier_quotes/{quote_id}` (and identically synced `shops/{shop_id}/resale_quotes/{quote_id}` for shop-created quotes):
  - `quote_id` (shared ID across both collections), `shop_id` (str | None), `owner_id` (str | None), `vendor_id`, `supplier_id`, `supplier_name`, `source_type` ("shop_resale" | "independent_vendor"), `article_id` (and `sku_id`), `item`, `qty`, `unit`, `price` (and `unit_price_inr`), `supplier_price`, `note`, `status` ("active" | "sold" | "inactive" | "expired"), `city`, `normalized_city`, `latitude`, `longitude`, `geopoint` (GeoPoint), `geohash`, `preferred_channel`, `contact_target`, `delivery_eta_days`, `credit_days`, `valid_date`, `seller`, `created_at`, `updated_at`.
  - Composite indexes defined in `firestore.indexes.json` on `normalized_city`/`city`/`geohash` + `status`, `article_id`, `price`.
- `shops/{shop_id}/inventory/{sku_id}`:
  - `sku_id` (str), `name` (str), `aliases` (list[str], lowercase Hinglish/English/Hindi transliterations), `unit` ("kg" | "L" | "packet" | "piece"), `pack_size` (float), `current_qty` (float), `reorder_threshold` (float), `avg_daily_burn` (float), `days_left` (float), `last_cost_price` (float), `last_supplier_id` (str), `last_supplier_name` (str), `updated_at` (datetime)
- `shops/{shop_id}/khata/{user_id}`:
  - `user_id` (str), `user_name` (str), `aliases` (list[str]), `phone` (str), `party_type` ("customer" | "shopkeeper" | "vendor"), `shop_id` (str | None), `vendor_id` (str | None), `balance_due_inr` (float), `updated_at` (datetime)
  - Subcollection `entries/{entry_id}` (`shops/{shop_id}/khata/{user_id}/entries/{entry_id}`): `entry_id` (str), `user_id` (str), `amount_inr` (float), `entry_type` ("credit" | "payment"), `note` (str), `created_at` (datetime)
- `shops/{shop_id}/invoices/{invoice_id}`:
  - `invoice_id` (str), `supplier_id` (str), `supplier_name` (str), `invoice_date` (ISO date str), `gcs_image_uri` (str | None), `items` (list[{`sku_id`, `sku_name`, `qty`, `unit`, `unit_price_inr`}]), `total_inr` (float), `created_at` (datetime)
- `shops/{shop_id}/resale_quotes/{quote_id}`:
  - Exact identical copy of shop-created entries in top-level `supplier_quotes/{quote_id}` (created, updated, and deleted atomically with shared `quote_id`).
- `pending_confirmations/{draft_id}`:
  - `draft_id` (str), `shop_id` (str), `status` ("AWAITING_CONFIRMATION" | "CONFIRMED" | "CANCELLED" | "EXPIRED"), `orders` (list[{`supplier_id`, `supplier_name`, `channel`, `contact_target`, `items`: list[{`sku_id`, `sku_name`, `qty`, `unit`, `unit_price_inr`, `last_price_inr`, `last_supplier_name`, `line_total_inr`, `line_savings_inr`}], `subtotal_inr`, `delivery_eta_text`}]), `total_inr` (float), `total_savings_inr` (float), `created_at` (datetime), `expires_at` (datetime)
- `orders/{order_id}`:
  - `order_id` (str), `draft_id` (str, unique idempotency key), `supplier_id` (str), `supplier_name` (str), `items` (list), `total_inr` (float), `savings_inr` (float), `dispatch_channel` (str), `dispatch_status` ("DISPATCHED" | "MOCK_DISPATCHED" | "FAILED"), `external_ref` (str), `created_at` (datetime)

### 3.2 BigQuery (`scripts/create_bq_views.sql`)
- Dataset: `parchi_analytics`
- Table `sales_daily`:
  - `shop_id STRING`, `sale_date DATE`, `sku_id STRING`, `sku_name STRING`, `qty_sold FLOAT64`, `revenue_inr FLOAT64`
- View `v_sku_burn_rate`:
  - Computes `avg_7d_burn`, `avg_30d_burn`, `acceleration_ratio = SAFE_DIVIDE(avg_7d_burn, avg_30d_burn)` grouped by `shop_id, sku_id, sku_name`.

### 3.3 Mandatory Demo Seed Data (`scripts/seed_demo_data.py`)
Must seed `shop_id = "shop_demo_01"` idempotently with 25–30 Indian kirana SKUs + 30 days of BigQuery sales. Must include these exact records to match the demo script:
1. `atta_5kg` ("Aashirvaad Atta 5 kg", aliases: `["atta", "aata", "5kg atta", "aashirvaad atta"]`): `current_qty = 6`, `unit = "packet"`, `avg_daily_burn = 2.0`, `days_left = 3.0`, `reorder_threshold = 8`.
2. `mustard_oil_1l` ("Fortune Mustard Oil 1L", aliases: `["tel", "oil", "sarson tel", "mustard oil", "sarso tel"]`): `current_qty = 7`, `unit = "L"`, `avg_daily_burn = 2.5`, `days_left = 2.8`, `last_cost_price = 148.0`, `last_supplier_name = "Gupta Traders"`.
   - Past invoice: Gupta Traders, `unit_price_inr = 148.0`.
   - Today's quotes: Gupta Traders (`147.0`, channel: `"call"`), **Sharma Wholesale** (`141.0`, delivery_eta_days: `1`, channel: `"whatsapp"`).
   - Expected savings on 15 L: `(148 - 141) * 15 = 105.0 INR`, total `2115.0 INR`.
3. `cheeni_1kg` ("Sugar / Cheeni", aliases: `["cheeni", "chini", "sugar", "shakkar"]`): `current_qty = 18`, `unit = "kg"`, `avg_daily_burn = 4.0`, `last_cost_price = 44.0`, `last_supplier_name = "Gupta Traders"`.
   - Today's quotes: **Gupta Traders** (`42.0`, delivery_eta_days: `1`, channel: `"call"`), Sharma Wholesale (`45.0`, channel: `"whatsapp"`).
4. `chana_dal_1kg` ("Chana Dal 1 kg", aliases: `["chana dal", "dal"]`): `current_qty = 14`, `unit = "kg"`, `avg_daily_burn = 2.0`, `days_left = 7.0`.
5. Khata customer: `sharma_ji` ("Sharma ji", aliases: `["sharma", "sharma ji"]`), `balance_due_inr = 450.0`.

---

## 4. Multi-Agent ADK Architecture (`app/agents/`)

### 4.1 Event Bus for Live UI Cards
Create a per-session `asyncio.Queue` (stored in a session registry keyed by `session_id` or passed via ADK `ToolContext.state`) so tools can push real-time UI events (`ORDER_DRAFT_CREATED`, `ORDER_DISPATCHED`, `STOCK_UPDATED`, `BILL_SCANNED`) directly onto the active WebSocket while returning concise structured dicts to the LLM.

### 4.2 Root Agent: `store_manager.py`
- Uses `LIVE_MODEL_ID` (`gemini-4-live`).
- Equipped with 3 wrapped specialist `AgentTool`s (or thin async function tools calling the specialist agents/tools directly for minimal latency—prefer direct async tool functions for deterministic Clerk & Procurement actions and `AgentTool` for `forecaster_agent` + `search_agent` so round-trip voice latency stays under 1s).
- **System Instruction:**
  - Persona: Parchi, a sharp, warm Indian store manager speaking concise natural Hindi/Hinglish (1–2 short spoken sentences per turn).
  - Self-corrections: If the shopkeeper corrects a quantity mid-sentence ("10 litre... nahi, 15 litre"), pass only the corrected quantity (`15`).
  - Citations: Always state the supplier name and prior invoice price returned by tools.
  - Guardrail: After staging an order, read back supplier names, quantities, total price, and savings, then ask for a spoken "haan". Never call `execute_confirmed_order` until the user explicitly confirms ("haan", "theek hai bhej do", "kar do").

### 4.3 Specialist 1: `clerk_agent.py` & `clerk_tools.py`
- `get_stock_status(shop_id: str, item_query: str) -> dict`
  - Fuzzy matches `item_query` against SKU `name` and `aliases` (use `rapidfuzz` or token + normalized Levenshtein matching). Returns `current_qty`, `unit`, `days_left`, `alert_level`.
- `update_stock(shop_id: str, item_query: str, qty_delta: float, reason: str) -> dict`
  - Transactional Firestore update (`qty_delta` negative for sales, positive for restock). Recomputes `days_left`, publishes `inventory.updated` to Pub/Sub, emits `STOCK_UPDATED` UI event.
- `record_khata_entry(shop_id: str, user_name: str, amount_inr: float, entry_type: str, note: str = "") -> dict`
  - Transactional update to counterparty balance (`shops/{shop_id}/khata/{user_id}`) + subcollection entry (`shops/{shop_id}/khata/{user_id}/entries/{entry_id}`). Publishes `khata.updated` to Pub/Sub.
- `scan_supplier_bill(shop_id: str, image_b64: str) -> dict`
  - Uploads JPEG to GCS `gs://{GCS_BILLS_BUCKET}/{shop_id}/{invoice_id}.jpg`.
  - Calls `google.genai.Client` with `SPECIALIST_MODEL_ID` and Pydantic `response_schema=ParsedBillSchema` to extract `supplier_name`, `invoice_date`, and line items (`sku_query`, `qty`, `unit`, `unit_price_inr`).
  - Saves `invoices/{invoice_id}` in Firestore, updates matching SKU quantities & `last_cost_price`, emits `BILL_SCANNED` UI event.

### 4.4 Specialist 2: `forecaster_agent.py`, `search_agent.py` & `forecast_tools.py`
- `search_agent.py`: Dedicated `LlmAgent` with `model=SPECIALIST_MODEL_ID` and `tools=[google_search]`, wrapped in `AgentTool(agent=search_agent)`.
- `forecast_tools.py`:
  - `get_stockout_risks(shop_id: str, horizon_days: int = 5) -> dict`: Queries Firestore `inventory` + BigQuery `v_sku_burn_rate`, flags SKUs where `days_left <= horizon_days`.
- `forecaster_agent.py`: Combines `get_stockout_risks` with `search_agent` (checks upcoming Indian festivals / local weather spikes in `DEFAULT_SHOP_CITY` over the next 7 days), applies a transparent demand uplift note (e.g., festival week), and returns prioritized alerts.

### 4.5 Specialist 3: `procurement_agent.py` & `procurement_tools.py`
- `stage_best_price_order(shop_id: str, session_id: str, items: list[dict]) -> dict`:
  - Input items: `[{"item_query": "cheeni", "qty": 20}, {"item_query": "tel", "qty": 15}]`.
  - Resolves SKUs, loads latest `invoices` cost price + today's `supplier_quotes`.
  - Picks optimal supplier per SKU (lowest `unit_price_inr`, tie-break by fastest `delivery_eta_days`, then best `credit_days`).
  - Groups line items by supplier, computes exact `line_savings_inr = max(0, (last_price - quote_price) * qty)` and `total_savings_inr`.
  - Writes `pending_confirmations/{draft_id}` (`status="AWAITING_CONFIRMATION"`, `expires_at=now+5min`).
  - Emits `ORDER_DRAFT_CREATED` over WebSocket (populates Screen 2 with supplier breakdown + savings badge).
  - Returns `draft_id`, supplier summaries, invoice citations, and `total_savings_inr`.
- `execute_confirmed_order(shop_id: str, draft_id: str, confirmation_source: str = "voice") -> dict`:
  - Inside a Firestore transaction: verifies draft exists, is not expired, and `status == "AWAITING_CONFIRMATION"`; sets `status = "CONFIRMED"`. If already `CONFIRMED`, returns idempotent success without re-sending.
  - Dispatches each supplier order:
    - Always sends real PO email via `gmail_client.py` (to `DEMO_SUPPLIER_EMAIL` when `LOCAL_DEV` or demo mode is on) for Gmail-channel orders or as audit copy.
    - Calls `comms_adapter.py` for WhatsApp/call orders (respects `MOCK_EXTERNAL_COMMS`).
  - Writes `orders/{order_id}`, publishes `order.confirmed` to Pub/Sub (triggers Google Sheets append), emits `ORDER_DISPATCHED` UI event.
- `cancel_order_draft(shop_id: str, draft_id: str) -> dict`:
  - Transitions draft to `CANCELLED`.

---

## 5. WebSocket & REST API Contracts (`app/api/`)

### 5.1 WebSocket: `WS /ws/voice/{shop_id}?session_id={optional}`
Implement the 4-phase ADK Bidi-streaming lifecycle:
1. Initialize shared `Runner` + `SessionService` once during FastAPI `lifespan`.
2. On WS connect, create/resume session, build `RunConfig`:
   - `streaming_mode=StreamingMode.BIDI`
   - `response_modalities=["AUDIO"]`
   - `input_audio_transcription=types.AudioTranscriptionConfig()`
   - `output_audio_transcription=types.AudioTranscriptionConfig()`
   - `session_resumption=types.SessionResumptionConfig()`
   - `realtime_input_config` with tuned automatic activity detection (`silence_duration_ms=400`, `prefix_padding_ms=150`) for noisy shops.
3. Run 3 concurrent asyncio tasks (`TaskGroup` or `asyncio.gather` with clean cancellation):
   - **Upstream:** Reads JSON frames from client:
     - `{"type": "audio_chunk", "data": "<b64_pcm_16khz>"}` -> `live_request_queue.send_realtime(types.Blob(data=..., mime_type="audio/pcm;rate=16000"))`
     - `{"type": "video_frame", "data": "<b64_jpeg>"}` -> `live_request_queue.send_realtime(types.Blob(data=..., mime_type="image/jpeg"))`
     - `{"type": "text_input", "text": "..."}` -> `live_request_queue.send_content(types.Content(role="user", parts=[types.Part(text=...)]))`
   - **Downstream (ADK `runner.run_live`):** Streams back to client:
     - `{"type": "audio_chunk", "data": "<b64_pcm_24khz>"}`
     - `{"type": "transcript", "role": "user"|"assistant", "text": "...", "is_final": bool}`
     - `{"type": "interrupted"}` (when `event.interrupted` is True so React Native immediately flushes playback buffer)
     - `{"type": "turn_complete"}`
     - `{"type": "metrics", "ttfa_ms": int}` (measured from user speech-end / input-transcription complete to first outbound audio chunk)
   - **UI Event Forwarder:** Drains the session's UI event queue and sends:
     - `{"type": "ui_event", "event": "ORDER_DRAFT_CREATED"|"ORDER_DISPATCHED"|"STOCK_UPDATED"|"BILL_SCANNED", "payload": {...}}`
4. On disconnect (`finally`): call `live_request_queue.close()` and clean up the session UI queue.

### 5.2 REST Endpoints (`app/api/rest_routes.py`)
- `GET /health` -> `{"status": "ok", "live_model": ..., "specialist_model": ...}`
- `GET /api/v1/shops/{shop_id}/alerts` -> Returns festival banner + sorted SKU list (`sku_id`, `name`, `current_qty`, `reorder_threshold`, `days_left`, `fill_ratio`, `severity`) for Screen 3.
- `GET /api/v1/shops/{shop_id}/inventory` -> Full SKU list for debugging/UI.
- `POST /api/v1/shops/{shop_id}/orders/{draft_id}/confirm` -> Calls `execute_confirmed_order(..., confirmation_source="tap")`.
- `POST /api/v1/shops/{shop_id}/orders/{draft_id}/cancel` -> Calls `cancel_order_draft(...)`.
- `POST /api/v1/shops/{shop_id}/bills/scan` -> Accepts multipart file or `{image_b64}` and runs `scan_supplier_bill(...)`.

### 5.3 Internal Pub/Sub Worker (`app/api/pubsub_routes.py`)
- `POST /internal/pubsub/events` -> Decodes Cloud Pub/Sub push envelope (Base64 `message.data`), dispatches:
  - `inventory.updated` -> Appends row to Google Sheet `StockLog` + inserts sale row into BigQuery `sales_daily` if `qty_delta < 0`.
  - `order.confirmed` -> Appends PO row to Google Sheet `Orders`.
  - `khata.updated` -> Appends row to Google Sheet `Khata`.

---

## 6. Deployment & GCP Provisioning
- `Dockerfile`: `python:3.12-slim`, installs `requirements.txt`, exposes `8080`, runs `uvicorn app.main:app --host 0.0.0.0 --port 8080 --ws websockets`.
- `cloudbuild.yaml`: Builds image, pushes to Artifact Registry (`parchi-repo/parchi-backend`), deploys to Cloud Run with `--session-affinity --min-instances=1 --max-instances=5 --timeout=3600 --memory=2Gi --cpu=2`.
- `scripts/setup_gcp.sh`: Parameterized bash script that enables APIs (`aiplatform.googleapis.com`, `run.googleapis.com`, `firestore.googleapis.com`, `bigquery.googleapis.com`, `pubsub.googleapis.com`, `storage.googleapis.com`, `secretmanager.googleapis.com`, `cloudtrace.googleapis.com`, `sheets.googleapis.com`, `gmail.googleapis.com`), creates resources, and binds IAM roles cleanly.