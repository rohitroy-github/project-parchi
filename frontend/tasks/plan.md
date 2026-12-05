# Implementation Plan: Parchi app (frontend)

> Source: [`SPEC.md`](../SPEC.md) v2 (approved 5 Dec) and [`docs/DESIGN.md`](../docs/DESIGN.md).
> Deadline: prototype + video **Sun 6 Dec 2026**. Checklist version: [`todo.md`](todo.md).
> **Updated 5 Dec** for Rohit's real server (backend commit `437d9a1`): T11, T13, T15, T16, T19, T20 changed; T11b (reconnect) and T24b (Gemini reply audio) added.

## Overview

Turn the current scaffold (mock backend, contract types, session state, four old-theme screens) into the app SPEC.md describes:
- the "Notebook & Ink" theme
- Firebase login and sign-up
- four tabs with a floating mic
- the Listening overlay with live speech-to-text
- the ConfirmSheet
- Maal, Bill scan, Khata, Order and Settings

Work goes in vertical slices, in DESIGN §11 demo order, with login first. Every task leaves `npm test` green. Everything runs on fakes (auth, voice, backend), so the work isn't blocked by Firebase, the Android toolchain or Rohit's server. Each fake is swapped for the real thing in its own task.

## Architecture decisions

| Decision | Why |
|---|---|
| **Fakes first, real implementation second.** Each native piece (auth, speech-to-text, text-to-speech, camera) is built behind its interface with a fake. The real implementation is a separate, later task. | Java 17, Android Studio and the Firebase project are still waiting on Aditi. The UI and tests can be finished without them. |
| **Contract first for the data layer (Task 11).** Every missing backend endpoint (SPEC §11.3) gets its `RestApi` method and mock in one task, before any screen uses it. Types go in a new `src/api/appTypes.ts`; `protocol.ts` is not touched. | Screens can then be built in any order or in parallel; switching to Rohit's real endpoints is a one-file change in `rest.ts`. Changing `protocol.ts` is "ask first" (SPEC §17). |
| **The mock understands the demo sentences.** Task 11 teaches the mock backend to answer the three chips and the demo lines by keywords: the atta query, "Sharma ji ko 2 atta, udhaar mein", and the cheeni + tel order. | Voice tasks need real-looking replies; the video can be recorded on the mock if the backend server is late. |
| **Old screens are replaced, not restyled.** Talk → Home + Listening, Confirm → ConfirmSheet, Alerts → Home alert strip, Inbox → Order tab. Each old screen is deleted in the task that replaces it. | Avoids keeping two themes alive. During the switch, `theme.ts` keeps temporary `legacy` aliases so old screens still compile; Task 27 removes them. |
| **One voice state machine** (`useVoiceTurn`: idle → listening → thinking → speaking) shared by Home, the floating mic and the Listening overlay. | DESIGN §10's state model; Gemini Live (Phase B) later replaces only the recognizer and speaker underneath it. |
| **Two ways to sound a reply, one rule.** If a turn brings `audio_chunk` frames (real server), play them through `AudioIO`; if it completes with none (mock, or audio unavailable), the phone's `Speaker` reads the text. | The real server answers in Gemini's voice (audio-only modality); the mock and tests have no audio. SPEC §11.1. |
| **The mock mirrors the real server's quirks.** No `user` transcript echo for `text_input`; all 28 items in `/alerts` with severities; bill scan applies stock at once; 404 / 409 errors with `detail`. | Code built on the mock then works unchanged on the real server. |

## Dependency graph

```
T1 fix App.test
 └─ T2 theme+format ─┬─ T3 i18n ─┬─ T5 auth components ─┐
                     │           └─ T6 list components ─┤
                     └─ T4 UI deps (tabs, reanimated, sheet, icons) ─┤
T7 auth logic ── T8 AuthGate+fake ── T9 Login/SignUp ── T10 CompleteProfile+Google(fake) ── T23 Firebase real
T11 data layer + mock intents ─┬─ T11b reconnect + session_id
T12 nav shell (tabs, floating mic, settings stub) ─┤
                                ├─ T13 Home
T14 voice interfaces + useVoiceTurn ─┴─ T15 MicButton+ChatBubble+Listening ─ T16 ConfirmSheet
                                                                          ├─ T24 native voice + TTS
                                                                          └─ T24b Gemini reply audio
T11+T12 ─┬─ T17 Maal list ── T18 UndoToast + Item detail
         ├─ T19 Bill scan (fake camera) ── T20 Scan review ── T25 real camera
         ├─ T21 Order list + detail
         ├─ T22 Khata list + detail + Yaad dilao (needs T16)
         └─ T26 Settings ── T27 Onboarding-lite
All ── T28 cleanup + full flow test ── T29 device pass + video
```

## Phases and tasks

### Phase 1: Foundation

#### Task 1: Fix the failing `App.test.tsx`
**Description:** The UI flow test fails with "Element type is invalid… Check the render method of `App`". Find the undefined import under Jest (likely `react-native-screens` / native-stack or the safe-area mock) and fix the Jest setup, not the test's intent.
**Acceptance:**
- [ ] `npm test` passes all 15 tests.
- [ ] The cause and the fix are written in the commit message.
**Verify:** `npm test`, `npm run typecheck`
**Dependencies:** none
**Files:** `jest.setup.js`, `jest.config.js`, possibly `App.tsx`
**Scope:** S

#### Task 2: DESIGN theme tokens and formatting helpers
**Description:** Replace `src/theme.ts` with DESIGN §10's tokens (`colors`, `type`, `space`, `radius`, `touch`) plus `fonts`. Keep a temporary `legacy` export so the old screens still compile. Add `src/format.ts` with `formatInr` (lakh grouping), `formatQty(qty, unit)` and `relativeDay(date, lang)`.
**Acceptance:**
- [ ] `formatInr(125000)` → `₹1,25,000`; `formatInr(2955)` → `₹2,955`.
- [ ] `relativeDay` returns aaj / kal / "3 din pehle" (Hinglish) and the matching words in hi, en and bn.
- [ ] Old screens compile unchanged.
**Verify:** `npm test -- format`, `npm run typecheck`
**Dependencies:** T1
**Files:** `src/theme.ts`, `src/format.ts`, `__tests__/unit/format.test.ts`, screens importing `formatInr`
**Scope:** S

#### Task 3: i18n with four languages
**Description:** Add `i18next` + `react-i18next`, `src/i18n/index.ts` (init, `setLanguage`, `localeFor(lang)` → `hi-IN` / `en-IN` / `bn-IN`), and `hinglish.json` (the default, holding all keys), `hi.json`, `en.json` and `bn.json`. Start with the keys for auth, tabs, Home and errors, plus the DESIGN §9 wording table.
**Acceptance:**
- [ ] The default language is Hinglish; `setLanguage('bn')` switches the strings rendered.
- [ ] `localeFor('hinglish')` returns `hi-IN`.
- [ ] A test fails if any language file is missing a key that `hinglish.json` has.
**Verify:** `npm test -- i18n`
**Dependencies:** T1 *(asks first: adds 2 packages listed in SPEC §10)*
**Files:** `src/i18n/index.ts`, `src/i18n/*.json` (4), `__tests__/unit/i18n.test.ts`
**Scope:** M

#### Task 4: UI libraries and Jest mocks
**Description:** Install `@react-navigation/bottom-tabs`, `react-native-reanimated` (+ `react-native-worklets` if v4 requires it), `react-native-gesture-handler`, `@gorhom/bottom-sheet` and `react-native-vector-icons`. Add the reanimated Babel plugin and Jest mocks. For each, check New Architecture / RN 0.88 support and note the result in the plan.
**Acceptance:**
- [ ] All existing tests still pass with the new mocks.
- [ ] Typecheck passes.
- [ ] The compatibility note (version installed, New Architecture OK or not) is recorded under Risks below.
**Verify:** `npm test`, `npm run typecheck`
**Dependencies:** T1
**Files:** `package.json`, `babel.config.js`, `jest.setup.js`, `jest.config.js`, `index.js` (gesture-handler import)
**Scope:** S

#### Task 5: Auth components
**Description:** `BigButton` (primary / accent / outline, loading, disabled), `TextField` (label, error under the field, optional mic slot), `LanguageDropdown` (four options, each in its own script) and `GoogleButton`. Theme and `t()` only; each has `accessibilityLabel` and `accessibilityRole`.
**Acceptance:**
- [ ] BigButton is 60 dp tall, full width, pill-shaped; outline variant has an ink border; ink text on accent.
- [ ] TextField shows its error text under the field and exposes it to accessibility.
- [ ] LanguageDropdown calls `onChange` with `hinglish | hi | en | bn`.
**Verify:** `npm test -- components/auth`
**Dependencies:** T2, T3
**Files:** `src/components/{BigButton,TextField,LanguageDropdown,GoogleButton}.tsx`, `__tests__/components/auth.test.tsx`
**Scope:** M

#### Task 6: List and Home components
**Description:** `NotebookRow`, `StatCard`, `AlertCard` (with "N aur" link), `StatusPill` (icon + word for sent / delivered / pending / low / paid) and `SuggestionChip`.
**Acceptance:**
- [ ] NotebookRow shows title, big tabular figure, optional status dot + word, optional small action; each touch target is at least 56 dp.
- [ ] StatusPill always renders a word (test checks every kind).
- [ ] AlertCard renders one action and an optional "2 aur" link.
**Verify:** `npm test -- components/list`
**Dependencies:** T2, T3, T4 (icons)
**Files:** `src/components/{NotebookRow,StatCard,AlertCard,StatusPill,SuggestionChip}.tsx`, `__tests__/components/list.test.tsx`
**Scope:** M

### Checkpoint A: Foundation (after T1–T6)
- [ ] `npm test`, `npm run typecheck`, `npm run lint` pass.
- [ ] Components render with DESIGN tokens only (no hex values in components).
- [ ] Quick review with Aditi of the component look (a screenshot from a test render or the device, if available).

### Phase 2: Login and sign up (SPEC §5.0)

#### Task 7: Auth types, validation and error mapping
**Description:** Pure logic, test first. `src/auth/types.ts` (`AuthUser`, `AuthResult`, `ShopProfile`, `AppLanguage`, `AuthService`), `validation.ts` (`validateSignUp`, `validateLogin`, `normalisePhone`) and `errors.ts` (Firebase code → message key, per SPEC A6).
**Acceptance:**
- [ ] Every SPEC §5.0 field rule is covered: phone with `+91` / `0` / 9 digits / starting 5; GSTIN empty / valid / lowercase / malformed; email; password under 6.
- [ ] Every A6 code maps to its key; unknown codes map to the generic key.
**Verify:** `npm test -- auth/validation auth/errors`
**Dependencies:** T1
**Files:** `src/auth/{types,validation,errors}.ts`, `__tests__/auth/{validation,errors}.test.ts`
**Scope:** S

#### Task 8: AuthGate and fake auth service
**Description:** `fakeAuthService` (in memory; can be made to fail with a given code), the `AuthProvider` / `useAuth` hook exposing `loading | signedOut | needsProfile | ready`, and the config flags `USE_FAKE_AUTH`, `USE_FAKE_VOICE` and `GOOGLE_WEB_CLIENT_ID`. `App.tsx` renders a placeholder per state; the existing app shows when `ready`.
**Acceptance:**
- [ ] Signed out → auth placeholder; signed in without a profile → needsProfile; with a profile → the existing app.
- [ ] `signOut()` returns to signedOut.
- [ ] The UI language follows `profile.preferred_language` when ready.
**Verify:** `npm test -- auth/gate`
**Dependencies:** T3, T7
**Files:** `src/auth/{fakeAuthService,AuthProvider}.tsx`, `src/config.ts`, `App.tsx`, `__tests__/auth/gate.test.tsx`
**Scope:** M

#### Task 9: Login and Sign up screens
**Description:** The two screens from SPEC §5.0, with switch links that carry the email over, a language switch at the top, field validation (A7), a busy state (A8), friendly errors (A6) and "Is email se account pehle se hai → Login" with the email prefilled.
**Acceptance:**
- [ ] Empty submit shows field errors, focuses the first bad field, and creates no account.
- [ ] Links switch both ways and keep the typed email; a double tap creates one account.
- [ ] A valid sign-up writes the profile (fake) and reaches `ready`.
**Verify:** `npm test -- screens/auth`
**Dependencies:** T5, T8
**Files:** `src/screens/auth/{LoginScreen,SignUpScreen}.tsx`, `src/navigation/AuthStack.tsx`, `__tests__/screens/auth.test.tsx`
**Scope:** M

#### Task 10: Complete profile and the Google flow (fake)
**Description:** `CompleteProfileScreen` (sign-up fields minus email and password, prefilled with the Google name). `signInWithGoogle` on the fake returns a user with no profile the first time.
**Acceptance:**
- [ ] First Google sign-in → Complete profile → ready. Second → ready directly.
- [ ] A failed profile write after sign-up lands on Complete profile with the typed values (A1).
**Verify:** `npm test -- screens/auth`
**Dependencies:** T9
**Files:** `src/screens/auth/CompleteProfileScreen.tsx`, `src/auth/fakeAuthService.ts`, `src/navigation/AuthStack.tsx`, test file
**Scope:** S

### Checkpoint B: Auth (after T7–T10)
- [ ] All tests pass; the auth flow works end to end with fake auth.
- [ ] Aditi reviews the Login / Sign up look and wording.

### Phase 3: Voice core (demo priority 1–3)

#### Task 11: Data layer for all screens (contract first)
**Description:** Add every endpoint from SPEC §11.3 to `RestApi`.
- **Live in `rest.ts` (they exist on the server):** `getInventory`, `scanBill` (JSON `image_b64`), plus the existing `getAlerts`, `confirmOrder`, `cancelOrder`.
- **Mock only for now (gaps):** `getSummary`, `getItem`, `stockIn`, `getKhata`, `getCustomer`, `addKhataEntry`, `getOrders`, `markDelivered`, `undo`, `getSuppliers`, `addSupplier`. Their types go in `src/api/appTypes.ts`.
- **Mirrors of existing backend schemas** (`InventoryResponse`, `SkuInventory`, `BillScanResponse`, `Invoice`, `InvoiceItem`) are *added* to `protocol.ts`. This is additive and matches the server; approved with this plan update.
- **REST errors:** non-2xx becomes `ApiError` with kind `not_found` (404), `conflict` (409), `bad_input` (400/422), `server` (5xx) or `network` (fetch failed). The server's `detail` text is never shown.
- **Mock matches the real server:** no `user` transcript echo for `text_input`; `/alerts` returns every item with a severity; bill scan updates stock at once and returns one unmatched name; confirm/cancel of an unknown draft rejects with `not_found`.
- **App adds the user bubble:** `sendText` dispatches a local `user_text` action, so the shopkeeper's sentence shows with mock and real server alike.
- **Mock intents** answer the chip and demo sentences by keyword: atta query; "2 atta udhaar" sale → STOCK_UPDATED + khata 450 → 650; cheeni + tel order → ORDER_DRAFT_CREATED; "bill scan karo".
- **Config:** `API_URL` / `WS_URL` default to `10.0.2.2:8080` on Android and `localhost:8080` elsewhere.
**Acceptance:**
- [ ] Every mock method returns seeded data shaped like the server's (inventory: 28 items with `sku_id`, `name`, `current_qty`, `unit`, `reorder_threshold`, `days_left`…; Sharma ji 450).
- [ ] Typed "Gupta ji ko 20 kilo cheeni aur 15 litre tel ka order" produces the ₹2,955 draft; the atta question gets a stock reply; the typed sentence appears once as a user bubble.
- [ ] `ApiError` kinds are covered by tests with a stubbed `fetch` (404, 409, 400, 500, network failure).
- [ ] Manual: with the backend running on 8080 and `USE_MOCK=false`, `getAlerts`, `getInventory` and a confirm on a fake draft (expect `not_found`) work from a Node script or test.
**Verify:** `npm test -- mockBackend rest session`
**Dependencies:** T1
**Files:** `src/api/{protocol,appTypes,rest,transport}.ts`, `src/api/mock/{mockBackend,fixtures}.ts`, `src/state/session.ts`, tests
**Scope:** M–L (if it grows past one session, split into 11a live REST + errors + user bubble, and 11b-mock gap endpoints + intents)

#### Task 11b: Reconnect and keep the conversation
**Description:** In `wsTransport`, pass `?session_id=` (generated once per app launch) and reconnect after an unexpected close with backoff (1, 2, 4, 8, max 15 s). Expose a `reconnecting` status. The UI shows "Parchi se judna nahi ho paya, phir se jod rahe hain…" (new i18n key in all four files) and never the close code (SPEC V10).
**Acceptance:**
- [ ] With a fake WebSocket: close code 1006 → status `reconnecting` → retries at the backoff delays (fake timers) → `open` again with the same `session_id`.
- [ ] A deliberate `close()` does not reconnect.
- [ ] Manual: against the real server without a Gemini key, the app shows the reconnect message instead of hanging.
**Verify:** `npm test -- wsTransport`
**Dependencies:** T3, T11
**Files:** `src/api/wsTransport.ts`, `src/api/transport.ts`, `src/i18n/*.json`, `__tests__/wsTransport.test.ts`
**Scope:** S

#### Task 12: Navigation shell
**Description:** RootStack (the Tabs screen plus modal routes: Listening, BillScan, ScanReview, Settings, Suppliers), bottom tabs Bolo / Maal / Khata / Order with icons and labels from i18n, placeholder tab screens, `FloatingMic` on Maal / Khata / Order, and a Settings stub with Log out. The old Talk, Alerts and Inbox routes are removed; the old Confirm screen stays as a modal until T16.
**Acceptance:**
- [ ] Four tabs with icon + word, 32 dp icons; the floating mic shows on three tabs and not on Bolo.
- [ ] Log out from Settings returns to Login.
- [ ] Old screens deleted: `TalkScreen`, `AlertsScreen`, `InboxScreen`.
**Verify:** `npm test`, `npm run typecheck`
**Dependencies:** T4, T6, T8
**Files:** `src/navigation/{RootStack,Tabs}.tsx`, `src/components/FloatingMic.tsx`, `src/screens/settings/SettingsScreen.tsx` (stub), `App.tsx`
**Scope:** M

#### Task 13: Home / Bolo
**Description:** SPEC §5.2: greeting with the profile name, a single alert strip (`getAlerts`, filtered to `critical` / `warning`, lowest `days_left` first; the server's English `festival_banner` is ignored), two StatCards (`getSummary`), a 120 dp mic placeholder button and three rotating chips. Refreshes on `STOCK_UPDATED`.
**Acceptance:**
- [ ] H1, H5 (alert strip shows or is absent; cards in lakh format). Items with severity `ok` never appear; "N aur" counts only the other critical / warning items.
- [ ] H3 chip sends its sentence through `sendText`; H2 "Order karo" sends "Atta ka order karo".
- [ ] H4 after the mock sale event, the cards and alert update in place.
**Verify:** `npm test -- screens/home`
**Dependencies:** T6, T11, T12
**Files:** `src/screens/home/HomeScreen.tsx`, `src/hooks/useHomeData.ts`, `__tests__/screens/home.test.tsx`
**Scope:** S

#### Task 14: Voice interfaces and the `useVoiceTurn` state machine
**Description:** `SpeechRecognizer` and `Speaker` interfaces (SPEC §11.1), `fakeSpeechRecognizer` and `fakeSpeaker`, and the `useVoiceTurn` hook: idle → listening (partials) → thinking (after the final text is sent) → speaking (reply read aloud) → idle. Handles cancel, 6 s silence, permission errors and tapping during speech. Test first.
**Acceptance:**
- [ ] Partial → final calls `sendText` exactly once; cancel sends nothing.
- [ ] 6 s with no speech → `noSpeech` state with the retry message key (fake timers).
- [ ] An assistant transcript triggers `speak` at the profile's voice rate; tapping during speaking calls `stop` and returns to listening.
**Verify:** `npm test -- voice`
**Dependencies:** T3 (locales)
**Files:** `src/voice/{speech,speaker,fakeSpeechRecognizer,useVoiceTurn}.ts`, `__tests__/voice/useVoiceTurn.test.ts`
**Scope:** M

#### Task 15: MicButton, ChatBubble and the Listening overlay
**Description:** `MicButton` (sizes 72 and 120, states idle / listening / thinking / speaking, haptic tick, reduce-motion aware), `ChatBubble` (with 🔊 replay), and the Listening modal: ink background, live transcript, state label, sound wave from the volume level, ✕ Band karo, no-speech message and the permission card. Wire Home's mic and the floating mic to it.
**Acceptance:**
- [ ] With the fake recognizer: partial text appears live; the final text becomes a user bubble (added by the app); the mock reply appears and `fakeSpeaker.speak` is called.
- [ ] When the turn brings `audio_chunk` frames, a fake `AudioIO` gets `play()` for each and `fakeSpeaker.speak` is **not** called; an `interrupted` frame or a mic tap calls `flush()`.
- [ ] ✕ Band karo closes without sending; the permission-denied card shows "Mic ki permission chahiye" with a settings button and "Likh kar bhejo".
- [ ] Mic animation is off when reduce motion is on.
**Verify:** `npm test -- screens/listening`
**Dependencies:** T12, T13, T14
**Files:** `src/components/{MicButton,ChatBubble}.tsx`, `src/screens/home/ListeningScreen.tsx`, `__tests__/screens/listening.test.tsx`
**Scope:** M

#### Task 16: ConfirmSheet
**Description:** SPEC §5.4 with `@gorhom/bottom-sheet`: opens on `ORDER_DRAFT_CREATED` from any screen, read aloud on open, 🔊 replay, Haan (tap) → confirm → success banner "Order bhej diya ✓ · WhatsApp par Sharma ji ko" + vibration; Nahi → cancel → Listening asks "Kya badalna hai?". A spoken "haan" goes through `text_input`. Generic enough for C7 (message preview). Delete `ConfirmScreen` and `OrderSummary`.
**Acceptance:**
- [ ] C1, C2, C3 with the mock demo draft (₹2,955, savings pill shows the draft's value).
- [ ] C5 a double tap confirms once; C6 a failed confirm (`not_found`, `conflict`, `network`) shows a friendly message with "Phir se banao", never the server's `detail`.
- [ ] C4 Nahi reopens Listening with "Kya badalna hai?".
**Verify:** `npm test -- screens/confirm`
**Dependencies:** T4, T5, T15
**Files:** `src/components/ConfirmSheet.tsx`, `src/screens/order/ConfirmHost.tsx`, `App.tsx` / RootStack, `__tests__/screens/confirm.test.tsx`
**Scope:** M

### Checkpoint C: Voice demo path (after T11–T16)
- [ ] `__tests__/App.test.tsx` rewritten as the SPEC §15 flow test: sign up → Home → speak the order (fake voice) → ConfirmSheet → Haan → success banner. Passes.
- [ ] typecheck, lint and tests pass.
- [ ] **Live REST check:** with Rohit's server on 8080 and `USE_MOCK=false`, Home's alert strip and Maal data load from the real `/alerts` and `/inventory`. (Voice stays on the mock until the Gemini key arrives.)
- [ ] Review with Aditi; on a device if the toolchain is ready.

### Phase 4: Lists and bill scan (demo priority 4–5, then Should)

#### Task 17: Maal list
**Description:** SPEC §5.5 list: NotebookRows, low stock first with "Kam hai" + Order, search with a mic (fills the search box via `useVoiceTurn` in dictation mode), a camera button to Bill scan, refresh on `STOCK_UPDATED`.
**Acceptance:**
- [ ] M1 atta is at the top with "Kam hai"; M3 row Order sends "Atta ka order karo".
- [ ] M2 typing filters the list.
- [ ] M4 the stock event changes atta 6 → 4 in place.
**Verify:** `npm test -- screens/maal`
**Dependencies:** T11, T12, T15
**Files:** `src/screens/maal/MaalListScreen.tsx`, `src/hooks/useInventory.ts`, `__tests__/screens/maal.test.tsx`
**Scope:** S

#### Task 18: UndoToast and Item detail
**Description:** `UndoToast` (10 s, "Likh diya ✓ · Undo") with a `useUndoable(action, undo)` helper; Item detail with stock, last price and supplier, 7-day bar row, Maal aaya (asks the quantity, saves, toast) and Order karo.
**Acceptance:**
- [ ] M5 Maal aaya saves at once and shows the toast; Undo restores the count; the toast hides after 10 s.
- [ ] The 7-day row is plain bars with labels, not a chart.
**Verify:** `npm test -- screens/maal components/undo`
**Dependencies:** T17
**Files:** `src/components/UndoToast.tsx`, `src/hooks/useUndoable.ts`, `src/screens/maal/ItemDetailScreen.tsx`, tests
**Scope:** M

#### Task 19: Bill scan camera (fake camera first)
**Description:** BillScan modal: a frame guide, guidance text and voice lines, a big "Photo lo" shutter, the camera permission card. Behind a `Camera` seam, so Jest and the mock use a fake that returns a sample photo. Sends it to `scanBill` as base64 JSON.
**Acceptance:**
- [ ] B1 permission denied shows the friendly card with a settings link.
- [ ] B2 shutter → "Samajh raha hoon…" → navigates to Scan review with the result.
- [ ] A `bad_input` error (server 400: empty or unreadable photo) shows "Photo saaf nahi aayi, phir se lijiye" and keeps the camera open.
- [ ] "bill scan karo" spoken (mock intent) opens the screen.
**Verify:** `npm test -- screens/scan`
**Dependencies:** T11, T12, T15
**Files:** `src/screens/scan/BillScanScreen.tsx`, `src/scan/camera.ts` (seam + fake), test
**Scope:** S

#### Task 20: Scan review ("what was added" + Undo)
**Description:** SPEC §5.8 current flow, because the server restocks as soon as it reads the bill. Title "Ye maal stock mein daal diya ✓" with supplier and bill total; one NotebookRow per `invoice.items` line; `unmatched_items` names in `warningBg` with "Ye samajh nahi aaya, check karein" and **Khud likho** (opens Maal aaya for that item); buttons **Theek hai** and **Undo** (`undo`, mock for now). Keep the row component editable-ready so the DESIGN "review first" flow can return when Rohit adds a preview mode.
**Acceptance:**
- [ ] B3 the mock's unmatched item is highlighted with Khud likho.
- [ ] B4 the Maal tab already shows the new stock; Undo restores the old counts and shows "Wapas kar diya".
**Verify:** `npm test -- screens/scan`
**Dependencies:** T18, T19
**Files:** `src/screens/scan/ScanReviewScreen.tsx`, test
**Scope:** S

### Checkpoint D: Must items done (after T17–T20)
- [ ] Every SPEC §16 "Must" item works in tests.
- [ ] **Cut line:** if time is short, record the demo from here; T21–T27 shrink to plain lists.

#### Task 21: Order list and detail
**Description:** SPEC §5.7: rows merged from the session inbox and `getOrders`, de-duplicated by `order_id`, with StatusPills; Order detail with the price comparison and channel; Maal aa gaya → `markDelivered` → UndoToast.
**Acceptance:**
- [ ] O1 after Haan, two "Bheja gaya" rows: Gupta Traders ₹840 (call) and Sharma Wholesale ₹2,115 (WhatsApp).
- [ ] O2 detail shows current vs last price per line; O3 delivered + Undo.
**Verify:** `npm test -- screens/order`
**Dependencies:** T16, T18
**Files:** `src/screens/order/{OrderListScreen,OrderDetailScreen}.tsx`, test
**Scope:** S

#### Task 22: Khata list, customer detail and Yaad dilao
**Description:** SPEC §5.6: list sorted by amount owed, relative dates; ledger detail; Udhaar likho / Paisa mila (prompt via Listening, save, UndoToast); Yaad dilao through ConfirmSheet with a message preview.
**Acceptance:**
- [ ] K1 sorted largest first; K2 Sharma ji ₹650 after the demo sale.
- [ ] K3 Yaad dilao never sends without Haan; K4 entries show UndoToast.
**Verify:** `npm test -- screens/khata`
**Dependencies:** T16, T18
**Files:** `src/screens/khata/{KhataListScreen,CustomerDetailScreen}.tsx`, test
**Scope:** M

#### Task 23: Real Firebase auth
**Description:** Install `@react-native-firebase/app`, `/auth`, `/firestore` and `@react-native-google-signin/google-signin`. Implement `firebaseAuthService`, add `docs/firestore.rules`, the Gradle Google-services plugin, `google-services.json` in `.gitignore`, and Jest mocks. Switch with `USE_FAKE_AUTH=false`.
**Acceptance:**
- [ ] Tests still pass (Firebase mocked).
- [ ] **Device (needs Aditi's Firebase project):** sign up creates the user and `users/{uid}`; login, Google, staying signed in and log out work.
- [ ] `google-services.json` is git-ignored and not committed.
**Verify:** `npm test`; manual on the emulator
**Dependencies:** T10; Firebase project from Aditi *(asks first: native packages)*
**Files:** `package.json`, `src/auth/firebaseAuthService.ts`, `docs/firestore.rules`, `android/build.gradle` + `android/app/build.gradle`, `.gitignore`
**Scope:** M

#### Task 24: Real speech-to-text and text-to-speech
**Description:** Install `@react-native-voice/voice`, `react-native-tts` and `react-native-permissions`. Implement `nativeSpeechRecognizer` and `ttsSpeaker`, the Android mic permission, and the "open settings" link. Switch with `USE_FAKE_VOICE=false`. **Highest technical risk:** check New Architecture support first; if a library fails, stop and ask before switching.
**Acceptance:**
- [ ] **Device:** speaking Hindi, Hinglish, English and Bengali types words live; the reply is read aloud in the chosen language and speed.
- [ ] Permission denied → the friendly card; the typed path still works.
- [ ] Tests still pass with native mocks.
**Verify:** `npm test`; manual on the emulator or phone
**Dependencies:** T15; Android toolchain from Aditi *(asks first: native packages)*
**Files:** `package.json`, `src/voice/{nativeSpeechRecognizer,ttsSpeaker}.ts`, `android/app/src/main/AndroidManifest.xml`, `jest.setup.js`
**Scope:** M

#### Task 24b: Gemini reply audio from the real server
**Description:** Real `AudioIO.play` / `flush` with `react-native-audio-api`: decode base64 PCM16 24 kHz mono chunks, queue them gaplessly, report "playback done" so the Listening overlay knows when Parchi has finished, and flush instantly on `interrupted` or a mic tap. Check New Architecture support first; if it fails, stop and ask (fallback: phone text-to-speech, which already works).
**Acceptance:**
- [ ] **Device + Gemini key:** asking "Atta kitna bacha hai?" plays Gemini's voice without gaps; the phone's text-to-speech stays silent for that turn.
- [ ] Tapping the mic mid-reply stops the sound within about 200 ms.
- [ ] Tests still pass with the native module mocked; the no-op `AudioIO` remains the default for the mock.
**Verify:** `npm test`; manual on the emulator or phone against the real server
**Dependencies:** T15; Android toolchain; Rohit's Gemini key or deployed URL *(asks first: native package)*
**Files:** `package.json`, `src/audio/nativeAudio.ts`, `src/audio/audio.ts`, `jest.setup.js`
**Scope:** S–M

#### Task 25: Real camera
**Description:** `react-native-vision-camera` behind the T19 camera seam, camera permission in the manifest.
**Acceptance:**
- [ ] **Device:** the frame guide shows the live camera; the shutter sends a real photo to the backend (or the mock).
- [ ] Tests still pass.
**Verify:** manual on the emulator or phone
**Dependencies:** T19; Android toolchain *(asks first: native package)*
**Files:** `package.json`, `src/scan/camera.ts`, `AndroidManifest.xml`, `jest.setup.js`
**Scope:** S

#### Task 26: Settings
**Description:** SPEC §5.9: Bhasha (four languages, saves `preferred_language`), Parchi ki awaaz (0.8 / 1.0 / 1.2), Text ka size with a live preview (device storage via `@react-native-async-storage/async-storage`), Suppliers link, Madad → Listening, Log out.
**Acceptance:**
- [ ] Changing the language switches the UI at once and survives a restart (fake auth persists the profile).
- [ ] Text size applies across screens and persists; the preview line updates live.
**Verify:** `npm test -- screens/settings`
**Dependencies:** T12, T14 *(asks first: async-storage)*
**Files:** `src/screens/settings/SettingsScreen.tsx`, `src/settings/useAppSettings.ts`, test
**Scope:** S

#### Task 27: Onboarding-lite and Suppliers list
**Description:** SPEC §5.1: the skippable suppliers step after first sign-up ("Aap kisse maal mangwate ho?", add by voice, big Baad mein), the closing line spoken, `onboarded: true`. Reuse the list as the Suppliers screen (SPEC §5.10).
**Acceptance:**
- [ ] Shown once per account; Baad mein reaches Home in one tap; the closing line is spoken.
- [ ] Suppliers screen lists the mock suppliers.
**Verify:** `npm test -- screens/onboarding`
**Dependencies:** T10, T15, T26
**Files:** `src/screens/onboarding/SuppliersStepScreen.tsx`, `src/screens/settings/SuppliersScreen.tsx`, `src/auth/AuthProvider.tsx`, test
**Scope:** S

### Phase 5: Finish

#### Task 28: Cleanup, full flow test and docs
**Description:** Remove the `legacy` theme aliases and any leftover old components; extend the flow test to cover the SPEC §18 demo path (sale → Maal 4, Khata ₹650; order → Order tab rows; bill scan → apply). Copy the team contract spec into `docs/SPEC.md`. Update `README.md` with run steps (mock vs live, fake vs real auth and voice) and the backend gap list for Rohit.
**Acceptance:**
- [ ] No hex values or raw strings in `src/screens` (grep check).
- [ ] The flow test covers the full demo path and passes.
- [ ] typecheck, lint and tests pass.
**Verify:** `npm run typecheck && npm run lint && npm test`; `grep -rn "#[0-9A-Fa-f]\{6\}" src/screens` is empty
**Dependencies:** all earlier tasks
**Files:** `src/theme.ts`, `__tests__/App.test.tsx`, `docs/SPEC.md`, `README.md`
**Scope:** M

#### Task 29: Device pass and demo video
**Description:** Run the SPEC §15 manual checklist on the emulator or a phone: real Firebase, four languages by voice, camera, font scale 1.3×, reduce motion. Point at Rohit's server (`USE_MOCK=false`) if it is live; otherwise record on the mock. Record the 1–2 minute video along the SPEC §18 demo path.
**Acceptance:**
- [ ] Every SPEC §18 box is ticked on a device.
- [ ] Video recorded.
**Verify:** manual
**Dependencies:** T28; Android toolchain and Firebase from Aditi
**Scope:** S (but time-boxed; leave at least 2 hours)

### Checkpoint E: Complete
- [ ] SPEC §18 success criteria all met.
- [ ] Aditi approves before committing or sharing.

### Could (only if time remains)
Bundled Noto fonts (Devanagari, Bengali) + Kalam · offline queue with NetInfo · camera auto-capture · phone-contact picker for suppliers · Phase B Gemini Live audio and barge-in.

## Parallel work

Aditi is the only frontend developer, but after T11 and T12 these are independent and could run as separate sessions if wanted: **T17–T18 (Maal)**, **T19–T20 (Bill scan)**, **T21 (Order)**, **T26 (Settings)**. T22 waits for T16 (ConfirmSheet). T23–T25 and T24b (real native pieces) each touch `package.json` and `jest.setup.js`, so they go one at a time.

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| No Java 17 / Android Studio yet, so nothing has been built on a device | **High** | Everything is built on fakes with Jest. Native tasks (T23–T25) and the device pass are last. Aditi installs the toolchain today; a first `npm run android` of the plain app as soon as it's ready, to catch Gradle problems early. |
| `@react-native-voice/voice` (or tts / vision-camera / reanimated) may not support RN 0.88's New Architecture | **High** | Check each package during T4 / T24 before writing code; the interfaces let us swap libraries without touching screens. Ask before switching. |
| Rohit's server exists (5 Dec) but live voice needs his Gemini key; the gap endpoints are still missing | Med | REST is tested against the real server from Checkpoint C. Voice and gap screens stay on the mock, which understands the demo sentences (T11); the video can be recorded on the mock. Key, preview mode and gap list go to Rohit now. |
| `react-native-audio-api` may not work with RN 0.88's New Architecture, or chunks may play with gaps | Med | It's a *Should* (T24b), done after the voice path works; the phone's text-to-speech is the fallback, already behind the same rule. |
| Bill scan can't be reviewed before stock changes | Low | "What was added + Undo" flow (SPEC §2, T20) until the backend adds a preview mode. |
| Too much for one day (31 tasks) | **High** | Checkpoint D is the cut line: Must items first; Khata, Order and Settings become plain lists; Could items dropped. |
| Hindi and Bengali strings may read oddly | Low | A native reader checks before the video (SPEC §20 Q5). |
| Firebase project not created in time | Med | `USE_FAKE_AUTH=true` keeps the demo working; the video can show sign-up on fake auth. |

**T4 compatibility notes (5 Dec):**

| Package | Installed | RN 0.88 / New Architecture | Notes |
|---|---|---|---|
| `@react-navigation/bottom-tabs` | 7.22.0 | JS only; peers match native 7.5 / screens 4.x | — |
| `react-native-reanimated` | 4.8.1 | **Yes**: its `compatibility.json` lists RN 0.87–0.89 (Fabric) for 4.8.x | v4 is New-Architecture-only (fine here). Jest uses its resolver + `setUpTests()` |
| `react-native-worklets` | 0.14.1 | **Yes**: 0.14.x lists RN 0.87–0.89 | Required by Reanimated 4; Babel plugin `react-native-worklets/plugin` (last) |
| `react-native-gesture-handler` | 3.5.1 | Peer `*`; current major | v3's `GestureDetector` still accepts the classic `Gesture.*()` objects (delegates to the legacy detector), and still exports `TextInput`, which bottom-sheet uses. Fallback if a device problem shows up: the maintained `2.33.1` ("legacy" tag) |
| `@gorhom/bottom-sheet` | 5.2.14 | Peers allow GH ≥ 2.16 and Reanimated ≥ 4 | Tested upstream on GH 2.20 / Reanimated 3.19, so **verify the sheet on a device first** (T16). Jest uses its mock (needs `__esModule`) |
| `@react-native-vector-icons/material-icons` | 14.0.0 | Autolinked (ships its own Android `build.gradle` for fonts) | The old `react-native-vector-icons` package is deprecated; this is the same project's per-family package. Use the `/static` import. Material Symbols Rounded isn't published for RN, so Material Icons (filled) is the closest match (DESIGN §3.4 allows this) |

Not yet verified natively (no Android toolchain): gesture feel, animation frames, sheet physics, icon font. A Metro release bundle for Android builds cleanly.

## Open questions (from SPEC §20)
1. Which gap endpoints can Rohit add before the demo?
2. ₹145 or ₹105 savings? (The app shows what the backend sends.)
3. Who reviews the Hindi and Bengali strings?
4. Which Google Cloud project owns Firebase?
5. When can Rohit share the Gemini key or the deployed Cloud Run URL, and which Live model works?
6. Can bill scan get a preview mode (and quantity/price for unmatched items)?
7. Does the final assistant transcript carry the whole reply? (Check once voice works.)
8. Can `/alerts` drop or translate its English banner?
