# Parchi — App Design Document

> **For contributors:** This document describes how the Parchi mobile app should look, feel and behave. Treat it as the source of truth for UI and UX decisions. When something isn't covered here, choose the option that is simpler, bigger and more forgiving for a shopkeeper who has never used a business app.

- **Tagline:** Kagaz chhodo, Parchi ko bolo. (Drop the paper, just tell Parchi.)
- **Platform:** React Native (Android first; most users have low-to-mid-range Android phones)
- **Core idea:** A voice-first app that gives a small shopkeeper an inventory team: stock, khata (credit), stock-out alerts and best-price supplier orders, all driven by speaking in Hindi or Hinglish.

## 1. Who we are designing for

**Primary user: the kirana shopkeeper**

- Runs a small shop alone or with one helper. Busy, interrupted constantly, hands often full.
- Today does everything in a paper notebook (bahi-khata) and on WhatsApp and phone calls.
- Comfortable with WhatsApp, YouTube and UPI apps. Not comfortable with forms, menus, settings or English business terms.
- Thinks and speaks in Hindi or Hinglish. Reads Hindi; reads some English, slowly.
- Uses the phone in a noisy, bright shop, often with one hand.

**What they must feel:** "This is just like my notebook, except it listens to me and does the work."

**What they must never feel:** confused, tested, scared they'll break something, or that they're filling in a government form.

## 2. Design principles (in priority order)

1. **Voice first, tap second, type never.** Every main task can be done by speaking. Tapping is the backup. Typing is a last resort (e.g. correcting a name).
2. **One big thing per screen.** Each screen has one obvious action. If a screen needs two primary buttons, it's two screens.
3. **Looks like a notebook, not software.** Ruled rows, handwritten-style accents, plain lists. No dashboards full of charts.
4. **Everything is confirmed, nothing is final until "haan".** Any action that sends money, an order or a message is read back (spoken and shown) and needs a clear Haan (Yes). Simple logs (a sale, a stock entry) save instantly but show Undo for 10 seconds.
5. **Words + icons, always together.** Never an icon alone, never a long sentence alone. Short Hinglish labels.
6. **Big, bold, high contrast.** Readable in sunlight, by tired eyes, at arm's length.
7. **Forgiving.** No dead ends, no error codes, no "invalid input". Every problem has a friendly next step.
8. **Calm.** Few colours, few animations, no clutter, no pop-ups asking for ratings.

## 3. Visual theme: "Notebook & Ink"

The look is inspired by the shopkeeper's own parchi and bahi-khata: warm paper, dark ink, and one bright marigold colour for the thing you should press.

### 3.1 Colour tokens

| Token | Hex | Use |
|---|---|---|
| paper | #FBF6EA | App background (warm notebook paper) |
| card | #FFFDF7 | Cards, list rows, sheets |
| ink | #1C2541 | Primary text, headers, dark buttons, Parchi's chat bubbles |
| inkSoft | #4A4F63 | Secondary text |
| inkMuted | #6E6A5C | Hints, timestamps (min size 16sp) |
| marigold | #F2A541 | The mic button and key highlights (always with ink text/icon on it) |
| marigoldDeep | #9A5212 | Orange text on light backgrounds (labels, links) |
| rule | #E6DCC3 | Notebook ruled lines, dividers, card borders |
| success | #2E7D4F | Saved, sent, paid |
| danger | #B3261E | Stock-out, failed, money owed overdue |
| warningBg | #FCEBD3 | Low-stock alert background (with marigoldDeep text) |

Rules:

- Only one marigold element per screen should demand attention (usually the mic).
- Never put white text on marigold. Use ink on marigold.
- Never rely on colour alone. Pair it with a word or icon ("Khatam hone wala", "Bheja gaya ✓").
- Body text must have at least 4.5:1 contrast with its background.

### 3.2 Typography

- **Font:** Noto Sans for Latin text plus Noto Sans Devanagari for Hindi (consistent look across scripts, free, works offline when bundled).
- **Handwritten accent (optional, sparingly):** Kalam (Google Font, supports Devanagari) for the tagline and the "notebook" header only. Never for body text or numbers.
- **Numbers:** use tabular figures so amounts line up in lists.

| Style | Size (sp) | Weight | Use |
|---|---|---|---|
| display | 34 | Bold | Big numbers (₹ totals, stock counts) |
| title | 26 | Bold | Screen titles |
| heading | 22 | SemiBold | Card titles, list item names |
| body | 18 | Regular | Default text (never smaller for main content) |
| label | 16 | SemiBold | Buttons, chips, tab labels |
| caption | 16 | Regular | Timestamps, hints |

Respect the phone's font-size setting (allow scaling up to at least 1.3×) and make layouts grow, not clip.

### 3.3 Spacing, shapes and touch

- Spacing scale: 4, 8, 12, 16, 24, 32 dp. Screen side padding: 16 dp.
- Minimum touch target: 56 × 56 dp (bigger than the usual 48). Primary buttons: full width, 60 dp tall.
- Corner radius: 16 dp for cards, 30 dp (pill) for buttons and chips, circle for the mic.
- Shadows: very soft, or none. Separate things with the rule colour instead.
- Keep primary actions in the bottom half of the screen (thumb reach, one-handed use).

### 3.4 Icons

- Material Symbols Rounded (filled style), 28 dp default, 32 dp in tabs.
- Every icon has a text label next to or below it.
- Use everyday objects the shopkeeper recognises: a sack/box for stock, a notebook for khata, a truck for orders, a camera for bill scanning.

## 4. App structure

### 4.1 Bottom navigation (4 tabs, labels in Hinglish)

| Tab | Label | Icon | What it shows |
|---|---|---|---|
| 1 | Bolo (Home) | mic | Big mic, today's summary, alerts |
| 2 | Maal (Stock) | inventory | Stock list like a notebook page |
| 3 | Khata | menu_book | Customer credit (udhaar) list |
| 4 | Order | local_shipping | Supplier orders and their status |

- The mic is also available on every tab as a floating button (bottom-right, 72 dp, marigold), so the shopkeeper can speak from anywhere.
- No hamburger menus. Settings live behind a small profile icon on the Home screen's top bar.

### 4.2 Screen list

- Onboarding (first launch only)
- Home / Bolo
- Listening (full-screen voice state)
- Confirm card (read-back before sending)
- Stock list (Maal) and Item detail
- Khata list and Customer detail
- Orders list and Order detail
- Bill scan (camera) and Scan review
- Suppliers
- Settings (Language, voice speed, text size, help)

## 5. Screen-by-screen specification

### 5.1 Onboarding (max 4 steps, voice-guided)

Parchi speaks each step aloud as well as showing it.

1. **Choose language:** three big cards: "हिंदी", "Hinglish", "English". Tapping one plays a short greeting in that language.
2. **Your shop:** "Apni dukaan ka naam boliye" (Say your shop's name). Big mic. The heard name appears in large text with Haan, sahi hai / Phir se bolo (Yes, correct / Say again).
3. **Phone number:** OTP login with auto-read of the SMS code. One field, number pad only.
4. **Your suppliers (skippable):** "Aap kisse maal mangwate ho?" (Who do you buy stock from?) Add by voice or pick from phone contacts. Show a big Baad mein (Later) button.

End on: "Bas! Ab bolo kya karna hai." (That's it! Now just tell me what to do.) and land on Home.

No account settings, no tutorials longer than one screen, no terms-and-conditions walls beyond a single checkbox line.

### 5.2 Home / Bolo

Top to bottom:

- **Top bar:** shop name (left), profile icon (right). Small greeting: "Namaste, Sharma ji".
- **Alert strip** (only if something needs attention): one card in warningBg, e.g. "⚠ Atta 5 kg — 3 din mein khatam" (Atta 5 kg runs out in 3 days) with one button Order karo (Order now). If several alerts, show "2 aur" (2 more) as a link; never stack many cards.
- **Today cards** (2 side by side):
  - "Aaj ki bikri" (Today's sales): ₹4,250
  - "Udhaar baaki" (Credit outstanding): ₹12,800
- **The mic** (centre of the lower half): 120 dp marigold circle with a mic icon, label under it: "Dabao aur bolo" (Press and speak). Also supports tap-to-start/tap-to-stop.
- **"Aise boliye" (Try saying) chips** under the mic, 3 rotating examples:
  - "Atta kitna bacha hai?"
  - "Ramesh ka 200 udhaar likho"
  - "Gupta ji ko 20 kilo cheeni ka order"

  Tapping a chip runs that example (helps first-time users learn by doing).

### 5.3 Listening state (full screen overlay)

- Background dims to ink. Big pulsing marigold mic in the centre.
- Live transcript in large white text as the shopkeeper speaks (shows Parchi is hearing them).
- A simple sound-wave animation that reacts to voice volume.
- State label: "Sun raha hoon…" (Listening) → "Samajh raha hoon…" (Thinking) → Parchi's reply plays aloud and appears as text.
- Interruptions are normal: if the user speaks while Parchi is talking, Parchi stops and listens (barge-in). Show the transcript updating.
- One button at the bottom: ✕ Band karo (Stop).
- If nothing is heard for 6 seconds: "Kuch suna nahi, phir se boliye" (Didn't catch that, please say again) with the mic ready.

### 5.4 Confirm card (the most important component)

Used before any order, message or payment-related action. Slides up from the bottom as a sheet. Parchi reads it aloud at the same time.

```
┌───────────────────────────────────┐
│  Order pakka karein?               │  ← title
│                                    │
│  Sharma Wholesale                  │
│  15 L Fortune tel     ₹2,115       │
│                                    │
│  Gupta Traders                     │
│  20 kg cheeni                      │
│                                    │
│  ✓ Pichli baar se ₹105 sasta       │  ← success-coloured pill
│                                    │
│  [ ✓  Haan, bhej do ]   (ink, big) │
│  [ ✕  Nahi, mat bhejo ] (outline)  │
│  🔊 Phir se suno                   │  ← replay read-back
└───────────────────────────────────┘
```

- The user can say "haan" / "nahi" or tap.
- After "haan": a full-width success message "Order bhej diya ✓" with where it went ("WhatsApp par Sharma ji ko").
- "Nahi, mat bhejo" returns to the conversation: "Kya badalna hai?" (What should I change?)

### 5.5 Maal (Stock list)

- Looks like a notebook page: rows separated by thin rule lines, no heavy cards.
- Each row: item name (heading), quantity with unit in large figures ("6 packet", "15 kg"), and a short stock bar.
- Low stock: row gets a danger dot and the words "Kam hai" (Running low), plus a small Order button on that row.
- Top: a search bar that also has a mic icon ("Item bolo ya likho"; say or type the item).
- Sorting: low stock first by default. No complex filters.
- Tapping a row opens Item detail: current stock, last purchase price and supplier, sales in the last 7 days (one simple bar row, not a chart dashboard), and buttons Maal aaya (Stock arrived) and Order karo.

### 5.6 Khata (Customer credit)

- List of customers with outstanding balance, largest first.
- Each row: name, amount owed in large figures, "kab se" (since when) in relative words: "5 din se".
- Customer detail: entries like a notebook ledger (date · item/amount · running balance). Big buttons: Udhaar likho (Add credit), Paisa mila (Payment received), Yaad dilao (Send WhatsApp reminder; uses the Confirm card before sending).

### 5.7 Order (Supplier orders)

- Each order as a row: supplier, items summary, total, status pill: Bheja gaya (Sent), Maal aa gaya (Delivered), Ruka hua (Pending).
- Order detail shows the price comparison Parchi used: "Sharma Wholesale ₹141/L vs Gupta Traders ₹148/L (pichli baar)".
- Button Maal aa gaya to mark delivered (updates stock automatically, with Undo).

### 5.8 Bill scan

- Opened by saying "bill scan karo" or tapping a camera button on Maal and Order screens.
- Camera view with a clear frame guide and Parchi's voice guidance: "Thoda paas laaiye… roshni kam hai… haan, ab theek hai" (Bring it closer… the light is low… yes, that's good).
- Auto-capture when the bill is sharp; manual shutter as backup.
- Scan review: list of detected items, quantities and prices in editable rows. Unclear rows are highlighted: "Ye samajh nahi aaya, check karein" (Didn't understand this, please check). One button: Sab sahi hai, stock mein daalo (All correct, add to stock).

### 5.9 Settings (keep it tiny)

Language · Parchi's voice speed (Dheere / Normal / Tez, i.e. slow / normal / fast) · Text size (with live preview) · Suppliers · Help ("Parchi se poochho"; ask Parchi by voice) · Log out.

## 6. Core components (build these once, reuse everywhere)

| Component | Notes |
|---|---|
| MicButton | Sizes 72 (floating) and 120 (home). States: idle, listening (pulse), thinking (spinner ring), speaking (wave). Haptic tick on press. Accessible label "Bolne ke liye dabaiye". |
| ConfirmSheet | Section 5.4. Always paired with spoken read-back. Two big actions plus replay. |
| BigButton | Full width, 60 dp, pill. Variants: primary (ink bg, paper text), accent (marigold bg, ink text), outline (ink border). Icon + label. |
| NotebookRow | List row with bottom rule line, title left, big figure right, optional status dot and small action. |
| StatCard | Label + display-size number. Used in pairs on Home. |
| AlertCard | warningBg or danger tint, one sentence, one action button. |
| ChatBubble | Shopkeeper bubbles: card with rule border, left. Parchi bubbles: ink with paper text, right. Each Parchi bubble has a small 🔊 replay icon. |
| SuggestionChip | Pill, card bg, rule border, 16sp label. |
| UndoToast | Bottom toast, "Likh diya ✓ · Undo", auto-hides after 10 s. |
| StatusPill | Small rounded label with icon + word (never colour alone). |

## 7. Interaction and behaviour rules

- **Voice and screen always match.** Whatever Parchi says, the screen shows the same content.
- **Confirm before consequences.** Orders, WhatsApp messages, reminders and anything involving money use ConfirmSheet. Local entries (a sale, stock count) save instantly with UndoToast.
- **Numbers in Indian format:** ₹1,25,000 (lakh grouping), units always shown ("kg", "L", "packet", "peti").
- **Relative, simple dates:** "aaj", "kal", "3 din pehle", not "2026-12-05".
- **Shopkeeper's own words win.** Learn shortcuts like "1 peti = 12 bottle" and use the shop's names for items and people.
- **Friendly errors, always with a way forward:**
  - No internet: "Internet nahi hai. Jo bola wo save hai, net aate hi bhej denge." (No internet. What you said is saved and will be sent when you're back online.) → queue actions offline.
  - Didn't understand: "Maaf kijiye, samajh nahi aaya. Aise boliye: '20 kilo cheeni'." (Sorry, I didn't understand. Try saying: …)
  - Never show stack traces, error codes or English technical messages.
- **Haptics:** light tick on mic press and on confirm; success vibration when an order is sent.
- **Animations:** short (under 300 ms), purposeful (mic pulse, sheet slide). Respect the system "reduce motion" setting.
- **Performance:** must feel instant on a low-end Android phone. Avoid heavy shadows, blur and large images.

## 8. Accessibility and low-literacy support

- Every Parchi message can be replayed aloud (🔊).
- Icons always carry text labels; screen-reader labels on all interactive elements (accessibilityLabel, accessibilityRole).
- Support system font scaling; layouts wrap instead of truncating.
- Keep sentences under about 8 words on screen.
- Contrast: at least 4.5:1 for text; marigold only with ink on top.
- Show one thing at a time; avoid scrolling for the primary action.

## 9. Language and tone

- **Default:** Hinglish in Roman script (how shopkeepers type on WhatsApp). Options: Hindi (Devanagari) and English. All UI strings go through i18n (i18next), never hardcoded.
- **Tone:** respectful, warm, short, like a helpful munim (accountant). Use "aap", "ji".

| Instead of… | Say… |
|---|---|
| "Submit" | "Haan, bhej do" |
| "Cancel" | "Nahi, mat bhejo" |
| "Inventory" | "Maal" |
| "Credit ledger" | "Khata" |
| "Low stock alert" | "Kam hai" / "Khatam hone wala" |
| "Purchase order created" | "Order bhej diya ✓" |
| "Error: network failure" | "Internet nahi hai, baad mein bhej denge" |

## 10. Implementation notes (React Native)

- **Navigation:** React Navigation (bottom tabs + a modal stack for Listening and Confirm).
- **Animations:** react-native-reanimated for the mic pulse and sheets.
- **Bottom sheets:** a standard bottom-sheet library for ConfirmSheet.
- **Icons:** Material Symbols Rounded (or the closest equivalent icon set available in RN).
- **i18n:** i18next + react-i18next; Hinglish, Hindi and English string files.
- **Fonts:** bundle Noto Sans, Noto Sans Devanagari (and Kalam for accents) with the app.
- **Theme:** keep all colours, type and spacing in one theme.ts and never hardcode values in screens.
- **Voice:** the Listening screen streams mic audio to the backend (Gemini Live API) and plays back audio replies; design the UI states around idle → listening → thinking → speaking, with barge-in returning to listening.

Starter theme file:

```ts
// theme.ts
export const colors = {
  paper: '#FBF6EA',
  card: '#FFFDF7',
  ink: '#1C2541',
  inkSoft: '#4A4F63',
  inkMuted: '#6E6A5C',
  marigold: '#F2A541',
  marigoldDeep: '#9A5212',
  rule: '#E6DCC3',
  success: '#2E7D4F',
  danger: '#B3261E',
  warningBg: '#FCEBD3',
};

export const type = {
  display: { fontSize: 34, fontWeight: '700' },
  title:   { fontSize: 26, fontWeight: '700' },
  heading: { fontSize: 22, fontWeight: '600' },
  body:    { fontSize: 18, fontWeight: '400' },
  label:   { fontSize: 16, fontWeight: '600' },
  caption: { fontSize: 16, fontWeight: '400' },
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const radius = { card: 16, pill: 30 };
export const touch = { min: 56, button: 60, micFloating: 72, micHome: 120 };
```

## 11. Hackathon demo priority

If time is short, build these first, in this order, because they appear in the demo video:

1. Home with the big mic and today cards
2. Listening state with live transcript and barge-in
3. Confirm card with "Haan, bhej do" / "Nahi, mat bhejo"
4. Stock list with a low-stock alert
5. Bill scan with review

Khata, Order history, Suppliers and Settings can be simple lists for the demo.

## 12. Do and don't

**Do**

- Make the mic the hero of the app.
- Read everything important aloud and show it on screen.
- Use notebook-style lists and big numbers.
- Confirm before sending anything; offer Undo for everything else.

**Don't**

- Don't add charts, dashboards or analytics screens.
- Don't use English jargon, abbreviations or error codes.
- Don't hide actions in menus, long-press gestures or swipe-only interactions.
- Don't show more than one alert banner or one primary button at a time.
- Don't use small text (under 16sp) or icon-only buttons.
- Don't ask the shopkeeper to type when they could speak.
