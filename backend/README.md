# Parchi Backend

Voice-first inventory, khata, demand forecasting, and two-phase procurement backend for Indian kirana stores, built with Python 3.12, FastAPI, Google Agent Development Kit (`google-adk`), Gemini Live API, and Google Cloud Platform.

---

## Repository Layout

```text
Parchi-Backend/
├── app/
│   ├── main.py                  # FastAPI entrypoint, lifespan, CORS, routers
│   ├── config.py                # Pydantic BaseSettings + JSON logging
│   ├── telemetry.py             # OpenTelemetry Cloud Trace + TTFA timer
│   ├── schemas/                 # Pydantic v2 domain & WS/REST/PubSub schemas
│   ├── services/                # Firestore, BigQuery, GCS, Pub/Sub, Gmail, Sheets, Comms, Geo
│   ├── tools/                   # Clerk, Forecast, Procurement tools + session UI event bus
│   ├── agents/                  # store_manager (Live) + search/clerk/forecaster/procurement
│   └── api/                     # WS /ws/voice/{shop_id}, REST/Khata/Quotes/PubSub routes
├── scripts/
│   ├── setup_gcp.sh             # Provision APIs, Firestore (+ indexes), BQ, GCS, Pub/Sub, AR, IAM
│   ├── create_bq_views.sql      # BigQuery parchi_analytics.sales_daily + v_sku_burn_rate
│   ├── seed_demo_data.py        # Idempotent demo seeder for shop_demo_01, peer shops & quotes
│   └── test_voice_client.html   # Browser test harness (16kHz mic, 24kHz audio, barge-in, UI cards)
├── tests/                       # Unit & integration tests (pytest)
├── firestore.indexes.json       # Composite Firestore indexes for top-level supplier_quotes
├── Dockerfile                   # python:3.12-slim Cloud Run container
├── .dockerignore
├── cloudbuild.yaml              # Artifact Registry build + Cloud Run deploy w/ session affinity
├── requirements.txt
└── .env.example
```

---

## 1. Run Locally (Development & Testing)

### Prerequisites
- Python **3.12+**
- A Gemini API key (`GOOGLE_API_KEY` from Google AI Studio) **or** `gcloud auth application-default login` with Vertex AI enabled.

### Step 1: Create Virtual Environment & Install Dependencies
Run from the `backend` directory. Create and activate the virtual environment before installing dependencies or running the steps below.

**Windows Command Prompt (`cmd.exe`):**
```cmd
python -m venv .venv
.\.venv\Scripts\activate.bat
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

**Windows PowerShell:**
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

**macOS / Linux:**
```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

Keep this environment activated for Steps 2–5. In a new terminal, activate the existing environment again; you do not need to recreate it.

### Step 2: Configure Environment Variables
```bash
cp .env.example .env
```

Edit `.env` for local development:

- **Option A — Fully Local In-Memory Data + Gemini AI Studio Key (fastest for local voice testing):**
  ```dotenv
  LOCAL_DEV=true
  GOOGLE_GENAI_USE_VERTEXAI=false
  GOOGLE_API_KEY=your-gemini-api-key
  LIVE_MODEL_ID=gemini-3.8-live
  SPECIALIST_MODEL_ID=gemini-3.6-flash
  MOCK_EXTERNAL_COMMS=true
  USE_VERTEX_SESSIONS=false
  DEFAULT_SHOP_CITY=Kolkata
  ```
  `GOOGLE_GENAI_USE_VERTEXAI` must be `false` here: `.env.example` sets it to `true`, and then the API key is ignored.
  *(The deployed backend uses Vertex AI with `SPECIALIST_MODEL_ID=gemini-4-hydrogen`; see `cloudbuild.yaml`.)*

- **Option B — Local Server Connected to Live GCP (Firestore, BigQuery, GCS, Pub/Sub, Vertex AI) via `gcloud` ADC:**

  If you already deployed to Cloud Run and want to run only the backend locally against your live Google Cloud database and Vertex AI:

  1. **Install Google Cloud CLI** (if `gcloud` is not installed yet; on Ubuntu/WSL, `sudo snap install google-cloud-cli --classic`), then sign in for Application Default Credentials and set your quota project:
     ```bash
     gcloud auth application-default login
     gcloud auth application-default set-quota-project parchi-hackathon
     ```
     *(Alternative if you don't use `gcloud`: download a Service Account JSON key with Firestore, BigQuery, Storage, Pub/Sub, and Vertex AI roles and run `export GOOGLE_APPLICATION_CREDENTIALS="/path/to/key.json"` before starting Uvicorn.)*

  2. **Edit `backend/.env`** (match your Cloud Run settings; see `cloudbuild.yaml`):
     ```dotenv
     # Live GCP Project (replace with your actual project ID & bucket)
     GCP_PROJECT_ID=<your-gcp-project-id>
     GCP_REGION=asia-south1
     VERTEX_SPECIALIST_LOCATION=global

     # Vertex AI (set GOOGLE_GENAI_USE_VERTEXAI=false + GOOGLE_API_KEY=... to use AI Studio instead)
     GOOGLE_GENAI_USE_VERTEXAI=true
     GOOGLE_API_KEY=
     LIVE_MODEL_ID=gemini-3.8-live
     SPECIALIST_MODEL_ID=gemini-4-hydrogen
     NOTE_FALLBACK_MODEL_ID=gemini-3.5-flash-lite
     NOTE_READ_TIMEOUT_S=12

     # Live GCP Data Stores & Messaging
     LOCAL_DEV=false
     FIRESTORE_DATABASE=(default)
     BIGQUERY_DATASET=parchi_analytics
     GCS_BILLS_BUCKET=parchi-bills-<your-gcp-project-id>
     PUBSUB_TOPIC_EVENTS=parchi-events

     # Runtime Toggles
     MOCK_EXTERNAL_COMMS=true
     USE_VERTEX_SESSIONS=false
     DEFAULT_SHOP_CITY=Kolkata
     LOG_LEVEL=INFO
     ```
     > **Notes for live GCP local mode (`LOCAL_DEV=false`):**
     > - With `GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_API_KEY` is ignored and Gemini calls authenticate via your `gcloud` ADC credentials.
     > - Database reads/writes hit your live Firestore, BigQuery, and GCS resources.
     > - `PubSubClient` publishes events to your live Cloud Pub/Sub topic instead of the in-process local fallback.
     > - `GET /demo` returns `404` when `LOCAL_DEV=false`; use `http://localhost:8080/docs` or your frontend client instead.
     > - Ensure your Firestore composite indexes for `supplier_quotes` (in `firestore.indexes.json`) have been created via `./scripts/setup_gcp.sh`.

### Step 3: Validate the Demo Seeder Locally
```bash
python scripts/seed_demo_data.py --local
```
*(Skip this or run without `--local` if you want to seed your live GCP project directly — see Section 4.)*

### Step 4: Run the FastAPI Server
```bash
uvicorn app.main:app --host 0.0.0.0 --port 8080 --ws websockets --reload
```

Verify the server is healthy (and check Swagger UI at `http://localhost:8080/docs` or live shop endpoints):
```bash
curl http://localhost:8080/health
curl http://localhost:8080/api/v1/shops/shop_demo_01/alerts
curl http://localhost:8080/api/v1/shops/shop_demo_01/inventory
curl "http://localhost:8080/api/v1/supplier-quotes?city=Kolkata"
```

### Step 5: Run Unit & Integration Tests
```bash
pytest -v
```

---

## 2. Test Hinglish Voice & Barge-In Locally (`scripts/test_voice_client.html`)

When `LOCAL_DEV=true`, the FastAPI server automatically seeds `shop_demo_01` in memory and serves `scripts/test_voice_client.html` at `http://localhost:8080/demo`.

Open in Chrome (while Uvicorn is running on port `8080`):
```text
http://localhost:8080/demo
```

*(Alternatively, serve `scripts/` separately on port `3000` with `python3 -m http.server 3000 --directory scripts` and open `http://localhost:3000/test_voice_client.html` — browsers restrict microphone access on `file://` URLs.)*

1. Keep WebSocket Base URL as `ws://localhost:8080` and Shop ID as `shop_demo_01`.
2. Click **Connect**, then **Start Mic** (or use the text input / quick Hinglish chips).
3. Test live flows:
   - **Stock check:** *"Bhaiya mustard oil aur atta kitna bacha hai?"*
   - **Barge-in test:** Interrupt Parchi mid-sentence to verify `{"type": "interrupted"}` immediately flushes the 24 kHz audio playback queue.
   - **Two-phase procurement:** *"15 litre tel aur 20 kilo cheeni order kar do"* -> verify `ORDER_DRAFT_CREATED` card + savings appear, then say *"Haan, bhej do"* or tap **Confirm Order**.
   - **Telemetry:** Watch the live `TTFA: <ms>` badge and transcript log.

---

## 3. Provision Google Cloud Resources (`scripts/setup_gcp.sh`)

Ensure `gcloud` and `bq` are installed and authenticated (`gcloud auth login`), then run:

```bash
export GCP_PROJECT_ID="your-gcp-project-id"
export GCP_REGION="asia-south1"

chmod +x scripts/setup_gcp.sh
./scripts/setup_gcp.sh
```

This idempotently enables required GCP APIs (`aiplatform`, `run`, `firestore`, `bigquery`, `pubsub`, `storage`, `secretmanager`, `cloudtrace`, `sheets`, `gmail`, `artifactregistry`, `cloudbuild`), creates the Firestore Native database, creates BigQuery `parchi_analytics.sales_daily` and `v_sku_burn_rate`, provisions the GCS bucket, Pub/Sub topic/subscription, Artifact Registry repo (`parchi-repo`), service account IAM roles, and Secret Manager placeholders.

### Populate Secret Manager Secrets (Before Deploying)
Add secret versions for the Secret Manager placeholders created by `setup_gcp.sh`:

```bash
# If using AI Studio fallback key (otherwise leave empty placeholder)
printf '%s' "your-gemini-api-key" | gcloud secrets versions add parchi-google-api-key \
  --data-file=- --project="${GCP_PROJECT_ID}"

# Gmail OAuth / Service Account JSON for real supplier PO emails
gcloud secrets versions add parchi-gmail-credentials \
  --data-file=/path/to/gmail-credentials.json --project="${GCP_PROJECT_ID}"
```

Grant the Cloud Run / Cloud Build service account permission to deploy if needed, and verify `parchi-backend-sa@${GCP_PROJECT_ID}.iam.gserviceaccount.com` has `roles/secretmanager.secretAccessor` (already bound by `setup_gcp.sh`).

---

## 4. Seed Demo Data into Firestore & BigQuery (`scripts/seed_demo_data.py`)

With `LOCAL_DEV=false` (or GCP env vars exported) and ADC configured:

```bash
export GCP_PROJECT_ID="your-gcp-project-id"
export DEMO_SUPPLIER_EMAIL="your-demo-inbox@example.com"
export LOCAL_DEV="false"

python scripts/seed_demo_data.py --shop-id shop_demo_01
```

Optional flags:
- `--local`: Dry-run against the in-memory store without touching GCP.
- `--skip-bq`: Seed Firestore collections (`inventory`, `khata`, `invoices`, `shops`, `supplier_quotes`) without reloading 30 days of BigQuery `sales_daily` rows.

---

## 5. Deploy to Cloud Run (`gcloud builds submit`)

Build the container image from `Dockerfile`, push to Artifact Registry (`${REGION}-docker.pkg.dev/${PROJECT_ID}/parchi-repo/parchi-backend`), and deploy to Cloud Run with `--session-affinity`, `--min-instances=1`, `--max-instances=5`, `--timeout=3600`, `--memory=2Gi`, `--cpu=2`, and Secret Manager bindings:

```bash
gcloud builds submit \
  --project="${GCP_PROJECT_ID}" \
  --config=cloudbuild.yaml \
  --substitutions=_REGION=asia-south1,_DEMO_SUPPLIER_EMAIL=your-demo-inbox@example.com \
  .
```

Once deployed, fetch your Cloud Run service URL and test `/health` and `wss://<cloud-run-host>/ws/voice/shop_demo_01`:

```bash
SERVICE_URL=$(gcloud run services describe parchi-backend \
  --project="${GCP_PROJECT_ID}" \
  --region=asia-south1 \
  --format='value(status.url)')

curl "${SERVICE_URL}/health"
```
