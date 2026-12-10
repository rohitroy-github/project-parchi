# Resale quotes API (shop-to-shop surplus offers)

**For:** backend team · **Status:** the app is built and waiting for these endpoints.

## What it's for

A kirana shop with surplus stock offers it to other kirana shops in the same city, at a price below what suppliers charge. For example: "50 kg atta at ₹430/kg (supplier charges ₹440)". Other shops see the offer in **Quotes → Nearby** and call or WhatsApp the seller. No payment or ordering happens in the app.

"Nearby" means the **same city** (`shops.city`, matched case-insensitively and ignoring extra spaces). Area or distance can come later.

## Frontend behaviour today

The app calls the endpoints below. If one returns **404 or 405**, the app:
- keeps the shop's own offers on the phone, and
- shows clearly labelled *sample* shops under Nearby.

As soon as the endpoints exist, the app switches to them with no app change. The code is `createRestQuotesApi` in `frontend/src/state/quotes.ts`.

## Data: `resale_quotes` collection

| field | type | notes |
|---|---|---|
| `id` | string | server-generated |
| `shop_id` | string | seller's shop (from the path; never trust the body) |
| `item` | string | 1–80 chars, e.g. "Aashirvaad Atta" |
| `qty` | number | > 0, how much is on offer |
| `unit` | string | `kg`, `g`, `L`, `ml`, `packet`, `piece`, `dozen` or `bori` |
| `price` | number | > 0, seller's price per unit in ₹ |
| `supplier_price` | number \| null | > 0 if given; what suppliers charge per unit (for comparison) |
| `note` | string | 0–200 chars, e.g. "Pickup by evening" |
| `status` | `"active"` \| `"sold"` | defaults to `active` |
| `city` | string | copied from the seller's shop at create/update, for the nearby query |
| `created_at`, `updated_at` | ISO 8601 string | server-set |

## Endpoints

All of them sit under `/api/v1/shops/{shop_id}`, with the same auth as the other shop routes.

### `GET /resale-quotes`
Returns the shop's own offers, both active and sold, newest first.
```json
{ "quotes": [ResaleQuote, ...] }
```

### `POST /resale-quotes`
Creates an offer. Returns **201** with the saved `ResaleQuote`.
```json
{ "item": "Aashirvaad Atta", "qty": 50, "unit": "kg", "price": 430,
  "supplier_price": 440, "note": "", "status": "active" }
```

### `PUT /resale-quotes/{id}`
Updates an offer: the same body as POST (with `id` echoed, which can be ignored). It is also used to mark an offer sold (`"status": "sold"`) or live again. Returns the saved `ResaleQuote`. It returns **404** if the offer belongs to another shop.

### `DELETE /resale-quotes/{id}`
Returns **204** (or 200). It returns **404** if the offer belongs to another shop.

### `GET /resale-quotes/nearby`
Returns **active** offers from **other** shops in the same city as `{shop_id}`, newest first, up to 100. Each offer includes the seller's contact details so the buyer can call or WhatsApp:
```json
{ "quotes": [
  { "...ResaleQuote fields...": "",
    "seller": { "shop_id": "shop_x", "shop_name": "Gupta Kirana",
                "shopkeeper_name": "Mohan Gupta", "phone": "9876543210",
                "city": "Kolkata" } }
] }
```
`phone` is the 10-digit number from the seller's profile.

## Validation and errors
- **422** for a missing or invalid field. The app checks the same rules before saving: item present, `qty` > 0, `price` > 0.
- Don't reject an offer whose `price` is at or above `supplier_price`. The app warns the seller but still allows it.

## Suggested Firestore index
`resale_quotes`: `city` ASC, `status` ASC, `updated_at` DESC (for `/nearby`).
