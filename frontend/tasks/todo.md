# Parchi frontend: task checklist

Full details, acceptance criteria and files for each task: [`plan.md`](plan.md). Spec: [`SPEC.md`](../SPEC.md).
Every task: `npm run typecheck && npm test` green before ticking. **Ask first** = needs Aditi's OK (new packages).

## ★ Demo focus for 6 Dec (decided 5 Dec; this section wins over the phases below)

**Switched to Expo** (SDK 58, RN 0.88.1, this folder `Parchi-Expo`; the old `Parchi-Frontend` is kept for reference only).
Demo flow: **Sign up / Login → mic → "20 kilo cheeni order kar do" → Gemini (backend) stages the order and replies "…bhej du?" → Haan → order sent.**
Decisions: accounts are **local to the phone** (no Firebase); the demo sentence is one the backend handles today (Mishra Traders / rice aren't in the backend's data: only Gupta Traders and Sharma Wholesale have prices, for atta, cheeni, sarson tel, chana dal).

- [x] **D1** Expo move done: old demo screens and `legacy` theme removed; 171 tests, typecheck, lint (0 errors) green
- [x] **D2** Local accounts (`localAuthService`, salted SHA-256, never the password) + `AuthProvider` gate; stays signed in
- [x] **D3** Login + Sign up (+ Complete profile mode), switch links keep the email, field errors, busy state
- [x] **D4** Voice home: 120 dp mic (expo-speech-recognition, lazy so Expo Go doesn't crash), live partial text, chips, typing row, replies spoken (expo-speech) with 🔊 replay
- [x] **D5** ConfirmCard: supplier, items, total, savings → Haan (REST confirm) / Nahi; "sent" card after tap or voice "haan"
- [ ] **D6** ~~browser on the mock~~ ✓ verified 5 Dec (sign up → chip → ₹840 card → Haan → sent; reload stays signed in) · **phone with the real backend still to do**
- [x] **D6b** Demo runs on the **mock** (decided 5 Dec, "use mock for now"). The mock understands the original sentence "Mishra Traders ko 10 kilo chawal order kar do" (Latin or Devanagari speech-to-text output), plus stock / udhaar questions and voice haan/nahi (`src/api/mock/understand.ts`). Verified in the browser: ₹580 card → "haan bhej do" → "Mishra Traders ko WhatsApp par order bhej diya"
- [x] **D6c** New look from gluestack.io's free screen patterns (Sign in, Sign up, Chat conversation, Order success; plain React Native, no NativeWind): amber accent, floating-label fields, Lucide icons, chat bubbles + typing dots, gradient mic with ripples, order card + green success mark. Added `lucide-react-native`, `react-native-svg`, `expo-linear-gradient` (via `npx expo install`). Jest mocks Lucide and runs with reduced motion. 179 tests, typecheck, lint (0 errors) green; checked in the browser on 5 Dec · **then switched to navy `#1C2541` + yellow `#F2A541` from the idea-submission slides** (`src/theme.ts`; yellow mic, navy buttons and bubbles; green kept for "sent"; 179 tests, typecheck, lint green). The 19:38 APK (build `9a5d40e4`) has this look
- [x] **D7** APK from EAS (`eas.json` preview profile) so the phone's speech-to-text works · built 5 Dec 18:29 on the mock (project `@aditijaiswal189/parchi`, build `52f4bda6`, amber) · **rebuilt 19:38 in navy + yellow (build `9a5d40e4`)** · **not yet tried on a phone**
- [x] **D8** ☰ menu + Inventory + Orders (5 Dec, asked by Aditi): slide-in menu (Bolo · Inventory · Orders · Log out) from a ☰ left of the shop icon; **Inventory** table (Naam · Matra · Unit, "Kam hai" badges) with an add/edit sheet: name, quantity slider + − / +, sliding unit picker (kg · gram · litre · packet · piece), delete with a second check; saved on the phone per account (AsyncStorage). **Orders** list (id, date, supplier, items, total, status) → order page (200 kg rice, 50 kg sooji…, rate, amount, total). Sample orders + any order confirmed by voice on top. No new packages (slider is our own, after the gluestack Slider). Phone back button: order → orders → home. 197 tests, typecheck, lint green; checked in the browser. **Not in the 19:38 APK** (needs a rebuild)

**Needed from Aditi / Rohit:**
- [x] Free Expo account (expo.dev) and `npx eas-cli@latest login` in this folder, for D7
- [ ] Gemini API key for the backend (or Rohit's deployed URL); without it the voice socket closes
- [ ] Expo Go on the Android phone, same Wi-Fi as the Mac

## Waiting on Aditi (before the Expo switch; Java/Android Studio no longer needed)
- [ ] Send Rohit: the Gemini key or deployed URL, a bill-scan preview mode, the gap list (SPEC §11.3), the English banner, and ₹145 vs ₹105

## Backend status (checked 5 Dec, commit `437d9a1`)
- Real server runs on port 8080: `/health`, `/alerts`, `/inventory`, confirm/cancel, `/bills/scan`, `/ws/voice` all exist; message formats unchanged
- Live voice needs Rohit's Gemini key (socket closes with 1006 without it)
- Still missing: summary, khata, orders, item detail, stock-in, delivered, undo, suppliers, bill-scan preview

## Phase 1: Foundation
- [x] **T1** Fix failing `App.test.tsx` · S · all 15 tests pass (cause: safe-area mock is an ES module, so `require()` gave `{ default }`; plus the test never let the mock's 0 ms "open" timer fire)
- [x] **T2** DESIGN theme tokens + `format.ts` (lakh ₹, units, relative days) · S · 26 new tests; old screens use `legacy` until T12/T16
- [x] **T3** i18n: Hinglish (default), Hindi, English, Bengali + `localeFor` · M · i18next 27 + react-i18next 18; typed keys; 16 tests (key parity, placeholders, switching)
- [x] **T4** UI libraries: bottom-tabs, reanimated, gesture-handler, bottom-sheet, vector-icons + Jest mocks · S · compatibility table in plan.md; smoke test `uiLibs.test.tsx`; Android bundle builds
- [x] **T5** Components: BigButton, TextField, LanguageDropdown, GoogleButton · M · + shared `Icon`; 16 tests; Google "G" is a placeholder until the official logo asset
- [x] **T6** Components: NotebookRow, StatCard, AlertCard, StatusPill, SuggestionChip · M · 17 tests; StatusPill shares its colour/icon map with NotebookRow's dot; StatCard drops to title size past 6 characters so ₹12,800 isn't cut off; all in the browser gallery
- [ ] **Checkpoint A** tests + lint green · component look reviewed with Aditi

## Phase 2: Login and sign up
- [x] **T7** Auth types, validation, Firebase error mapping (test first) · S · 64 tests; `validateSignUp` / `validateProfile` / `validateLogin` return normalised values or errors + `firstInvalid` (on-screen order); `validateField` for live re-checks; message keys are typed against hinglish.json
- [ ] **T8** AuthGate + fake auth + config flags · M
- [ ] **T9** Login + Sign up screens with switch links · M
- [ ] **T10** Complete profile + Google flow (fake) · S
- [ ] **Checkpoint B** auth flow works on fake auth · Aditi reviews look and wording

## Phase 3: Voice core (demo 1–3)
- [ ] **T11** Data layer: live `getInventory`/`scanBill` + every gap endpoint mocked; `ApiError` kinds; app adds the user bubble; mock mirrors the real server and answers the demo sentences · M–L
- [ ] **T11b** Reconnect with backoff + `session_id`; friendly "phir se jod rahe hain" message · S
- [ ] **T12** Navigation shell: 4 tabs, floating mic, modal routes, Settings stub with Log out · M
- [ ] **T13** Home / Bolo: greeting, alert strip, today cards, mic, chips · S
- [ ] **T14** `SpeechRecognizer` / `Speaker` interfaces, fakes, `useVoiceTurn` (test first) · M
- [ ] **T15** MicButton + ChatBubble + Listening overlay · M
- [ ] **T16** ConfirmSheet (replaces Confirm screen) · M
- [ ] **Checkpoint C** flow test: sign up → Home → speak order → ConfirmSheet → Haan passes · Home + Maal load from the real server on 8080 · review

## Phase 4: Lists and bill scan (demo 4–5, then Should)
- [ ] **T17** Maal list: low stock first, search, row Order, live stock update · S
- [ ] **T18** UndoToast + Item detail (Maal aaya, Order karo) · M
- [ ] **T19** Bill scan screen (fake camera seam) · S
- [ ] **T20** Scan review: shows what was added, unmatched items highlighted with "Khud likho", Undo · S
- [ ] **Checkpoint D** all Must items work · **cut line**: record from here if short on time
- [ ] **T21** Order list + detail + Maal aa gaya · S
- [ ] **T22** Khata list + customer detail + Yaad dilao via ConfirmSheet · M
- [ ] **T23** Real Firebase auth · M · *ask first* · needs Firebase project
- [ ] **T24** Real speech-to-text + text-to-speech (**highest risk**) · M · *ask first* · needs toolchain
- [ ] **T24b** Gemini reply audio via `react-native-audio-api` (phone voice stays as fallback) · S–M · *ask first* · needs toolchain + Gemini key
- [ ] **T25** Real camera (vision-camera) · S · *ask first* · needs toolchain
- [ ] **T26** Settings: language, voice speed, text size, log out · S · *ask first* (async-storage)
- [ ] **T27** Onboarding-lite suppliers step + Suppliers list · S

## Phase 5: Finish
- [ ] **T28** Cleanup (legacy theme, old components), full demo flow test, `docs/SPEC.md`, README · M
- [ ] **T29** Device pass (SPEC §15 checklist) + record the video · keep at least 2 hours
- [ ] **Checkpoint E** every SPEC §18 box ticked · Aditi approves before committing

## Could (only if time remains)
- [ ] Bundled Noto fonts (Devanagari, Bengali) + Kalam
- [ ] Offline queue (NetInfo)
- [ ] Camera auto-capture
- [ ] Phone-contact picker for suppliers
- [ ] Phase B: stream mic audio to Gemini Live (barge-in by voice)
