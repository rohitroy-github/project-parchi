# Spec: Parchi app (frontend)

> **Status:** v2.1, approved 5 Dec; updated the same day for the backend's real server (commit `437d9a1`, Phase 3–4). Prototype and video due **Sun 6 Dec 2026**.
> **Repo:** `Parchi-Frontend` (React Native CLI). The backend is Rohit's separate repo, `Parchi-Backend`.
> **Design source:** [`docs/DESIGN.md`](docs/DESIGN.md) ("Notebook & Ink") decides how things look and feel. This spec follows it section by section and adds behaviour, data and acceptance criteria. Where the two differ, the difference is listed in §2 and nowhere else.
> **App ↔ backend contract:** `src/api/protocol.ts`, which mirrors the backend's `app/schemas/protocol.py`.

---

## 1. Objective and users

**What:** a voice-first app that gives a kirana shopkeeper an inventory team: stock (Maal), customer credit (Khata), stock-out alerts and best-price supplier orders. Everything can be done by speaking Hinglish, Hindi, English or Bengali. Tagline: *Kagaz chhodo, Parchi ko bolo.*

**Who** (DESIGN §1):
- runs a small shop alone or with a helper; busy, interrupted, often one-handed
- uses WhatsApp, YouTube and UPI, but not forms, menus or English business terms
- works in a noisy, bright shop on a low-to-mid-range Android phone

**They must feel:** "This is just like my notebook, except it listens to me and does the work."

**Success for 6 Dec:** the DESIGN §11 demo path runs on an Android phone or emulator, from sign-in to order sent (§18).

**Design principles** (DESIGN §2, in priority order; every screen below is checked against them):
1. Voice first, tap second, type never (typing only for sign-up and corrections).
2. One big thing per screen.
3. Looks like a notebook, not software.
4. Nothing is final until "haan": ConfirmSheet for orders, messages and money; Undo for simple logs.
5. Words and icons always together.
6. Big, bold, high contrast.
7. Forgiving: no dead ends, no error codes.
8. Calm: few colours, few animations, no pop-ups.

---

## 2. Where this spec differs from DESIGN.md

| DESIGN.md says | This spec does | Why |
|---|---|---|
| Onboarding step 3: phone number + OTP (§5.1) | **Sign up** with email + password, or **Google** sign-in. The phone number is collected at sign-up and stored on the profile. | Aditi's requirement; OTP needs SMS billing setup |
| Onboarding step 2: say the shop name (§5.1) | Shop name is a sign-up field, and the field has a mic button (speech-to-text fills it) | Sign-up already collects it; the mic keeps "voice first" |
| Languages: Hinglish, Hindi, English (§9, §10) | **Hinglish (default), Hindi, English, Bengali** | Aditi's list; Bengali covers Kolkata, the backend's default city |
| Live transcript and replies from Gemini Live (§5.3, §10) | **Phase A (now):** the phone's speech-to-text types the live transcript; the final sentence goes to the backend as `text_input`. Replies are shown as text and heard as **Gemini's own voice** (the backend sends 24 kHz audio) when connected to the real server, or the phone's text-to-speech with the mock. **Phase B (later):** stream mic audio to Gemini Live instead of phone speech-to-text, so talking over Parchi interrupts it. | The phone's speech-to-text types words live on screen; the backend only answers in audio + text (`response_modalities=["AUDIO"]`), so playing its audio sounds best. The `SpeechRecognizer`, `Speaker` and `AudioIO` interfaces (§11.1) keep each piece swappable |
| Bill scan: review the rows, then "Sab sahi hai, stock mein daalo" (§5.8) | **Until the backend has a preview mode:** the backend adds stock as soon as it reads the bill, so Scan review shows *what was added*, highlights items it couldn't match, and offers **Undo** | The backend's `/bills/scan` restocks immediately and returns unmatched items as names only (§20) |
| Festival / demand banner | Not shown as sent; the backend's banner text is English ("Demand spike detected…"). The app shows its own translated line only when an alert has an `uplift_note` | DESIGN §9, §12: no English jargon |
| Confirm card savings: "₹105 sasta" (§5.4) | Shows whatever the backend sends. The seed data gives **₹145**. | Team decision pending (§20) |
| Fonts: Noto Sans + Devanagari (§3.2) | + **Noto Sans Bengali** | Fourth language |

Nothing else in DESIGN.md is overridden. If a later change contradicts it, add a row here first.

---

## 3. Theme and type (DESIGN §3)

`src/theme.ts` holds every colour, size and spacing value. It replaces the current navy/orange theme with DESIGN §10's starter file, unchanged, plus `formatInr` and font names:

```ts
export const colors = {
  paper: '#FBF6EA', card: '#FFFDF7', ink: '#1C2541', inkSoft: '#4A4F63',
  inkMuted: '#6E6A5C', marigold: '#F2A541', marigoldDeep: '#9A5212',
  rule: '#E6DCC3', success: '#2E7D4F', danger: '#B3261E', warningBg: '#FCEBD3',
};
export const type = {
  display: { fontSize: 34, fontWeight: '700' }, title: { fontSize: 26, fontWeight: '700' },
  heading: { fontSize: 22, fontWeight: '600' }, body: { fontSize: 18, fontWeight: '400' },
  label: { fontSize: 16, fontWeight: '600' }, caption: { fontSize: 16, fontWeight: '400' },
};
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { card: 16, pill: 30 };
export const touch = { min: 56, button: 60, micFloating: 72, micHome: 120 };
```

**Rules every screen must pass** (checked in review and in §18):
- Screen side padding 16 dp. Touch targets at least 56 × 56 dp. Primary buttons full width and 60 dp tall, in the bottom half of the screen.
- Text at least 16 sp; main content 18 sp. Numbers use tabular figures (`fontVariant: ['tabular-nums']`).
- Only one marigold element per screen (usually the mic). Ink text on marigold, never white.
- Never colour alone: every status has a word or icon too. Body text contrast at least 4.5:1.
- Cards: radius 16, `rule` border, no or very soft shadow. Buttons and chips: pill radius 30. Mic: circle.
- Layouts grow with the phone's font size (tested at 1.3×) and wrap instead of clipping.

**Fonts:** Noto Sans, Noto Sans Devanagari, Noto Sans Bengali, and Kalam for the tagline and the notebook header only. Bundling is a *Could* (§16); the system font is used until then.

**Icons:** Material icons (rounded, filled) via `react-native-vector-icons`, 28 dp by default and 32 dp in tabs, always with a text label. Use everyday objects: sack or box for stock, notebook for khata, truck for orders, camera for bill scan.

---

## 4. App structure (DESIGN §4)

```
App
└─ AuthGate (Firebase auth state + users/{uid} profile)
   ├─ signed out ─────────► AuthStack: Login ⇄ SignUp
   ├─ signed in, no profile ► CompleteProfile
   ├─ signed in, first run ─► Onboarding-lite (suppliers step, skippable)
   └─ ready ───────────────► SessionProvider (backend link)
                              └─ RootStack
                                 ├─ Tabs: Bolo · Maal · Khata · Order   (+ floating mic on every tab)
                                 │   each tab is a small stack: list → detail
                                 └─ Modals: Listening · ConfirmSheet · BillScan → ScanReview · Suppliers · Settings
```

**Bottom tabs** (labels go through i18n; Hinglish shown):

| Tab | Label | Icon | Shows |
|---|---|---|---|
| 1 | Bolo | mic | Home: greeting, alert strip, today cards, big mic, chips |
| 2 | Maal | inventory | Stock list → Item detail |
| 3 | Khata | menu_book | Customer credit list → Customer detail |
| 4 | Order | local_shipping | Supplier orders → Order detail |

- **Floating mic:** 72 dp marigold, bottom-right, on Maal, Khata and Order (Home has its own 120 dp mic). It opens Listening.
- No hamburger menu. Settings opens from the profile icon in Home's top bar.

**Screen list and priority** (priority from §16):

| § | Screen | Priority |
|---|---|---|
| 5.0 | Login, Sign up, Complete profile | Must |
| 5.1 | Onboarding-lite | Should |
| 5.2 | Home / Bolo | Must |
| 5.3 | Listening | Must |
| 5.4 | ConfirmSheet | Must |
| 5.5 | Maal + Item detail | Must (list), Should (detail) |
| 5.6 | Khata + Customer detail | Should (simple list) |
| 5.7 | Order + Order detail | Should (simple list) |
| 5.8 | Bill scan + Scan review | Must |
| 5.9 | Settings | Should (simple list) |
| 5.10 | Suppliers | Could |

---

## 5. Screens

Each screen lists its **data source** (see §11.3 for which endpoints exist today) and **acceptance criteria**. A screen with a backend gap uses the mock until the endpoint exists.

### 5.0 Login, Sign up, Complete profile (new; replaces DESIGN onboarding steps 2–3)

Visual: paper background, Kalam tagline at the top, fields as cards with `rule` borders, one ink BigButton, Google as the outline button, a small language switch at the top right.

**Sign up fields:**

| Field | Required | Rule (friendly error under the field if wrong) |
|---|---|---|
| Shopkeeper name | yes | 2–60 characters |
| Shop name | yes | 2–80 characters; field has a mic button that fills it by voice |
| Phone number | yes | 10-digit Indian mobile starting 6–9; `+91` or a leading 0 is allowed and stripped. Number pad. |
| Email | yes | Valid email. Email keyboard, no auto-capitalisation. |
| Password | yes | At least 6 characters (Firebase minimum). Show/hide toggle. |
| Shop GST no. | **optional** | Empty, or a 15-character GSTIN matching `^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`. Auto-uppercased. |
| Preferred language | yes | Dropdown: **Hinglish, हिंदी, English, বাংলা**. Defaults to Hinglish. Choosing one switches the screen language at once and plays a short greeting in that language (DESIGN §5.1 step 1). |
| City | yes | 2–60 characters |

**Login:** email + password, "Continue with Google". A small link at the bottom: "Naya account? **Sign up karein**". Sign up has the reverse: "Pehle se account hai? **Login karein**".

**Complete profile:** shown only after a *first-time* Google sign-in (Google gives no shop details). Same fields as Sign up minus email and password, prefilled with the Google name.

**Acceptance:**
- **A1 Sign up** creates a Firebase email/password user, writes `users/{uid}` (§11.2), then goes to Onboarding-lite. If the profile write fails, the user stays signed in and sees Complete profile prefilled with what they typed.
- **A2 Login** goes to Home if `users/{uid}` exists, otherwise to Complete profile.
- **A3 Google:** account picker → Firebase credential. First time: Complete profile. After that: Home.
- **A4 Switch links** change screens instantly and keep the email typed so far. Back from Login or Sign up exits the app; there is never a blank screen.
- **A5 Stay signed in:** reopening the app goes straight to Home. Log out (Settings) returns to Login.
- **A6 Friendly errors** in the chosen language, never Firebase codes:
  - `auth/email-already-in-use` → "Is email se account pehle se hai. Login karein?" with a button that opens Login, email filled in
  - `auth/invalid-credential`, `auth/wrong-password`, `auth/user-not-found` → "Email ya password galat hai"
  - `auth/network-request-failed` → "Internet nahi hai, phir se koshish karein"
  - `auth/too-many-requests` → "Thodi der baad koshish karein"
  - anything else → "Kuch gadbad hui, phir se koshish karein"
- **A7 Validation** runs on tapping the main button, then live on each field the user edits. The first bad field gets focus. Errors show under fields, never as pop-ups.
- **A8 While submitting:** spinner on the main button, both buttons disabled, a double tap creates one account.
- **A9 Language:** before login, screens use Hinglish unless the switch is changed. After login, the app uses `preferred_language`.

### 5.1 Onboarding-lite (DESIGN §5.1 step 4 and the ending)

Shown once, right after the first sign-up or Complete profile.

- Parchi says and shows: "Aap kisse maal mangwate ho?" Add a supplier by voice ("Gupta Traders, 98xxxxxxx") or pick from phone contacts (*Could*). A big **Baad mein** button skips it.
- Ends with "Bas! Ab bolo kya karna hai." spoken and shown, then lands on Home.
- A single checkbox line for terms, if any; no tutorial longer than one screen.
- **Data:** suppliers are saved through `GET/POST /suppliers` (gap; mock).
- **Acceptance:** shown once per account (flag `onboarded: true` on the profile); Baad mein lands on Home in one tap; the closing line is spoken.

### 5.2 Home / Bolo (DESIGN §5.2)

Top to bottom:
1. **Top bar:** shop name on the left, profile icon on the right (opens Settings). Small greeting: "Namaste, {name} ji".
2. **Alert strip** (only when an alert exists): one AlertCard in `warningBg`, e.g. "⚠ Atta 5 kg — 3 din mein khatam", with one button **Order karo**. If there are more alerts, a "2 aur" link opens the Maal tab filtered to low stock. Never stack cards.
3. **Today cards:** two StatCards side by side: "Aaj ki bikri" ₹4,250 and "Udhaar baaki" ₹12,800.
4. **Mic:** 120 dp marigold circle in the centre of the lower half, label "Dabao aur bolo". Press-and-hold *and* tap-to-start / tap-to-stop both work.
5. **"Aise boliye" chips:** three SuggestionChips under the mic, rotating from a list:
   - "Atta kitna bacha hai?"
   - "Ramesh ka 200 udhaar likho"
   - "Gupta ji ko 20 kilo cheeni ka order"

**Data:** alerts from `GET /alerts` (exists). It returns **every** item with a `severity` (`ok`, `warning`, `critical`); the strip shows only `critical` and `warning`, most urgent first (lowest `days_left`), with "N aur" counting the rest of those. Today cards from `GET /summary` (gap; mock). Both refresh when a `STOCK_UPDATED` event arrives.

**Acceptance:**
- **H1** With the mock: the alert strip shows the atta alert; the cards show the two totals in lakh format.
- **H2** "Order karo" on the alert sends "Atta ka order karo" as if spoken, so the order goes through Listening → ConfirmSheet.
- **H3** Tapping a chip sends that sentence as if spoken and opens Listening in the thinking state.
- **H4** After the demo sale, the atta alert and the Udhaar card update without leaving the screen.
- **H5** No alert means no strip and no empty space.

### 5.3 Listening overlay (DESIGN §5.3)

Full-screen modal over any tab.

- Background dims to `ink`. Big pulsing marigold mic in the centre. Simple sound wave that follows the voice volume.
- **Live transcript** in large `paper`-coloured text, updated as the shopkeeper speaks.
- **State label:** "Sun raha hoon…" → "Samajh raha hoon…" → Parchi's reply appears as a ChatBubble and is read aloud.
- One button at the bottom: **✕ Band karo**.

**Phase A behaviour** (phone speech-to-text; §2):
- **V1** Opening the overlay asks for microphone permission the first time, then starts recognition in the user's language: `hi-IN` for Hinglish and Hindi, `en-IN`, `bn-IN`.
- **V2** Partial results update the transcript (target: words appear within about 0.5 s of being spoken).
- **V3** End of speech: the final text is sent as `{"type":"text_input","text":…}`; the label changes to "Samajh raha hoon…". **The app adds the shopkeeper's bubble itself**: the backend does not echo `text_input` back as a `user` transcript (it only transcribes streamed audio). The mock behaves the same way.
- **V4** The reply streams in as `transcript` frames with `role:"assistant"` (partials, then `is_final`) and is shown as it grows. Sound: with the real server, the `audio_chunk` frames (24 kHz PCM) are played through `AudioIO`; with the mock, the `Speaker` reads the final text aloud. The overlay closes 1.5 s after the reply finishes (`turn_complete` and playback done), unless a `ui_event` opened ConfirmSheet first.
- **V5** "✕ Band karo", or tapping the mic again while listening, stops and sends nothing.
- **V6** Nothing heard for 6 s → "Kuch suna nahi, phir se boliye" with the mic ready.
- **V7** Permission denied → friendly card "Mic ki permission chahiye" with a button that opens the phone's app settings, and a small "Likh kar bhejo" (type instead) link.
- **V8 Interrupting (Phase A):** tapping the mic while Parchi is speaking stops the sound at once (`AudioIO.flush()` or `Speaker.stop()`) and starts listening. An `interrupted` frame from the backend also flushes playback. **Phase B:** true barge-in by speaking over Parchi.
- **V9** Works with the mock today and needs no changes when `USE_MOCK=false` and the backend's `/ws/voice` server is live.
- **V10 Connection drops:** if the socket closes unexpectedly (e.g. code 1006, which the server does when Gemini can't be reached), show "Parchi se judna nahi ho paya, phir se jod rahe hain…" and reconnect with backoff (1 s, 2 s, 4 s, max 15 s), passing the same `?session_id=` so the conversation continues. Never show the close code.
- **V11 Replay (🔊):** replays a Parchi bubble with the phone's text-to-speech (backend audio is not stored).

### 5.4 ConfirmSheet (DESIGN §5.4, the most important component)

A bottom sheet that slides up before any order, WhatsApp message or money action. Parchi reads it aloud at the same time.

```
Order pakka karein?
Sharma Wholesale
  15 L Fortune tel        ₹2,115
Gupta Traders
  20 kg cheeni              ₹840
✓ Pichli baar se ₹145 sasta          ← success pill (value from the backend)
[ ✓ Haan, bhej do ]                  ← primary (ink)
[ ✕ Nahi, mat bhejo ]                ← outline
🔊 Phir se suno
```

**Data:** opened by the `ui_event` `ORDER_DRAFT_CREATED` (payload `OrderDraft`). Haan → `POST /orders/{draft_id}/confirm`; Nahi → `POST /orders/{draft_id}/cancel`. A spoken "haan"/"nahi" is sent as `text_input` and the backend confirms it (`ORDER_DISPATCHED`).

**Acceptance:**
- **C1** The sheet shows every supplier group, its lines and totals, and the savings pill exactly as the draft says.
- **C2** Opening it reads the summary aloud; 🔊 reads it again.
- **C3** Haan (tap or voice) → full-width success message "Order bhej diya ✓ · WhatsApp par Sharma ji ko" (channel and supplier from the result), success vibration, and the order appears in the Order tab.
- **C4** Nahi → the sheet closes and Parchi asks "Kya badalna hai?" in Listening.
- **C5** A second tap on Haan sends nothing twice (the backend is idempotent; the button is disabled while sending).
- **C6** If confirm fails, a friendly message with a "Phir se banao" next step, never an error code. The backend answers **404** (draft not found) or **409** (expired, cancelled or otherwise not confirmable) with a `detail` text; the app maps these, and network failures, to its own translated messages and never shows `detail`.
- **C7** The same component is used for Khata's **Yaad dilao** with a message preview instead of order lines.

### 5.5 Maal: stock list and item detail (DESIGN §5.5)

- Notebook page: NotebookRows separated by thin `rule` lines, no heavy cards.
- Each row: item name (heading), quantity with unit in large figures ("6 packet", "15 kg"), a short stock bar.
- Low stock: danger dot + the words "Kam hai" + a small **Order** button on the row.
- Top: search bar with a mic icon, placeholder "Item bolo ya likho". Low stock first; no other filters.
- Camera button (with label "Bill scan") opens Bill scan.
- **Item detail:** current stock, last purchase price and supplier, sales in the last 7 days as one simple row of bars (not a chart), buttons **Maal aaya** and **Order karo**.

**Data:** `GET /inventory` (exists; 28 seeded items). Item detail's 7-day sales and last purchase come from `GET /inventory/{sku}` (gap; mock). "Maal aaya" is a local stock log (UndoToast) through `POST /inventory/{sku}/stock-in` (gap; mock).

**Acceptance:**
- **M1** Low-stock items are first, each with "Kam hai" and an Order button. With the seed data, atta (6 packets, 4 after the demo sale) is at the top.
- **M2** Search filters as you type; the mic fills the search box by voice.
- **M3** Row Order → sends "{item} ka order karo" as if spoken (goes through ConfirmSheet).
- **M4** A `STOCK_UPDATED` event updates the row without a reload.
- **M5** Maal aaya saves at once and shows "Likh diya ✓ · Undo" for 10 s; Undo restores the old count.

### 5.6 Khata: customer credit (DESIGN §5.6)

- List of customers with an outstanding balance, largest first. Each row: name, amount owed in large figures, "kab se" in words ("5 din se").
- **Customer detail:** ledger entries like a notebook (date in words · item/amount · running balance). Three big buttons: **Udhaar likho**, **Paisa mila**, **Yaad dilao**.
  - Udhaar likho and Paisa mila open Listening with a prompt ("Kitna udhaar likhun?"), save at once, and show UndoToast.
  - Yaad dilao opens ConfirmSheet with the WhatsApp message preview; nothing is sent before Haan.

**Data:** `GET /khata` and `GET /khata/{customer_id}` (gap; the backend's Firestore client already has `list_khata_customers`; mock until exposed). Entries through `POST /khata/{customer_id}/entries` (gap; mock). Spoken entries ("Ramesh ka 200 udhaar likho") already go through the voice path and arrive as backend events.

**Acceptance:**
- **K1** The list is sorted by amount owed, largest first, in lakh format with relative dates.
- **K2** After the demo sale, Sharma ji shows ₹650 (was ₹450).
- **K3** Yaad dilao never sends without Haan on the ConfirmSheet.
- **K4** Udhaar likho / Paisa mila show UndoToast, and Undo reverses the entry.

### 5.7 Order: supplier orders (DESIGN §5.7)

- Each order as a NotebookRow: supplier, items summary, total, StatusPill: **Bheja gaya** (sent), **Maal aa gaya** (delivered), **Ruka hua** (pending).
- **Order detail:** the price comparison Parchi used, e.g. "Sharma Wholesale ₹141/L vs Gupta Traders ₹148/L (pichli baar)", channel ("WhatsApp par", "Call par"), and a **Maal aa gaya** button that marks it delivered, updates stock, and shows UndoToast.
- Camera button (with label "Bill scan") opens Bill scan.

**Data:** orders sent in this session come from the confirm response and `ORDER_DISPATCHED` events, merged and de-duplicated by `order_id` (already in `src/state/session.ts`). The full history comes from `GET /orders` (gap; mock). Delivered: `POST /orders/{order_id}/delivered` (gap; mock).

**Acceptance:**
- **O1** After Haan on the demo order, two rows appear: Gupta Traders ₹840 (call) and Sharma Wholesale ₹2,115 (WhatsApp), both "Bheja gaya".
- **O2** Order detail shows the per-line comparison from the draft (current vs last price and supplier).
- **O3** Maal aa gaya changes the pill to "Maal aa gaya ✓", bumps the Maal stock, and Undo reverses both.

### 5.8 Bill scan and Scan review (DESIGN §5.8)

- Opened by saying "bill scan karo" or tapping the camera button on Maal or Order.
- Camera view with a clear frame guide. Voice and text guidance: "Thoda paas laaiye… roshni kam hai… haan, ab theek hai".
- **Manual shutter** (big, labelled "Photo lo"). Auto-capture when the bill is sharp is a *Could*.
- **Scan review (now; see §2):** title "Ye maal stock mein daal diya ✓" with the supplier and bill total. Each bill line is a NotebookRow (item, quantity, price). Items the backend couldn't match are listed below in `warningBg` with "Ye samajh nahi aaya, check karein" and a **Khud likho** action (opens Item detail / Maal aaya to add it by hand). Buttons: **Theek hai** (primary) and **Undo** (reverses the whole bill).
- **Scan review (once the backend has a preview mode):** back to DESIGN: editable rows first, then **Sab sahi hai, stock mein daalo**.

**Data:** the photo goes to `POST /bills/scan` (**exists**; multipart field `file`, or JSON `{"image_b64": …}`). The response is `{invoice, updated_skus, unmatched_items}`: `invoice` has `supplier_name`, `invoice_date`, `total_inr` and `items[]` (`sku_name`, `qty`, `unit`, `unit_price_inr`); `unmatched_items` is a list of names only. Stock is already updated when the response arrives. Undo uses `POST /undo/{entry_id}` (gap; mock). The mock returns a fixed sample bill with one unmatched item.

**Acceptance:**
- **B1** Camera permission is asked the first time; denied → friendly card with a settings link.
- **B2** Taking a photo shows "Samajh raha hoon…" then the review screen.
- **B3** Unmatched items are highlighted with a way to add them by hand.
- **B4** The Maal tab already shows the new stock; **Undo** restores the old counts (mock until the backend has undo). A 400 from the backend (empty or unreadable photo) shows "Photo saaf nahi aayi, phir se lijiye".

### 5.9 Settings (DESIGN §5.9; keep it tiny)

One list, opened from Home's profile icon:
- **Bhasha (Language):** Hinglish · हिंदी · English · বাংলা. Changes the UI at once and saves `preferred_language`.
- **Parchi ki awaaz:** Dheere · Normal · Tez (text-to-speech rate 0.8 / 1.0 / 1.2).
- **Text ka size:** Normal · Bada · Aur bada (1.0 / 1.15 / 1.3), with a live preview line.
- **Suppliers** → §5.10.
- **Madad:** "Parchi se poochho" opens Listening.
- **Log out** → Login.

**Acceptance:** each choice persists across restarts (language and voice speed on the profile; text size on the device); log out clears the session and shows Login.

### 5.10 Suppliers (*Could*)

A simple NotebookRow list: name, phone, preferred channel (WhatsApp / Call), last items bought. Add by voice. **Data:** `GET /suppliers` (gap; mock).

---

## 6. Core components (DESIGN §6; build once, reuse everywhere)

All live in `src/components/`, read only from `theme.ts` and `t()`, and have `accessibilityLabel` and `accessibilityRole`.

| Component | Props (main) | States / rules |
|---|---|---|
| **MicButton** | `size: 72 \| 120`, `state`, `onPress`, `onPressIn`, `onPressOut` | `idle`, `listening` (pulse), `thinking` (spinner ring), `speaking` (wave). Haptic tick on press. Label "Bolne ke liye dabaiye". Ink icon on marigold. |
| **ConfirmSheet** | `title`, `sections`, `highlight?`, `onYes`, `onNo`, `onReplay`, `busy` | §5.4. Always paired with spoken read-back. Two BigButtons + replay. |
| **BigButton** | `label`, `icon`, `variant: primary \| accent \| outline`, `loading?`, `disabled?` | Full width, 60 dp, pill. primary = ink bg + paper text; accent = marigold bg + ink text; outline = ink border. |
| **NotebookRow** | `title`, `figure`, `subtitle?`, `status?`, `action?`, `onPress?` | Bottom `rule` line, title left, big figure right, optional status dot + word, optional small action. |
| **StatCard** | `label`, `value` | Label + display-size number. Used in pairs. |
| **AlertCard** | `text`, `tone: warning \| danger`, `actionLabel`, `onAction`, `moreCount?` | One sentence, one action, optional "N aur" link. |
| **ChatBubble** | `role: user \| assistant`, `text`, `onReplay?` | User: card + rule border, left. Parchi: ink + paper text, right, with 🔊 replay. |
| **SuggestionChip** | `label`, `onPress` | Pill, card bg, rule border, 16 sp label. |
| **UndoToast** | `message`, `onUndo` | Bottom, "Likh diya ✓ · Undo", hides after 10 s. |
| **StatusPill** | `kind: sent \| delivered \| pending \| low \| paid` | Small rounded label with icon + word, never colour alone. |
| **TextField** (new) | `label`, `value`, `error?`, `mic?`, keyboard props | 56 dp tall, label above, error below in `danger` with an icon, optional mic button. |
| **LanguageDropdown** (new) | `value`, `onChange` | Four options, each shown in its own script. |
| **GoogleButton** (new) | `onPress`, `disabled?` | Outline BigButton with the Google "G" and "Google se login karein". |
| **FloatingMic** (new) | none | MicButton 72 in a fixed bottom-right spot; opens Listening. |

The existing `src/components/ui.tsx` and `OrderSummary.tsx` are replaced by these (StatusPill, StockBar and the order lines move into the new components).

---

## 7. Interaction and behaviour rules (DESIGN §7, testable)

| Rule | How it is met | Checked by |
|---|---|---|
| Voice and screen always match | Every assistant `transcript` is shown as a bubble *and* spoken; every ConfirmSheet is read aloud | Screen tests (§15) |
| Confirm before consequences | Orders, reminders, messages, money → ConfirmSheet. Sale, stock-in, khata entry, bill scan → save at once + Undo (UndoToast 10 s; Scan review has its own Undo button) | Screen tests |
| Indian number format | `formatInr(125000)` → `₹1,25,000`; units always shown (`kg`, `L`, `packet`, `peti`) | Unit tests |
| Relative dates | `relativeDay(date)` → "aaj", "kal", "3 din pehle", "5 din se" (per language) | Unit tests |
| Shopkeeper's own words win | Show item and customer names exactly as the backend returns them; no renaming in the app | Review |
| Friendly errors | One `friendlyError(kind)` map: no internet, didn't understand, server busy, permission. Never stack traces or codes. | Unit tests |
| Offline (*Could*) | NetInfo detects offline → "Internet nahi hai. Jo bola wo save hai, net aate hi bhej denge." Typed or spoken text is queued and sent on reconnect. Confirms are **not** queued (they need a fresh draft). | Unit test of the queue |
| Haptics | Light tick on mic press and on Haan; success pattern when an order is sent (React Native `Vibration`) | Device check |
| Animations | Under 300 ms; mic pulse and sheet slide only; off when the system "reduce motion" setting is on (`AccessibilityInfo.isReduceMotionEnabled`) | Device check |
| Performance | No blur, heavy shadows or large images; lists use `FlatList` | Device check on a low-end emulator |

---

## 8. Accessibility and low-literacy support (DESIGN §8)

- Every Parchi message has 🔊 replay (device text-to-speech in Phase A).
- Every interactive element has `accessibilityLabel` and `accessibilityRole`; icons always have visible text.
- System font scaling is respected up to at least 1.3×; rows wrap, never truncate amounts or names.
- On-screen sentences stay under about 8 words.
- The primary action is visible without scrolling on a 5.5" screen.

---

## 9. Language and tone (DESIGN §9)

- **Languages:** `hinglish` (default, Roman script), `hi` (Devanagari), `en`, `bn` (Bengali script). All strings live in `src/i18n/{hinglish,hi,en,bn}.json` via `i18next` + `react-i18next`; nothing is hard-coded in screens.
- **Speech locales:** Hinglish → `hi-IN`, Hindi → `hi-IN`, English → `en-IN`, Bengali → `bn-IN` (used for both speech-to-text and text-to-speech).
- **Tone:** respectful, warm, short, like a helpful munim. Use "aap" and "ji".
- **Wording table** (Hinglish keys; the other files translate the meaning, not the words):

| Instead of… | Say… |
|---|---|
| Submit | Haan, bhej do |
| Cancel | Nahi, mat bhejo |
| Inventory | Maal |
| Credit ledger | Khata |
| Low stock alert | Kam hai / Khatam hone wala |
| Purchase order created | Order bhej diya ✓ |
| Error: network failure | Internet nahi hai, baad mein bhej denge |

- Backend replies arrive in whatever language Parchi answers in; the app shows them as they are.

---

## 10. Tech stack (DESIGN §10 plus decisions)

**Existing (keep):** React Native **0.88.1** (New Architecture), React 19.3, TypeScript, `@react-navigation/native` 7 + `native-stack`, `react-native-screens`, `react-native-safe-area-context`, Jest + `@testing-library/react-native` 14.

**To add** (each native package is checked for New Architecture support on RN 0.88 when installed; swapping one for another means asking first):

| Package | Purpose | Priority |
|---|---|---|
| `@react-navigation/bottom-tabs` | The four tabs | Must |
| `react-native-reanimated`, `react-native-gesture-handler` | Mic pulse, sheet slide | Must |
| `@gorhom/bottom-sheet` | ConfirmSheet | Must |
| `react-native-vector-icons` | Material icons | Must |
| `i18next`, `react-i18next` | Strings in four languages | Must |
| `@react-native-firebase/app`, `/auth`, `/firestore` | Accounts and the `users/{uid}` profile | Must |
| `@react-native-google-signin/google-signin` | Google account picker | Must |
| `@react-native-voice/voice` | Phone speech-to-text: partial, final, volume | Must |
| `react-native-tts` | Reading replies aloud (Phase A) | Must |
| `react-native-permissions` | Mic and camera permission, "open settings" | Must |
| `react-native-vision-camera` | Bill scan camera | Must |
| `@react-native-community/netinfo` | Offline detection | Could |
| `@react-native-async-storage/async-storage` | Text size and onboarding flag on the device | Should |
| `react-native-audio-api` | Play Gemini's 24 kHz PCM replies from the real server (`AudioIO.play` / `flush`) | Should |
| Phase B: `react-native-live-audio-stream` | Stream 16 kHz mic audio to Gemini Live | Later |

---

## 11. Architecture and data

### 11.1 Interfaces (each has a fake, so tests and the demo run without Firebase or a microphone)

```ts
export interface AuthService {
  onAuthChanged(cb: (user: AuthUser | null) => void): () => void;
  signUp(email: string, password: string): Promise<AuthResult>;
  signIn(email: string, password: string): Promise<AuthResult>;
  signInWithGoogle(): Promise<AuthResult>;
  signOut(): Promise<void>;
  getProfile(uid: string): Promise<ShopProfile | null>;
  saveProfile(uid: string, profile: ShopProfile): Promise<void>;
}
// AuthResult = { ok: true; user: AuthUser } | { ok: false; messageKey: string }  (never raw Firebase errors)

export type SpeechLocale = 'hi-IN' | 'en-IN' | 'bn-IN';
export interface SpeechRecognizer {
  start(locale: SpeechLocale): Promise<void>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
  on(event: 'partial' | 'final', cb: (text: string) => void): () => void;
  on(event: 'volume', cb: (level: number) => void): () => void;
  on(event: 'error', cb: (kind: 'no-speech' | 'permission' | 'unavailable' | 'other') => void): () => void;
}

export interface Speaker {
  speak(text: string, opts: { locale: SpeechLocale; rate: number }): Promise<void>;
  stop(): Promise<void>;
  onDone(cb: () => void): () => void;
}
```

Real: `firebaseAuthService`, `nativeSpeechRecognizer`, `ttsSpeaker`. Fakes: `fakeAuthService`, `fakeSpeechRecognizer`, `fakeSpeaker`. The existing `Backend` (`createBackend(cfg)`, mock or live) stays as it is.

The existing `AudioIO` interface (`src/audio/audio.ts`: `play(base64Pcm24k)`, `flush()`, plus `startMic` / `stopMic` for Phase B) plays the backend's reply audio; its real version uses `react-native-audio-api`, and the no-op version stays for tests and the mock. Rule: **when `audio_chunk` frames arrive, play them and don't call the `Speaker` for that turn**; when a turn completes with no audio (the mock, or audio unavailable), the `Speaker` reads the final text.

### 11.2 Firestore profile: `users/{uid}`

```ts
export type AppLanguage = 'hinglish' | 'hi' | 'en' | 'bn';
export interface ShopProfile {
  shopkeeper_name: string;
  shop_name: string;
  phone: string;                 // normalised to 10 digits
  email: string;
  gst_no: string | null;
  preferred_language: AppLanguage;
  voice_rate: 0.8 | 1.0 | 1.2;
  city: string;
  shop_id: string;               // backend shop key; 'shop_demo_01' for the prototype (§20)
  auth_provider: 'password' | 'google';
  onboarded: boolean;
  created_at: string;            // ISO
}
```

Security rules in `docs/firestore.rules`: a signed-in user can read and write only `users/{their uid}`.

### 11.3 Data source per screen

REST paths are under `/api/v1/shops/{shop_id}`. API availability and screen coverage are separate: `RestApi` exposes the shop, Khata, order, and supplier-quote endpoints listed below, while the corresponding screens may still be unimplemented.

Backend error shape: non-2xx responses carry `{"detail": "…"}` (English, for logs only). The REST client turns status codes into an `ApiError` kind (`not_found`, `conflict`, `bad_input`, `network`, `server`) that screens map to translated messages.

| Screen | Needs | Source | Status |
|---|---|---|---|
| Listening, all voice | send text, get replies and events | WebSocket `/ws/voice/{shop_id}?session_id=…`: `text_input` → `transcript` (assistant only), `audio_chunk` (24 kHz), `ui_event`, `interrupted`, `turn_complete`, `metrics`. Needs the backend's Gemini key; without it the socket closes with 1006 | **Exists** |
| Home alert strip | stock-out alerts | `GET /alerts` (all items with `severity`; filter in the app) | **Exists** |
| Home today cards | today's sales, credit outstanding | `GET /summary` → `{sales_today, udhaar_total}` | Gap |
| Maal list | items with stock and threshold | `GET /inventory` | **Exists** |
| Item detail | last price/supplier, 7-day sales | `GET /inventory/{sku}` | Gap |
| Maal aaya | stock-in log | `POST /inventory/{sku}/stock-in` | Gap |
| Khata list / detail | customers, balances, entries | `GET /khata`, `GET /khata/{user_id}`, `GET /khata/{user_id}/entries` | API wired; screen not built |
| Khata entry | add credit / payment | `POST /khata`, `POST /khata/{user_id}/entries`, `DELETE /khata/{user_id}` | API wired; screen not built |
| Chat pending balance | total payable and account breakdown | `GET /khata` → `total_payable_inr`, `users[].balance_due_inr` | Connected for total-balance questions; failure shown with no fabricated balance |
| Yaad dilao | stage + confirm a WhatsApp reminder | staged like an order draft, confirmed through ConfirmSheet | Gap |
| ConfirmSheet | order draft, confirm, cancel | `ORDER_DRAFT_CREATED`, `POST /orders/{draft_id}/confirm` (body `{confirmation_source}` optional), `/cancel`; 404 / 409 on failure | **Exists** |
| Order list | purchase and sales order history | session inbox + `GET /orders`, `GET /sales-orders` | API wired |
| Order stage / receive | stage a quote-based order; receive stock | `POST /orders/stage`, `POST /orders/{order_id}/receive` | API wired; actions not built |
| Quotes | manage surplus offers and discover nearby offers | `GET`, `POST`, `PUT`, `DELETE /resale-quotes`; `GET /resale-quotes/nearby`; `/api/v1/supplier-quotes` | API wired |
| Shop directory | list, create, and fetch shop metadata | `GET`, `POST /api/v1/shops`, `GET /api/v1/shops/{shop_id}` | API wired |
| Bill scan | photo → items, **stock updated immediately** | `POST /bills/scan` (multipart `file` or JSON `image_b64`) → `{invoice, updated_skus, unmatched_items}`; 400 for an empty or unreadable photo | **Exists** |
| Scan preview + apply | review before stock changes (DESIGN §5.8) | e.g. `POST /bills/scan?apply=false` + `POST /bills/{invoice_id}/apply` | Gap (asked of Rohit) |
| Undo | reverse a local log | `POST /undo/{entry_id}` | Gap |
| Suppliers | list / add | `GET`, `POST /suppliers` | Gap |

---

## 12. Commands

```bash
# one-time machine setup (needs your Mac password / GUI)
brew install --cask zulu@17                     # Java 17 for Android builds
# install Android Studio → SDK Platform 35 + an emulator, then in ~/.zshrc:
#   export ANDROID_HOME=$HOME/Library/Android/sdk
#   export PATH=$PATH:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator

# one-time Firebase setup (console.firebase.google.com)
#   1. Add Android app, package name: com.parchiapp
#   2. Download google-services.json → android/app/google-services.json  (git-ignored)
#   3. Authentication → enable Email/Password and Google
#   4. Add the debug SHA-1:  cd android && ./gradlew signingReport
#   5. Copy the Web client ID → src/config.ts GOOGLE_WEB_CLIENT_ID
#   6. Firestore → create database → paste rules from docs/firestore.rules

# everyday (from Parchi-Frontend/)
npm install
npm start                        # Metro bundler
npm run android                  # build + install on emulator / phone
npm run typecheck                # tsc --noEmit
npm run lint                     # eslint
npm test                         # jest
```

```bash
# run Rohit's backend locally (from Parchi-Backend/, after `pip install -r requirements.txt` and a .env)
#   .env for local: LOCAL_DEV=true, MOCK_EXTERNAL_COMMS=true, USE_VERTEX_SESSIONS=false,
#   GOOGLE_GENAI_USE_VERTEXAI=false, GOOGLE_API_KEY=<Gemini key, needed for voice only>
.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8080 --ws websockets
# check: http://localhost:8080/health · /docs · /demo (Rohit's browser voice tester)
```

Config flags in `src/config.ts`: `USE_MOCK` (backend), `USE_FAKE_AUTH`, `USE_FAKE_VOICE`, `API_URL`, `WS_URL`, `SHOP_ID`, `GOOGLE_WEB_CLIENT_ID`. Backend address: the Android emulator reaches the Mac at `10.0.2.2` (so `http://10.0.2.2:8080`); a real phone needs the Mac's Wi-Fi IP, or the deployed Cloud Run URL.

---

## 13. Project structure

```
Parchi-Frontend/
├── SPEC.md                          ← this file
├── docs/DESIGN.md                   ← design source (Aditi)
├── docs/SPEC.md                     ← product + app↔backend contract spec (team)
├── docs/firestore.rules
├── App.tsx                          ← AuthGate → RootStack (§4)
└── src/
    ├── config.ts
    ├── theme.ts                     ← DESIGN §10 tokens (§3)
    ├── format.ts                    ← formatInr, relativeDay, units
    ├── i18n/                        ← index.ts + hinglish.json, hi.json, en.json, bn.json
    ├── auth/                        ← types, firebaseAuthService, fakeAuthService, errors, validation, AuthGate
    ├── voice/                       ← speech.ts, nativeSpeechRecognizer, fakeSpeechRecognizer,
    │                                   speaker.ts (tts + fake), useVoiceTurn.ts (state machine)
    ├── api/                         ← existing protocol, transport, rest, mock (+ gap endpoints)
    ├── state/                       ← existing session reducer + provider
    ├── navigation/                  ← RootStack, Tabs, param lists
    ├── components/                  ← §6
    └── screens/
        ├── auth/                    ← Login, SignUp, CompleteProfile
        ├── onboarding/              ← Suppliers step
        ├── home/                    ← Home, Listening
        ├── maal/                    ← MaalList, ItemDetail
        ├── khata/                   ← KhataList, CustomerDetail
        ├── order/                   ← OrderList, OrderDetail
        ├── scan/                    ← BillScan, ScanReview
        └── settings/                ← Settings, Suppliers
```

The current `TalkScreen`, `ConfirmScreen`, `AlertsScreen` and `InboxScreen` are replaced by Home + Listening, ConfirmSheet, the Home alert strip, and the Order tab.

---

## 14. Code style

TypeScript `strict`, functional components, the repo's Prettier config, no `any`. **Screens never contain hex values, raw sizes or user-facing text**: only `theme.ts` tokens and `t()`.

```tsx
// src/screens/maal/MaalListScreen.tsx (shape, not final)
export function MaalListScreen({ navigation }: Props) {
  const { t } = useTranslation();
  const { items, loading, error, reload } = useInventory();      // mock or live, same hook
  const [query, setQuery] = useState('');
  const rows = useMemo(() => sortLowFirst(filterByName(items, query)), [items, query]);

  if (error) return <FriendlyError kind={error} onRetry={reload} />;

  return (
    <NotebookPage title={t('maal.title')}>
      <SearchField value={query} onChangeText={setQuery} placeholder={t('maal.search')} mic />
      <FlatList
        data={rows}
        keyExtractor={item => item.sku}
        refreshing={loading}
        onRefresh={reload}
        renderItem={({ item }) => (
          <NotebookRow
            title={item.name}
            figure={`${item.qty} ${t(`unit.${item.unit}`)}`}
            status={item.isLow ? { kind: 'low', label: t('maal.low') } : undefined}
            action={item.isLow ? { label: t('maal.order'), onPress: () => askToOrder(item) } : undefined}
            onPress={() => navigation.navigate('ItemDetail', { sku: item.sku })}
          />
        )}
      />
      <FloatingMic />
    </NotebookPage>
  );
}
```

---

## 15. Testing

| Level | What | Where |
|---|---|---|
| Unit | `validation.ts` (every §5.0 rule: phone with +91/0, GSTIN optional and malformed, email, password length); `errors.ts` (every A6 code); `format.ts` (lakh grouping, units, relative days in all four languages); `localeFor()` | `__tests__/unit/` |
| Unit | `useVoiceTurn` with `fakeSpeechRecognizer` + `fakeSpeaker`: partial → final → `sendText` once; cancel sends nothing; 6 s silence message (fake timers); tapping mic while speaking stops the speaker | `__tests__/voice/` |
| Unit | Existing `session.test.ts` and `mockBackend.test.ts`, plus the new mock endpoints | `__tests__/` |
| Screen | Auth: links switch and keep the email; empty submit shows field errors; double tap creates one account; language dropdown changes the UI | `__tests__/screens/auth.test.tsx` |
| Screen | Home: alert strip + cards from the mock; chip sends text; no alert → no strip | `__tests__/screens/home.test.tsx` |
| Screen | ConfirmSheet: shows groups and savings; Haan once only; Nahi asks "Kya badalna hai?" | `__tests__/screens/confirm.test.tsx` |
| Screen | Maal: low stock first, search, STOCK_UPDATED refresh; Khata sort; Order rows after confirm; Scan review highlights unclear rows | `__tests__/screens/` |
| Flow | Fake auth + fake voice + mock backend: sign up → Home → speak "Gupta ji ko 20 kilo cheeni ka order" → ConfirmSheet → Haan → Order tab shows two rows | `__tests__/App.test.tsx` |
| Device (manual) | Real Firebase sign up, login, Google; Hindi, Hinglish, English and Bengali typed live; reply read aloud; camera scan; font scale 1.3×; reduce motion | Android emulator or phone |

Firebase, voice, TTS, camera and reanimated native modules are mocked in `jest.setup.js`, so `npm test` runs offline.

---

## 16. Build priority for 6 Dec (DESIGN §11, with auth first)

**Must** (in this order; these appear in the demo video):
1. Theme, i18n skeleton, components (BigButton, TextField, MicButton, ChatBubble, StatCard, AlertCard, NotebookRow, ConfirmSheet)
2. Login, Sign up, Complete profile (fake auth first, then Firebase)
3. Home with the big mic, alert strip and today cards
4. Listening with live transcript and read-aloud replies
5. ConfirmSheet with "Haan, bhej do" / "Nahi, mat bhejo"
6. Maal list with the low-stock alert
7. Bill scan with review (manual shutter)

**Should:** Khata, Order and Settings as simple lists; tabs + floating mic; item, customer and order detail; Onboarding-lite; UndoToast; playing Gemini's reply audio from the real server.

**Could:** Suppliers screen; bundled fonts; auto-capture; offline queue; phone-contact picker.

**Later (Phase B):** Gemini Live audio streaming, spoken replies from the backend, true barge-in.

---

## 17. Boundaries

**Always**
- Follow DESIGN.md; list any difference in §2 before building it.
- Keep text in i18n files and colours, sizes and spacing in `theme.ts`.
- Use ConfirmSheet before anything that sends an order, message or money.
- Keep the `AuthService`, `SpeechRecognizer`, `Speaker` and `Backend` interfaces so tests stay offline.
- Run typecheck, lint and tests before handing over.

**Ask first**
- Adding packages beyond §10, or swapping one.
- Changing `src/api/protocol.ts` or anything the backend relies on.
- Changing Firestore rules or the `users/{uid}` shape.
- Adding phone/OTP login.
- Adding charts, dashboards or anything DESIGN §12 lists under "Don't".

**Never**
- Commit `google-services.json`, keystores or any secret.
- Log, store or send passwords anywhere except Firebase sign-in.
- Edit the `Parchi-Backend` repo.
- Show raw Firebase, network or technical error text to the user.
- Put white text on marigold, use text under 16 sp, or ship an icon-only button.
- Hide actions behind long-press or swipe-only gestures, or show more than one alert banner or primary button at a time.

---

## 18. Success criteria

**Demo path** (mock backend, fake or real auth):
- [ ] Sign up with all required fields (GST blank) → Home greets the user by name. With real Firebase, `users/{uid}` has the right fields.
- [ ] Log out, log in with email + password → Home. Google login asks for shop details once, then goes straight to Home.
- [ ] Login ⇄ Sign up links work both ways and keep the typed email. Wrong password, used email and no internet each show a friendly message with no code.
- [ ] Home shows the atta alert strip and the two today cards in lakh format.
- [ ] Tap the mic, say "Atta kitna bacha hai?" → words appear live → Parchi's reply shows and is read aloud.
- [ ] Say "Sharma ji ko 2 atta, udhaar mein" → Maal shows atta 4, Khata shows Sharma ji ₹650, UndoToast appears.
- [ ] Say "Gupta ji ko 20 kilo cheeni aur 15 litre tel ka order" → ConfirmSheet with both suppliers, ₹2,955 total and the savings pill, read aloud.
- [ ] Haan → "Order bhej diya ✓" with the channel and supplier; Order tab shows two "Bheja gaya" rows. Nahi → "Kya badalna hai?"
- [ ] Bill scan → review shows what was added and one highlighted unmatched item → Maal shows the new stock → Undo restores it.
- [ ] With the real server and its Gemini key: a spoken question gets Gemini's voice reply; tapping the mic stops it; switching off Wi-Fi shows the friendly reconnect message.
- [ ] Hinglish, Hindi, English and Bengali each switch the UI and the speech language.

**Design rules:**
- [ ] Only `theme.ts` tokens in screens; no text under 16 sp; touch targets at least 56 dp; one marigold element and one primary button per screen.
- [ ] Every icon has a word; every control has an accessibility label; layouts hold at font scale 1.3×.

**Quality:**
- [ ] `npm run typecheck`, `npm run lint` and `npm test` all pass.

---

## 19. Current state and prerequisites

- **Working today:** scaffold, mock backend with the scripted demo, contract types, session state, Talk/Confirm/Alerts/Inbox screens (old theme), DESIGN theme tokens, formatting helpers, i18n in four languages. All tests pass (plan T1–T3 done).
- **Backend:** Rohit's real server (commit `437d9a1`) runs locally on port 8080 with REST and `/ws/voice`. REST works without any key; live voice needs his Gemini key (or his deployed URL).
- **Waiting on Aditi:**
  - Java 17: `brew install --cask zulu@17` (needs your Mac password)
  - Android Studio + an emulator
  - A Firebase project with `google-services.json` and the Web client ID (§12)
- Until Firebase is ready, the app runs with `USE_FAKE_AUTH=true`; until a phone is available, `USE_FAKE_VOICE=true` lets the typed path stand in for speech.

---

## 20. Open questions

1. **Which shop's data does a new account see?** For the prototype, every account uses `shop_demo_01`. Real per-shop data needs the backend to key data by the profile's `shop_id`.
2. **Backend gaps (§11.3):** which of `/summary`, `/khata`, `/orders`, `/inventory/{sku}`, stock-in, delivered, bill-scan preview, undo and `/suppliers` can Rohit add before the demo? The rest stay on the mock for the video.
3. **Should the backend verify the user?** The app could send the Firebase ID token when connecting to `/ws/voice`. Needs Rohit's agreement.
4. **Savings figure:** ₹145 (seed data and backend test) or ₹105 (deck and DESIGN.md)? The app shows whatever the backend sends.
5. **Who reviews the Hindi and Bengali strings?** Someone who reads each language should check them before the demo.
6. **Firebase project owner:** it should be the same Google Cloud project as the backend, to use the credits.
7. **Gemini key or deployed URL:** live voice can't be tested until Rohit shares a `GOOGLE_API_KEY` for local runs or the Cloud Run URL. Which Live model works on it (`gemini-4-live` default vs `gemini-2.5-flash-native-audio-preview-12-2025` in his README)?
8. **Bill scan preview mode:** can `/bills/scan` take a "don't apply yet" option plus an apply endpoint, and return unmatched items with their quantity and price? Until then the app uses the "review what was added + Undo" flow (§2).
9. **Final assistant transcript:** does the `is_final` transcript carry the whole reply or only its last piece? The app assumes the whole reply; check once voice works.
10. **Banner language:** could `/alerts` return a banner key or Hindi text instead of the English sentence, or drop it?
