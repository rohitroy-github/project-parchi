# Local setup and development

This guide covers running Parchi with the deployed backend, a local backend,
or frontend-only mocks. It also retains Android builds, Google Cloud deployment,
tests, and troubleshooting for contributors.

For project information, features, architecture, and the technology stack, see
the [project README](README.md).

## Contents

- [Prerequisites](#prerequisites)
- [Quick start: use the deployed backend](#quick-start-use-the-deployed-backend)
- [Run your own backend locally](#run-your-own-backend-locally)
- [Connect a local backend to Google Cloud](#connect-a-local-backend-to-google-cloud)
- [Voice, camera, and demo walkthrough](#voice-camera-and-demo-walkthrough)
- [Build an Android APK](#build-an-android-apk)
- [Provision and deploy on Google Cloud](#provision-and-deploy-on-google-cloud)
- [Tests and development checks](#tests-and-development-checks)
- [Troubleshooting](#troubleshooting)

## Prerequisites

| What you want to run | Requirements |
|---|---|
| Frontend with the deployed backend | Git, Node.js LTS, npm, and a browser or supported Expo client |
| Your own backend | Python 3.12 (the container runtime), a virtual environment, and Gemini API access |
| Google Cloud data services or deployment | A Google Cloud project with billing, Google Cloud CLI (`gcloud` and `bq`), and suitable permissions |
| Cloud-built Android APK | An Expo account and access to the configured EAS project |

The frontend uses Expo SDK 58, React Native 0.88, React, and TypeScript. Backend
dependencies include FastAPI, Pydantic, Google ADK, and the Google GenAI SDK.
Exact dependencies are in [package.json](frontend/package.json) and
[requirements.txt](backend/requirements.txt).

## Quick start: use the deployed backend

No local Python server or personal Gemini key is needed for this option.

```sh
git clone https://github.com/rohitroy-github/project-parchi.git
cd project-parchi
cd frontend
npm install
```

Create `frontend/.env.local` with:

```dotenv
EXPO_PUBLIC_BACKEND_URL=https://parchi-backend-159267658275.asia-south1.run.app
```

Then, from `frontend`:

```sh
npx expo start
```

Press **w** to open the web app. For basic mobile flows, select the Expo Go launch
target and scan its QR code. Full native voice requires a development or preview
build; see [platform support](#platform-support).

Sign up or log in to start using your shop. Restart Expo after changing environment
variables.

### Frontend-only demo mode

Leave `EXPO_PUBLIC_BACKEND_URL` unset or empty and restart Expo to use the in-app
mock backend. Accounts, stock, orders, and nearby samples are demo data; they do
not reach the deployed database.

The example frontend environment file contains a placeholder backend URL. Replace
it with a real URL rather than using the placeholder unchanged.

## Run your own backend locally

Use two terminals: one for FastAPI and one for Expo. All backend commands in this
section run from `backend`.

### 1. Create a virtual environment

From the repository root, enter `backend`:

```sh
cd backend
```

**Windows PowerShell** (activation is not required):

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
```

For the remaining backend steps, replace `python` with
`.\.venv\Scripts\python.exe` when using this PowerShell setup. This also avoids
PowerShell execution-policy restrictions on activation scripts.

If your PowerShell policy permits script activation, you can instead run
`.\.venv\Scripts\Activate.ps1` and then use `python` normally.

**Windows Command Prompt (`cmd.exe`), as an alternative to PowerShell:**

```cmd
python -m venv .venv
.\.venv\Scripts\activate.bat
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
copy .env.example .env
```

**macOS / Linux:**

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
cp .env.example .env
```

Keep the environment activated. In a new terminal, activate the existing
environment again rather than recreating it.

### 2. Configure in-memory development

Edit `backend/.env`:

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

Get a key from [Google AI Studio](https://aistudio.google.com/api-keys). Use model
IDs available to your account. The deployed Vertex AI configuration uses
`SPECIALIST_MODEL_ID=gemini-4-hydrogen`.

**Important:**

- `.env.example` enables Vertex AI. Set `GOOGLE_GENAI_USE_VERTEXAI=false` to use
  the AI Studio key; otherwise the key is ignored.
- `LOCAL_DEV=true` uses in-memory data. Accounts and stock disappear when the
  server restarts, so sign up again after a restart.
- `MOCK_EXTERNAL_COMMS=true` simulates outbound order communications instead of
  making real calls or sending real messages.
- Never commit `.env`, API keys, OAuth files, or service-account credentials.

### 3. Start FastAPI

```sh
python -m uvicorn app.main:app --host 0.0.0.0 --port 8080 --ws websockets --reload
```

Use these URLs to inspect the running server:

- Health: <http://localhost:8080/health>
- Interactive REST documentation: <http://localhost:8080/docs>
- Local voice test client: <http://localhost:8080/demo>
- Demo stock alerts: <http://localhost:8080/api/v1/shops/shop_demo_01/alerts>
- Demo inventory: <http://localhost:8080/api/v1/shops/shop_demo_01/inventory>
- Shop offers: <http://localhost:8080/api/v1/supplier-quotes?city=Kolkata>

The server seeds `shop_demo_01` in memory at startup. To validate the standalone
seeder without touching Google Cloud, run:

```sh
python scripts/seed_demo_data.py --local
```

That command uses its own in-memory store; it does not persist data into a
separately running server.

### 4. Point Expo at your local server

In `frontend/.env.local`, set the URL that the client can reach:

| Client | Backend URL |
|---|---|
| Browser on the backend computer | `http://localhost:8080` |
| Phone on the same Wi-Fi | `http://<computer-LAN-IP>:8080` |
| Android emulator on the backend computer | `http://10.0.2.2:8080` |

For example:

```dotenv
EXPO_PUBLIC_BACKEND_URL=http://localhost:8080
```

In the second terminal, from the repository root:

```sh
cd frontend
npm install
npx expo start
```

Keep FastAPI listening on `0.0.0.0` and allow the chosen port through your
firewall when using a phone. `0.0.0.0` is a server bind address, not the URL to
put in the app. You may use another port, but update both the server command
and frontend URL.

Local and deployed accounts are separate.

## Connect a local backend to Google Cloud

This runs FastAPI on your computer while reading and writing real cloud data.
Provision the resources first if the project is new.

Authenticate with Application Default Credentials:

Install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) first
if `gcloud` is unavailable. On Ubuntu/WSL with Snap, the original setup option is
`sudo snap install google-cloud-cli --classic`.

```sh
gcloud auth application-default login
gcloud auth application-default set-quota-project YOUR_PROJECT_ID
```

Configure `backend/.env` using your project and bucket:

```dotenv
GCP_PROJECT_ID=your-gcp-project-id
GCP_REGION=asia-south1
VERTEX_SPECIALIST_LOCATION=global
GOOGLE_GENAI_USE_VERTEXAI=true
GOOGLE_API_KEY=
LIVE_MODEL_ID=gemini-3.8-live
SPECIALIST_MODEL_ID=gemini-4-hydrogen
NOTE_FALLBACK_MODEL_ID=gemini-3.5-flash-lite
NOTE_READ_TIMEOUT_S=12
LOCAL_DEV=false
FIRESTORE_DATABASE=(default)
BIGQUERY_DATASET=parchi_analytics
GCS_BILLS_BUCKET=parchi-bills-your-gcp-project-id
PUBSUB_TOPIC_EVENTS=parchi-events
MOCK_EXTERNAL_COMMS=true
USE_VERTEX_SESSIONS=false
DEFAULT_SHOP_CITY=Kolkata
LOG_LEVEL=INFO
```

Start FastAPI with the same command as the local setup. With this configuration:

- Vertex AI authenticates through ADC, not `GOOGLE_API_KEY`.
- Database and storage operations affect your real Firestore, BigQuery, and
  Cloud Storage resources.
- Pub/Sub events are published to the cloud topic rather than processed only
  through the local fallback.
- `/demo` is disabled; use `/docs` or the frontend.
- Required `supplier_quotes` composite indexes must exist. Their definitions are
  in [firestore.indexes.json](backend/firestore.indexes.json), and the provisioning
  script creates them.

If ADC cannot be used, a service-account credential file can be supplied through
`GOOGLE_APPLICATION_CREDENTIALS`. Its account needs appropriate Firestore,
BigQuery, Cloud Storage, Pub/Sub, and Vertex AI access. Keep the file outside
version control and set the variable before starting FastAPI:

```powershell
# Windows PowerShell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\private\service-account.json"
```

```bash
# macOS / Linux / WSL
export GOOGLE_APPLICATION_CREDENTIALS="/path/to/service-account.json"
```

## Voice, camera, and demo walkthrough

### Platform support

| Platform | Typing, photos, inventory, orders | Voice |
|---|---|---|
| Expo Go | Supported basic flows | Native voice modules are unavailable |
| Browser (Chrome recommended) | Supported | Browser speech recognition; permission and browser support required |
| Native development / preview build | Supported | Phone speech recognition and live audio where available |

Live audio uses 16 kHz microphone PCM and 24 kHz response playback. When live
audio is unavailable, the app uses speech-to-text and phone/browser
text-to-speech where supported, or typed input.

### Try the app

1. **Sign up** or log in to your shop. The frontend requests starter inventory
   for new shops by default.
2. **Check stock:** say or type "Atta kitna bacha hai?"
3. **Check money owed:** ask "What is my pending balance?" for the recorded
   payable total and account breakdown.
4. **Read a parchi:** tap the camera icon beside the chat text box, then choose
   **Take photo** or **From gallery**. Grant permission and photograph a clear
   handwritten list.
   - Review matched items and quantities; for example, 10 kg of atta can match
     two 5 kg packets. Items without a match are identified as not stocked.
   - Correct the list if needed, then choose **Add to stock** or request an order.
   - The card reports what was added and the new quantities. A read note is
     stocked only once; repeated matching photos within the backend's
     15-minute repeat-protection window do not add the same stock again.
5. **Order:** ask "20 kilo cheeni order kar do", inspect the draft and suppliers,
   then confirm with "Haan, bhej do" or the confirmation button.
6. **Browse:** use the menu for Inventory, Orders, and Quotes. To sell surplus,
   quote an item already in inventory. The app resolves its actual SKU ID before
   saving; ambiguous names need the exact inventory name and pack size.

Available stock and peer-shop quotes determine whether a requested order can be
staged. Mock communications indicate a simulated dispatch, not a real message.

### Standalone backend voice client

With `LOCAL_DEV=true`, open <http://localhost:8080/demo> in Chrome:

1. Set WebSocket base URL to `ws://localhost:8080` and shop ID to `shop_demo_01`.
2. Click **Connect**, then **Start Mic**, or use the text input.
3. Test a stock question, interrupt an assistant reply to check barge-in, and
   stage an order before confirming it.
4. Inspect transcripts, UI cards, and the time-to-first-audio (TTFA) badge.

Useful checks from the standalone client:

- Ask "Bhaiya mustard oil aur atta kitna bacha hai?"
- Interrupt a spoken reply and verify the `interrupted` WebSocket event flushes
  queued 24 kHz response audio.
- Ask "15 litre tel aur 20 kilo cheeni order kar do"; check the
  `ORDER_DRAFT_CREATED` card and savings before saying "Haan, bhej do" or tapping
  **Confirm Order**.

Alternatively, from `backend`, serve the client separately:

```sh
python -m http.server 3000 --directory scripts
```

Then open <http://localhost:3000/test_voice_client.html>. Do not open the HTML
directly through `file://`; browsers restrict microphone access there. Browser
microphone access generally requires HTTPS or localhost.

## Build an Android APK

From `frontend`, build the preview APK using EAS:

EAS builds the APK in the cloud; Android Studio is not required for this workflow.

```sh
npx eas-cli@latest build -p android --profile preview
```

The project is linked through [app.json](frontend/app.json).
[Builds and downloads](https://expo.dev/accounts/aditijaiswal189/projects/parchi/builds)
are available on its Expo project page. You need permission to build under that
project, or must configure your own EAS project.

- [eas.json](frontend/eas.json) defines `development` and `preview` APK profiles.
- `build.preview.env.EXPO_PUBLIC_BACKEND_URL` currently points to the deployed
  backend. Change it before building if you use another server.
- The backend URL is embedded at build time. Do not rely on a local, ignored
  `.env.local` file being available to the cloud build.
- For a mock-only APK, omit `EXPO_PUBLIC_BACKEND_URL` from the build profile
  rather than adding an empty EAS environment entry. Also ensure it is not
  supplied by another build environment source.
- Use a reachable HTTPS backend for a phone outside your development network.
  A phone's `localhost` does not refer to your laptop.

For a native development client:

```sh
npx eas-cli@latest build -p android --profile development
npx expo start --dev-client
```

Install the development APK on the device before connecting it to Expo.

## Provision and deploy on Google Cloud

These commands create or modify real cloud resources and may incur costs.
Run the Bash commands below from `backend`, using Linux, macOS, WSL, or another
configured Bash environment with the Google Cloud CLI.

### 1. Provision resources

```bash
gcloud auth login
export GCP_PROJECT_ID="your-gcp-project-id"
export GCP_REGION="asia-south1"
bash scripts/setup_gcp.sh
```

The idempotent setup script enables APIs and provisions Firestore and quote
indexes, the BigQuery sales table and burn-rate view, a bills bucket, Pub/Sub,
Artifact Registry, a backend service account with IAM bindings, and Secret Manager
placeholders. Review [setup_gcp.sh](backend/scripts/setup_gcp.sh) before running.

The enabled APIs are `aiplatform`, `run`, `firestore`, `bigquery`, `pubsub`,
`storage`, `secretmanager`, `cloudtrace`, `sheets`, `gmail`, `artifactregistry`,
and `cloudbuild`. Default resource names are:

| Resource | Default |
|---|---|
| Firestore | Native mode, `(default)` database |
| BigQuery | `parchi_analytics.sales_daily` and `parchi_analytics.v_sku_burn_rate` |
| Cloud Storage | `parchi-bills-${GCP_PROJECT_ID}` |
| Pub/Sub | `parchi-events` topic and `parchi-events-sub` subscription |
| Artifact Registry | `parchi-repo` |
| Backend service account | `parchi-backend-sa@${GCP_PROJECT_ID}.iam.gserviceaccount.com` |

### 2. Populate deployment secrets

[cloudbuild.yaml](backend/cloudbuild.yaml) binds the latest versions of
`parchi-google-api-key` and `parchi-gmail-credentials`. Ensure both referenced
secrets have suitable versions before deploying, even when your selected
configuration uses Vertex AI or mocked communications.

When using an AI Studio key or real Gmail integration, add the respective values:

```bash
# Point to private files outside the repository; do not commit them.
gcloud secrets versions add parchi-google-api-key \
  --data-file=/path/to/gemini-api-key.txt --project="${GCP_PROJECT_ID}"
gcloud secrets versions add parchi-gmail-credentials \
  --data-file=/path/to/gmail-credentials.json --project="${GCP_PROJECT_ID}"
```

The backend service account needs `roles/secretmanager.secretAccessor` (bound by
the setup script). The deployment identity also needs permission to build images
and deploy Cloud Run with that account.
For optional Sheets, Gmail, WhatsApp, and call settings, consult
[the environment template](backend/.env.example). Keep
`MOCK_EXTERNAL_COMMS=true` unless intentionally configuring real communications.

### 3. Seed demo data

With ADC configured and `LOCAL_DEV=false`, use the backend virtual environment:

```bash
export LOCAL_DEV="false"
export DEMO_SUPPLIER_EMAIL="your-demo-inbox@example.com"
python scripts/seed_demo_data.py --shop-id shop_demo_01
```

The seeder populates demo shops, inventory, Khata, invoices, and supplier quotes,
plus 30 days of BigQuery sales data.

- `--local` uses an in-memory store without touching Google Cloud.
- `--skip-bq` skips loading BigQuery sales rows.

### 4. Build and deploy

```bash
gcloud builds submit \
  --project="${GCP_PROJECT_ID}" \
  --config=cloudbuild.yaml \
  --substitutions=_REGION=asia-south1,_DEMO_SUPPLIER_EMAIL=your-demo-inbox@example.com \
  .
```

Cloud Build builds the Python 3.12 container, pushes it to Artifact Registry, and
deploys `parchi-backend` to Cloud Run. The default image repository is
`${GCP_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/parchi-repo/parchi-backend`.
The current configuration enables session
affinity, a one-hour request timeout, 2 CPUs, 2 GiB memory, and 1-5 instances.
It also allows unauthenticated access; review access controls and resource limits
before using this demo configuration in production.

Fetch the service URL and check health:

```bash
SERVICE_URL=$(gcloud run services describe parchi-backend \
  --project="${GCP_PROJECT_ID}" \
  --region=asia-south1 \
  --format='value(status.url)')

curl "${SERVICE_URL}/health"
```

Set `EXPO_PUBLIC_BACKEND_URL` to that HTTPS URL and restart or rebuild the
frontend. The voice endpoint is `wss://<cloud-run-host>/ws/voice/{shop_id}`.

## Tests and development checks

From `backend`, using its virtual environment:

```sh
python -m pytest -q
```

From `frontend`:

```sh
npm test -- --runInBand
npm run typecheck
npm run lint
```

Install dependencies after cloning or when the dependency manifests/lockfile
change. For Expo packages, use `npx expo install <package>` to resolve compatible
versions.

Additional references:

- [Frontend specification](frontend/SPEC.md)
- [Frontend task list](frontend/tasks/todo.md)
- [Backend specification](backend/docs/BACKEND_SPEC.md)
- [Backend API guide](backend/parchi_api.md)
- [Resale quotes API](docs/resale-quotes-api.md)
- [Demo video](https://www.youtube.com/watch?v=sbebPtuJvnY)

## Troubleshooting

| Symptom | Check |
|---|---|
| App shows Demo mode unexpectedly | Set a real `EXPO_PUBLIC_BACKEND_URL` and restart Expo. For an APK, check the build profile and rebuild. |
| Gemini ignores the AI Studio key | Set `GOOGLE_GENAI_USE_VERTEXAI=false` in `backend/.env`. |
| Accounts disappear after restarting FastAPI | Expected with `LOCAL_DEV=true`; in-memory data is reset. |
| Phone cannot reach the local backend | Use the computer's LAN IP, the same Wi-Fi, `--host 0.0.0.0`, and an allowed firewall port. |
| Browser microphone does not start | Grant permission, use a supported browser, and use localhost or HTTPS. Expo Go cannot supply the missing native voice modules. |
| PowerShell blocks `npm.ps1` or `npx.ps1` | Use `npm.cmd` / `npx.cmd`; for Python use the virtual environment's executable directly. |
| Quote cannot find an inventory item | Add it to inventory first or use its exact name/alias and pack size. Offer units must match the inventory SKU; missing/ambiguous matches are not silently published. |
| Cloud quote queries fail with an index error | Provision the indexes and wait for them to finish building. |
| `/demo` returns 404 | The test page is available only with `LOCAL_DEV=true`. |
