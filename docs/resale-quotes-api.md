# Resale quotes: how the app uses the backend

**Status:** built by the backend team and deployed. The full API reference is in `backend/parchi_api.md`. This note covers only what the frontend relies on.

## What it's for

A kirana shop offers surplus stock to other shops in the same city, below the supplier's price. Other shops see the offer in **Quotes → Nearby** and call or WhatsApp the seller.

## Endpoints the app calls

All of them are under `/api/v1/shops/{shop_id}`.

| App action | Call |
|---|---|
| My offers | `GET /resale-quotes` |
| Nearby offers (same city, other shops, active) | `GET /resale-quotes/nearby` |
| New offer | `POST /resale-quotes` with `{sku_id?, item, qty, unit, price, supplier_price, note}` |
| Edit, mark sold, make live again | `PUT /resale-quotes/{id}` with the same fields plus `status` |
| Delete | `DELETE /resale-quotes/{id}` |

## Rules from the backend that the app follows

- **Every offer comes from a stock item.** The app sends `sku_id` when it matches the item to the shop's stock. Otherwise the server matches `item` by name, and returns 404 if nothing matches.
- **The unit must be the stock item's unit.** For example, Aashirvaad Atta 5 kg is counted in `packet`. A dictated "50 kilo atta at ₹430/kg" is converted to 10 packet at ₹2,150, which keeps the same total. The form shows the stock item and offers a "use packet" fix.
- **You can't offer more than you have.** The limit is stock minus what's already offered (409).
- **Selling takes the quantity out of stock.** Marking an offer sold removes its quantity from inventory, and making it live again puts it back. Deleting doesn't touch stock.

## Errors the app shows

| Server answer | What the shopkeeper sees |
|---|---|
| 404 "No matching inventory SKU …" | "This item isn't in your stock…" |
| 400 "Unit 'kg' does not match … unit 'packet'" | "Offer this in packet…" |
| 409 "Insufficient inventory … available 11" | "You only have 11 free to offer…" |
| No answer within 8 s, or offline | "Couldn't reach the server…" |

If a server doesn't have these routes at all (plain 404 "Not Found"), the app keeps offers on the phone and shows labelled sample shops under Nearby. The client is `createRestQuotesApi` in `frontend/src/state/quotes.ts`.
