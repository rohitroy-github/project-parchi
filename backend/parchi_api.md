Here is a copy-pasteable API testing guide with exact sample request bodies for the frontend team.

**Base URL:** `https://parchi-backend-159267658275.asia-south1.run.app`  
**Demo Shop ID (already seeded):** `shop_demo_01`

---

### 1. Auth & Shopkeeper Onboarding

#### `POST /api/v1/auth/signup` *(201 Created)*
Creates a shopkeeper account, assigns a unique `shop_id`, and seeds starter inventory by default (`seed_starter_inventory: true`).
```json
{
  "shopkeeper_name": "Ramesh Gupta",
  "shop_name": "Gupta Kirana Store",
  "phone": "+91 98765 43210",
  "email": "ramesh.gupta@example.com",
  "password": "password123",
  "gst_no": "27AABCU9603R1ZM",
  "city": "Kolkata",
  "preferred_language": "hinglish",
  "voice_rate": 1.0,
  "seed_starter_inventory": true
}
```
*(Note: `gst_no` can be `null` or `""`. Duplicate email returns `409` with `{"detail": "...", "messageKey": "auth.error.emailInUse"}`.)*

#### `POST /api/v1/auth/login` *(200 OK)*
```json
{
  "email": "ramesh.gupta@example.com",
  "password": "password123"
}
```
*(Returns `{ ok, user, profile, shop_id, access_token, token_type }`. Wrong credentials return `401` with `messageKey: "auth.error.wrongCredentials"`.)*

#### `GET /api/v1/auth/me` *(200 OK)*
Header:
```text
Authorization: Bearer <access_token>
```

#### `PUT /api/v1/auth/profile/{uid}` *(200 OK)*
*(All fields optional — send only fields you want to update)*
```json
{
  "preferred_language": "hi",
  "voice_rate": 1.2,
  "city": "Kolkata"
}
```
*(Allowed `preferred_language`: `"hinglish" | "hi" | "en" | "bn"`; allowed `voice_rate`: `0.8 | 1.0 | 1.2`.)*

---

### 2. Shop Tenant Endpoints

#### `POST /api/v1/shops` *(201 Created)*
Creates a shop with an auto-generated unique `shop_id` (or pass `"shop_id"` explicitly).
```json
{
  "shopkeeper_name": "Asha Devi",
  "shop_name": "Asha General Store",
  "phone": "9811122233",
  "email": "asha@example.com",
  "gst_no": null,
  "city": "Patna",
  "preferred_language": "hinglish",
  "seed_starter_inventory": true
}
```

#### `GET /api/v1/shops/{shop_id}` *(200 OK)*
No request body.

---

### 3. Inventory CRUD & Alerts

#### `GET /api/v1/shops/{shop_id}/inventory` *(200 OK)*
No request body.

#### `POST /api/v1/shops/{shop_id}/inventory` *(201 Created)*
```json
{
  "name": "Amul Paneer 200g",
  "aliases": ["paneer", "amul paneer"],
  "unit": "packet",
  "pack_size": 1.0,
  "current_qty": 12,
  "reorder_threshold": 5,
  "avg_daily_burn": 2.0,
  "last_cost_price": 85.0,
  "last_supplier_id": "metro_dairy",
  "last_supplier_name": "Metro Dairy Distributors"
}
```
*(Allowed `unit`: `"kg" | "L" | "packet" | "piece"`.)*

#### `PUT /api/v1/shops/{shop_id}/inventory/{sku_id}` *(200 OK)*
*(All fields optional)*
```json
{
  "name": "Fresh Amul Paneer 200g",
  "current_qty": 6,
  "reorder_threshold": 5
}
```

#### `DELETE /api/v1/shops/{shop_id}/inventory/{sku_id}` *(200 OK)*
No request body.

#### `GET /api/v1/shops/{shop_id}/alerts` *(200 OK)*
No request body.

---

### 4. Orders & Bill Scan

#### `POST /api/v1/shops/{shop_id}/orders/{draft_id}/confirm` *(200 OK)*
```json
{
  "confirmation_source": "tap"
}
```

#### `POST /api/v1/shops/{shop_id}/orders/{draft_id}/cancel` *(200 OK)*
No request body.

#### `GET /api/v1/shops/{shop_id}/orders` *(200 OK)*
No request body.

#### `POST /api/v1/shops/{shop_id}/bills/scan` *(200 OK)*
- **JSON option:**
  ```json
  {
    "image_b64": "<base64_encoded_jpeg_or_png>"
  }
  ```
- **Multipart option (`multipart/form-data`):** form field `file` containing the image binary.

---

### 5. Live Voice / Vision WebSocket

**URL:** `wss://parchi-backend-159267658275.asia-south1.run.app/ws/voice/{shop_id}?session_id=sess_01`

**Client → Server sample frames:**
```json
{ "type": "text_input", "text": "20 kilo cheeni aur 15 litre tel order kar do" }
```
```json
{ "type": "audio_chunk", "data": "<base64_pcm16_16khz_mono>" }
```
```json
{ "type": "video_frame", "data": "<base64_jpeg>" }
```

**Health Check:** `GET /health` *(no body)*

---

### 6. Vendors, Khata (`khata/{user_id}/entries`), and Unified Quotes (`supplier_quotes` & `resale-quotes`)

#### Independent Vendor Signup & Vendors API
- `POST /api/v1/auth/signup-vendor` *(201 Created)* — registers an independent vendor without opening a shop (`shop_id: null`, `role: "vendor"`).
- `POST /api/v1/vendors` *(201 Created)* / `GET /api/v1/vendors` / `GET /api/v1/vendors/{vendor_id}` / `PUT /api/v1/vendors/{vendor_id}`

#### Shop Khata (`shops/{shop_id}/khata/{user_id}/entries`)
- `GET /api/v1/shops/{shop_id}/khata` — lists khata counterparty accounts (`customer`, `shopkeeper`, or `vendor`).
- `POST /api/v1/shops/{shop_id}/khata` *(201 Created)* — creates/updates a khata account under `shops/{shop_id}/khata/{user_id}`.
- `GET /api/v1/shops/{shop_id}/khata/{user_id}/entries` — lists ledger entries under `shops/{shop_id}/khata/{user_id}/entries`.
- `POST /api/v1/shops/{shop_id}/khata/{user_id}/entries` *(201 Created)* — atomically updates `balance_due_inr` and appends an entry under `shops/{shop_id}/khata/{user_id}/entries`.

#### Shop Resale Quotes & Unified Top-Level `supplier_quotes`
- `GET /api/v1/shops/{shop_id}/resale-quotes` — lists shop's own `resale_quotes`.
- `POST /api/v1/shops/{shop_id}/resale-quotes` *(201 Created)* — creates one shared `quote_id` and atomically writes the exact same entry to `shops/{shop_id}/resale_quotes/{quote_id}` and `supplier_quotes/{quote_id}`.
- `PUT /api/v1/shops/{shop_id}/resale-quotes/{quote_id}` / `DELETE /api/v1/shops/{shop_id}/resale-quotes/{quote_id}` — atomically syncs updates/deletes across both collections.
- `GET /api/v1/shops/{shop_id}/resale-quotes/nearby` — queries `supplier_quotes` by city or geopoint/geohash, excluding `shop_id`.
- `GET /api/v1/supplier-quotes` — cross-shop query (`city`, `lat`, `lng`, `radius_km`, `status`, `article_id`, `min_price`, `max_price`, `sort_by`) without requiring `shop_id` or `owner_id`.
- `GET /api/v1/supplier-quotes/nearest` — nearest-supplier query via geohash + Haversine distance (`lat`, `lng`, `radius_km`, `article_id`, `status`).
- `POST /api/v1/supplier-quotes` / `GET /api/v1/supplier-quotes/{quote_id}` / `PUT /api/v1/supplier-quotes/{quote_id}` / `DELETE /api/v1/supplier-quotes/{quote_id}`

*(Interactive Swagger docs are also available at `https://parchi-backend-159267658275.asia-south1.run.app/docs`.)*