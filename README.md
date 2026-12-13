# Parchi

**A voice-first assistant for Indian kirana shops.** Speak or type to check stock,
view pending balances, and place orders. Photograph a handwritten shopping list
(a *parchi*) to read its items, add them to stock, or request an order.

Parchi combines an Expo app for Android, iOS, and web with a FastAPI backend
powered by Google ADK, Gemini Live, and Google Cloud.

**[Watch the demo on YouTube](https://www.youtube.com/watch?v=sbebPtuJvnY)**

**Want to run the project? See the [local setup and development guide](LOCAL_SETUP.md).**
It includes prerequisites, mock and live modes, Windows/macOS/Linux instructions,
Android builds, cloud deployment, tests, and troubleshooting.

## Features

- **Voice and text chat:** interact in Hinglish, Hindi, English, or Bengali.
  Supported builds stream microphone audio to Gemini Live and play its replies,
  with interruption support.
- **Inventory:** check stock, maintain items and reorder thresholds, and identify
  products running low.
- **Handwritten lists:** take a photo or choose one from the gallery, review
  matched items, correct the list, then add it to stock or request an order.
- **Procurement:** compare available quotes, review an order draft, and confirm
  before dispatch. Order history is available from the menu.
- **Pending balance:** ask for the recorded amount owed to suppliers and other
  shops, with an account breakdown from Khata.
- **Surplus offers:** create, edit, and remove inventory-backed resale quotes,
  discover nearby shops' offers, and contact sellers by phone or WhatsApp.
- **Backend services:** supplier-bill scanning, demand forecasting, Khata
  accounts and ledger entries, purchase/sales orders, and stock receipt APIs.

API availability does not imply a dedicated screen exists. For example, Khata
balance questions work in chat, while dedicated Khata screens remain unfinished.
See the [frontend specification](frontend/SPEC.md) for screen coverage.

## Technology stack

| Layer | Technologies |
|---|---|
| Cross-platform app | Expo SDK 58, React Native 0.88, React 19, TypeScript, React Native Web |
| Navigation and localization | React Navigation, i18next, Hinglish/Hindi/English/Bengali translations |
| Camera and voice | Expo Image Picker, Expo Speech, Expo Speech Recognition, React Native Audio API |
| Backend | Python 3.12 container runtime, FastAPI, Uvicorn, Pydantic |
| AI and agents | Google ADK, Google GenAI SDK, Gemini Live, specialist agents, Vertex AI or Gemini API |
| App communication | REST APIs and WebSocket audio, transcripts, and UI events |
| Data and messaging | Firestore, BigQuery, Cloud Storage, Pub/Sub |
| Optional integrations | Gmail, Google Sheets, WhatsApp, and phone calls |
| Deployment | Docker, Cloud Build, Artifact Registry, Cloud Run, Secret Manager, Expo EAS |
| Observability | Structured JSON logging, OpenTelemetry, Cloud Trace, time-to-first-audio metrics |
| Quality checks | Jest, React Native Testing Library, Pytest, TypeScript, ESLint |

Exact dependencies are listed in [package.json](frontend/package.json) and
[requirements.txt](backend/requirements.txt).

## Architecture

```text
Expo / React Native app
    |-- REST: accounts, inventory, notes, quotes, Khata, orders
    `-- WebSocket: microphone audio, transcripts, replies, UI events
                        |
                 FastAPI + Google ADK
                        |
              Gemini Live + specialist agents
                        |
       Firestore, BigQuery, Cloud Storage, Pub/Sub
       Optional Gmail, Sheets, WhatsApp, and call integrations
```

In local development, data services can run in memory and outbound communications
can be mocked. Gemini calls still require an API key or Vertex AI credentials.
The frontend also has a separate, entirely mocked mode that needs no backend.

Backend settings use Pydantic BaseSettings with structured JSON logging
([config.py](backend/app/config.py)). OpenTelemetry integrates FastAPI tracing
with Google Cloud Trace and measures time to first audio
([telemetry.py](backend/app/telemetry.py)).

## Repository layout

```text
project-parchi/
|-- README.md                       # Project overview and technology stack
|-- LOCAL_SETUP.md                  # Setup, builds, deployment, and troubleshooting
|-- frontend/
|   |-- App.tsx                     # Expo application entry
|   |-- src/
|   |   |-- api/                    # REST, WebSocket, protocol types, mocks
|   |   |-- screens/                # Chat, inventory, orders, quotes, auth
|   |   |-- state/                  # Session and shop state
|   |   |-- audio/                  # Microphone streaming and playback
|   |   `-- i18n/                   # Hinglish, Hindi, English, Bengali
|   |-- __tests__/                  # Jest tests
|   |-- SPEC.md                     # Frontend behavior and scope
|   |-- app.json                    # Expo app and native plugin configuration
|   `-- eas.json                    # Development and preview APK profiles
|-- backend/
|   |-- app/
|   |   |-- main.py                 # FastAPI entrypoint
|   |   |-- api/                    # REST, WebSocket, and Pub/Sub routes
|   |   |-- agents/                 # Store manager and specialist agents
|   |   |-- tools/                  # Clerk, forecast, and procurement tools
|   |   |-- services/               # Data, messaging, and external services
|   |   `-- schemas/                # Domain and protocol models
|   |-- scripts/
|   |   |-- setup_gcp.sh            # Cloud resources, IAM, and indexes
|   |   |-- create_bq_views.sql     # Sales table and burn-rate view
|   |   |-- seed_demo_data.py       # Demo inventory, shops, quotes, sales
|   |   `-- test_voice_client.html  # Standalone voice test client
|   |-- tests/                      # Pytest tests
|   |-- firestore.indexes.json
|   |-- requirements.txt
|   |-- Dockerfile
|   `-- cloudbuild.yaml            # Build and Cloud Run deployment
`-- docs/
    `-- resale-quotes-api.md        # Inventory-backed resale quote contract
```

## Explore further

- [Local setup and development guide](LOCAL_SETUP.md)
- [Frontend specification](frontend/SPEC.md)
- [Backend specification](backend/docs/BACKEND_SPEC.md)
- [Backend API guide](backend/parchi_api.md)
- [Postman helper](backend/postman-helper): API collection and development/production environments.
- [Resale quotes API](docs/resale-quotes-api.md)
- [App screenshots and Figma guide](frontend/design/SCREENS.md)
- [Frontend task list](frontend/tasks/todo.md)
