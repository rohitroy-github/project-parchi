# Parchi

Voice-first assistant for kirana shops: talk (or type) to check stock, write udhaar,
order from the cheapest trader, and photograph a handwritten list (parchi) to add it
to stock or order it.

- [`frontend/`](frontend/README.md): the Expo app (Android, iOS, web)
- [`backend/`](backend/README.md): FastAPI + Google ADK + Gemini, deployed on Cloud Run

## Try the latest version

```bash
git pull origin aditi/frontend-backend-integration
cd frontend
npm install          # needed after every pull: new packages get added (e.g. expo-image-picker)
```

Then pick where the app's backend runs.

### A. Against the deployed backend (no key needed)

Create `frontend/.env.local` (git ignores it, so everyone makes their own):

```dotenv
EXPO_PUBLIC_BACKEND_URL=https://parchi-backend-159267658275.asia-south1.run.app
```

```bash
npx expo start       # scan the QR with Expo Go, or press w for the browser
```

Without that line the app runs on its built-in demo data ("Demo mode") and talks to no
backend at all. Restart `npx expo start` after changing `.env.local`.

### B. Against your own backend on your laptop (your Gemini API key)

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

In `backend/.env` set these (the rest can stay as in `.env.example`):

```dotenv
LOCAL_DEV=true                     # data in memory, no Google Cloud project needed
GOOGLE_GENAI_USE_VERTEXAI=false    # must be false, or the key below is ignored
GOOGLE_API_KEY=your-gemini-api-key # from https://aistudio.google.com/api-keys
LIVE_MODEL_ID=gemini-3.8-live
SPECIALIST_MODEL_ID=gemini-3.6-flash
MOCK_EXTERNAL_COMMS=true           # orders are "sent" without real WhatsApp/calls
```

Never commit `backend/.env`.

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8090 --ws websockets
curl http://localhost:8090/health   # {"status":"ok",...}
```

Point the app at it in `frontend/.env.local` and restart `npx expo start`:

```dotenv
EXPO_PUBLIC_BACKEND_URL=http://localhost:8090          # app in the browser on the same laptop
# EXPO_PUBLIC_BACKEND_URL=http://<laptop's Wi-Fi IP>:8090  # app on a phone (same Wi-Fi)
```

With `LOCAL_DEV=true` everything is kept in memory, so accounts and stock are gone when
the server restarts: sign up again after each restart. Accounts on the deployed backend
and on your laptop are separate.

## What to check

1. **Sign up** (new shops start with sample stock, traders and prices).
2. **Chat / voice:** "Atta kitna bacha hai?", "20 kilo cheeni order kar do" → order card → "Haan, bhej do".
3. **Photo of a list:** camera button next to the text box → take or pick a photo of a
   handwritten list → each line is matched to your stock (10 kg atta = 2 packets of 5 kg;
   items you don't stock say "Not in stock").
   - **Add to stock:** the card shows what was added and the new stock. Adding the same
     list again (even a new photo of it) within 15 minutes says it's already in stock and
     changes nothing.
   - **Order at best price:** the agent drafts the order from the cheapest traders.
4. **Inventory and Orders pages** (☰ menu): the changes above show up there.

| Where the app runs | Typing, photos, stock, orders | Speaking |
|---|---|---|
| Expo Go | ✓ | ✗ (needs a native module Expo Go doesn't have) |
| Browser (Chrome) | ✓ | ✓ |
| APK (see [`frontend/README.md`](frontend/README.md)) | ✓ | ✓ |

## Tests

```bash
cd backend && pytest -q
cd frontend && npm test && npm run typecheck && npm run lint
```
