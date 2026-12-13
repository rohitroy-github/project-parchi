Here is a copy-pasteable API testing guide with exact sample request bodies for the frontend team.

**Base URL:** `https://parchi-backend-159267658275.asia-south1.run.app`  
**Demo Shop ID (already seeded):** `shop_demo_01`

---

### 1. Auth & Shopkeeper Onboarding

*(Every user is a shopkeeper with a `shop_id`. Shopkeepers can also sell excess stock from their own inventory to other shopkeepers — there are no separate independent vendor accounts.)*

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
  "latitude": 22.5726,
  "longitude": 88.3639,
  "preferred_language": "hinglish",
  "voice_rate": 1.0,
  "preferred_channel": "whatsapp",
  "seed_starter_inventory": true
}
```
*(Note: `gst_no`, `latitude`, and `longitude` are optional; if passing `latitude`, `longitude` must also be provided. Duplicate email returns `409` with `{"detail": "...", "messageKey": "auth.error.emailInUse"}`.)*

#### `POST /api/v1/auth/login` *(200 OK)*
```json
{
  "email": "ramesh.gupta@example.com",
  "password": "password123"
}
```
*(Returns `{ ok, user, profile, shop_id, role, access_token, token_type }`. Wrong credentials return `401` with `messageKey: "auth.error.wrongCredentials"`.)*

#### `GET /api/v1/auth/me` *(200 OK)*
Header:
```text
Authorization: Bearer <access_token>
```

#### `GET /api/v1/auth/profile/{uid}` *(200 OK)*
No request body.

#### `PUT /api/v1/auth/profile/{uid}` *(200 OK)*
*(All fields optional — send only fields you want to update; keeps `shops/{shop_id}` metadata in sync)*
```json
{
  "shopkeeper_name": "Ramesh Gupta",
  "shop_name": "Gupta Kirana Store",
  "phone": "9876543210",
  "gst_no": "27AABCU9603R1ZM",
  "city": "Kolkata",
  "latitude": 22.5726,
  "longitude": 88.3639,
  "preferred_language": "hi",
  "voice_rate": 1.2,
  "preferred_channel": "whatsapp",
  "contact_target": "9876543210"
}
```
*(Allowed `preferred_language`: `"hinglish" | "hi" | "en" | "bn"`; allowed `voice_rate`: `0.8 | 1.0 | 1.2`; allowed `preferred_channel`: `"whatsapp" | "gmail" | "call"`.)*

---

### 2. Shop Tenant Endpoints

#### `GET /api/v1/shops` *(200 OK)*
Lists registered shops. Optional query params: `city`, `lat`, `lng`, `radius_km` (both `lat` and `lng` must be provided together).  
No request body.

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
  "latitude": 25.5941,
  "longitude": 85.1376,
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
  "last_supplier_id": "shop_metro_dairy",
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

### 4. Orders, Bill Scan & Handwritten Notes

#### `POST /api/v1/shops/{shop_id}/orders/stage` *(200 OK)*
Compares peer-shop resale offers and stages a 5-minute `AWAITING_CONFIRMATION` order draft. Pass either `quote_id` (to order from a specific shopkeeper's offer) or `sku_id` / `item_query` (to pick the best price automatically).
```json
{
  "items": [
    {
      "item_query": "sarson tel",
      "qty": 15
    },
    {
      "sku_id": "atta_5kg",
      "qty": 10,
      "quote_id": "rq_abc123def456"
    }
  ],
  "session_id": "rest_sess_01"
}
```
*(Also accepts `item` / `name` for `item_query`, and `quantity` / `amount` for `qty`.)*

#### `POST /api/v1/shops/{shop_id}/orders/{draft_id}/confirm` *(200 OK)*
Atomically confirms a staged draft, deducts the ordered quantity from the selling shopkeeper's resale quote and inventory, dispatches POs, records incoming sales orders for the selling shop, and (when `on_credit: true`) logs the order amount as payable debt in `{shop_id}`'s khata against that seller.
```json
{
  "confirmation_source": "tap",
  "on_credit": false
}
```
*(Allowed `confirmation_source`: `"tap" | "voice"`; optional `on_credit` defaults to `false`. Returns `404` if draft missing, `409` if expired, cancelled, or seller stock is insufficient.)*

#### `POST /api/v1/shops/{shop_id}/orders/{draft_id}/cancel` *(200 OK)*
No request body.

#### `GET /api/v1/shops/{shop_id}/orders` *(200 OK)*
Lists confirmed purchase orders placed by `{shop_id}` (sorted newest first).  
No request body.

#### `POST /api/v1/shops/{shop_id}/orders/{order_id}/receive` *(200 OK)*
Idempotently marks a confirmed purchase order as received and adds its line-item quantities to `{shop_id}`'s inventory.  
If a buyer inventory SKU is missing, creates it using the order item's SKU ID, name, unit, quantity, purchase price, and supplier details. Fields not present in the order use inventory schema defaults (including `pack_size: 1`, zero reorder threshold, and zero daily burn). Creation/stock updates and marking the order received occur in the same transaction. Repeated calls do not add stock again; previously received orders are not retroactively reconciled.
No request body.

#### `GET /api/v1/shops/{shop_id}/sales-orders` *(200 OK)*
Lists incoming resale orders placed by other shopkeepers against `{shop_id}`'s excess-stock listings.  
No request body.

#### `POST /api/v1/shops/{shop_id}/bills/scan` *(200 OK)*
Bill image storage is temporarily disabled. Invoice records are saved with `gcs_image_uri: null`; matched inventory is still restocked.
- **JSON option:**
  ```json
  {
    "image_b64": "<base64_encoded_jpeg_or_png>"
  }
  ```
- **Multipart option (`multipart/form-data`):** form field `file` containing a JPEG or PNG image. Set the file's content type to `image/png` for PNG uploads.

#### `POST /api/v1/shops/{shop_id}/notes/read` *(200 OK)*
Reads a photo of a handwritten list (`parchi`) and matches items to inventory SKUs without changing stock.
- **JSON option:**
  ```json
  {
    "image_b64": "<base64_encoded_jpeg_or_png_or_data_uri>"
  }
  ```
- **Multipart option (`multipart/form-data`):** form field `file` containing the image binary.

#### `POST /api/v1/shops/{shop_id}/notes/{note_id}/stock` *(200 OK)*
Idempotently adds the matched items from a previously read handwritten note to stock once.  
No request body.

---

### 5. Khata (`shops/{shop_id}/khata/{user_id}/entries`)

*(Khata tracks debt owed **by `{shop_id}`** to wholesale `"supplier"`s or peer `"shopkeeper"`s — never retail customers. `credit` increases the debt owed; `payment` records a repayment and reduces it.)*

#### `GET /api/v1/shops/{shop_id}/khata` *(200 OK)*
Lists all supplier/shopkeeper debt accounts owed by `{shop_id}` along with `total_payable_inr`. Optional query param: `party_type=supplier|shopkeeper`.  
No request body.

#### `POST /api/v1/shops/{shop_id}/khata` *(201 Created)*
Creates or updates a supplier or peer-shopkeeper debt account under `shops/{shop_id}/khata/{user_id}`.
```json
{
  "user_id": "gupta_traders",
  "user_name": "Gupta Traders",
  "aliases": ["gupta", "gupta traders", "gupta ji"],
  "phone": "+919831000001",
  "party_type": "shopkeeper",
  "shop_id": "shop_gupta_traders",
  "balance_due_inr": 4500.0
}
```
*(Required: `user_name` — or alias `supplier_name`. Allowed `party_type`: `"supplier" | "shopkeeper"`, defaults to `"supplier"`. Optional `user_id` — or alias `supplier_id` — is slugified from `user_name` if omitted.)*

#### `GET /api/v1/shops/{shop_id}/khata/{user_id}` *(200 OK)*
Fetches a single supplier/shopkeeper debt account.  
No request body.

#### `DELETE /api/v1/shops/{shop_id}/khata/{user_id}` *(200 OK)*
Deletes a supplier/shopkeeper debt account and its ledger entries.  
No request body. Returns `{"deleted": true, "user_id": "gupta_traders"}`; returns 404 if the account does not exist.

#### `GET /api/v1/shops/{shop_id}/khata/{user_id}/entries` *(200 OK)*
Lists debt and repayment ledger entries under `shops/{shop_id}/khata/{user_id}/entries`.  
No request body.

#### `POST /api/v1/shops/{shop_id}/khata/{user_id}/entries` *(201 Created)*
Atomically updates `balance_due_inr` and appends an entry under `shops/{shop_id}/khata/{user_id}/entries`.
```json
{
  "amount_inr": 250.0,
  "entry_type": "credit",
  "note": "Goods bought on credit from Gupta Traders"
}
```
*(Required: `amount_inr > 0`, `entry_type`: `"credit" | "payment"`, where `"credit"` increases debt owed by `{shop_id}` and `"payment"` records repayment to the supplier/shopkeeper.)*

---

### 6. Shopkeeper Excess-Stock Resale Quotes (`resale_quotes` & `supplier_quotes`)

Shopkeepers sell excess inventory to other shopkeepers exclusively through `/api/v1/shops/{shop_id}/resale-quotes`. Every quote must map to an existing inventory SKU in `shops/{shop_id}/inventory`, cannot exceed available unallocated inventory (`current_qty - already_listed_active_qty`), and atomically syncs to top-level `supplier_quotes/{quote_id}` with the same `quote_id`.

#### `GET /api/v1/shops/{shop_id}/resale-quotes` *(200 OK)*
Lists `{shop_id}`'s own excess-stock resale quotes (active, sold, inactive, expired).  
No request body.

#### `POST /api/v1/shops/{shop_id}/resale-quotes` *(201 Created)*
Lists excess inventory for sale to other shopkeepers (e.g., offering 10 out of 40 packets of `atta_5kg`).
```json
{
  "sku_id": "atta_5kg",
  "item": "Aashirvaad Atta 5 kg",
  "qty": 10,
  "unit": "packet",
  "price": 218.0,
  "supplier_price": 235.0,
  "note": "Surplus festive stock",
  "status": "active",
  "preferred_channel": "whatsapp",
  "delivery_eta_days": 1,
  "credit_days": 0
}
```
*(Required: `price > 0` — or alias `unit_price_inr` — and at least one of `sku_id`, `article_id`, or `item`. `unit` is optional and defaults to the inventory SKU's unit; incompatible units return `400`, missing SKU returns `404`, and `qty > available` returns `409`.)*

#### `PUT /api/v1/shops/{shop_id}/resale-quotes/{quote_id}` *(200 OK)*
*(All fields optional — partial update)*  
Atomically updates both `shops/{shop_id}/resale_quotes/{quote_id}` and `supplier_quotes/{quote_id}`. Manually changing `status` from `"active"` to `"sold"` deducts `qty` from inventory; toggling `"sold"` back to `"active"` restores it.
```json
{
  "qty": 15,
  "price": 212.0,
  "status": "sold",
  "note": "Sold offline via WhatsApp"
}
```

#### `DELETE /api/v1/shops/{shop_id}/resale-quotes/{quote_id}` *(200 OK)*
Atomically deletes the quote from both collections.  
No request body. Returns `{"deleted": true, "quote_id": "rq_example"}`; returns 404 if the quote does not exist.

#### `GET /api/v1/shops/{shop_id}/resale-quotes/nearby` *(200 OK)*
Queries active excess-stock offers from other shops (`exclude_shop_id={shop_id}`) by `city` or `lat`+`lng`+`radius_km`, `article_id`/`sku_id`, `status`, `sort_by`, `limit`.  
No request body.

#### `GET /api/v1/supplier-quotes` *(200 OK)*
Read-only cross-shop discovery query (`city`, `lat`, `lng`, `radius_km`, `status`, `article_id`, `sku_id`, `exclude_shop_id`, `min_price`, `max_price`, `sort_by`, `limit`).  
No request body.

#### `GET /api/v1/supplier-quotes/nearest` *(200 OK)*
Nearest-shopkeeper quote query via geohash + Haversine distance (`lat`, `lng`, `radius_km`, `city`, `article_id`, `sku_id`, `status`, `exclude_shop_id`, `limit`).  
No request body.

#### `GET /api/v1/supplier-quotes/{quote_id}` *(200 OK)*
Fetches a single quote from top-level `supplier_quotes/{quote_id}`.  
No request body.

---

### 7. Live Voice / Vision WebSocket, Health & Internal Pub/Sub

**WebSocket URL:** `wss://parchi-backend-159267658275.asia-south1.run.app/ws/voice/{shop_id}?session_id=sess_01`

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

#### `POST /internal/pubsub/events` *(200 OK)*
Cloud Pub/Sub HTTP push worker syncing `Google Sheets` and `BigQuery`:
```json
{
  "message": {
    "data": "<base64_encoded_utf8_json_of_ParchiEvent>",
    "messageId": "msg_123",
    "attributes": {
      "event_type": "inventory.updated"
    }
  },
  "subscription": "projects/parchi/subscriptions/parchi-events-push"
}
```
Decoded `ParchiEvent` JSON inside `message.data`:
```json
{
  "event_type": "inventory.updated",
  "shop_id": "shop_demo_01",
  "payload": {
    "sku_id": "mustard_oil_1l",
    "sku_name": "Fortune Mustard Oil 1L",
    "qty_delta": -2.0,
    "new_qty": 5.0,
    "unit_price_inr": 148.0,
    "reason": "counter_sale"
  }
}
```

*(Interactive Swagger docs are also available at `https://parchi-backend-159267658275.asia-south1.run.app/docs`.)*
