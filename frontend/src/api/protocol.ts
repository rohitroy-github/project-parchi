/**
 * App ↔ backend contract.
 *
 * Mirrors Parchi-Backend `app/schemas/protocol.py` and `app/schemas/domain.py`.
 * If the backend changes a message or field, change it here in the same PR
 * and update docs/SPEC.md §3.
 */

// ---------- Shared literals (domain.py) ----------
export type PreferredChannel = 'whatsapp' | 'gmail' | 'call';
export type OrderDraftStatus =
  | 'AWAITING_CONFIRMATION'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'EXPIRED';
export type DispatchStatus = 'DISPATCHED' | 'MOCK_DISPATCHED' | 'FAILED';
export type AlertSeverity = 'critical' | 'warning' | 'ok';

// ---------- Orders ----------
export interface OrderDraftLineItem {
  sku_id: string;
  sku_name: string;
  qty: number;
  unit: string;
  unit_price_inr: number;
  last_price_inr: number;
  last_supplier_name: string;
  line_total_inr: number;
  line_savings_inr: number;
}

export interface SupplierOrderGroup {
  supplier_id: string;
  supplier_name: string;
  channel: PreferredChannel;
  contact_target: string;
  items: OrderDraftLineItem[];
  subtotal_inr: number;
  delivery_eta_text: string;
}

export interface OrderDraft {
  draft_id: string;
  shop_id: string;
  status: OrderDraftStatus;
  orders: SupplierOrderGroup[];
  total_inr: number;
  total_savings_inr: number;
  created_at: string;
  expires_at: string;
}

export interface ConfirmedOrder {
  order_id: string;
  draft_id: string;
  buyer_shop_id?: string | null;
  seller_shop_id?: string | null;
  supplier_id: string;
  supplier_name: string;
  items: OrderDraftLineItem[];
  total_inr: number;
  savings_inr: number;
  dispatch_channel: string;
  dispatch_status: DispatchStatus;
  external_ref: string;
  received?: boolean;
  received_at?: string | null;
  created_at: string;
}

export interface OrderStageItemInput {
  sku_id?: string | null;
  item_query?: string;
  qty: number;
  quote_id?: string | null;
}

export interface OrderStageRequest {
  items: OrderStageItemInput[];
  session_id?: string | null;
}

export interface OrderStageResponse {
  draft_id: string | null;
  shop_id: string;
  status: string;
  orders: SupplierOrderGroup[];
  total_inr: number;
  total_savings_inr: number;
  expires_at: string | null;
  unmatched_items: string[];
  error: string | null;
}

export interface OrderReceiveResponse {
  order: ConfirmedOrder;
  already_received: boolean;
  updated_skus: string[];
}

// ---------- Stock ----------
export type SkuUnit = 'kg' | 'L' | 'packet' | 'piece';

/** domain.py SKU (shops/{shop_id}/inventory/{sku_id}). */
export interface SKU {
  sku_id: string;
  name: string;
  aliases: string[];
  unit: SkuUnit;
  pack_size: number;
  current_qty: number;
  reorder_threshold: number;
  avg_daily_burn: number;
  days_left: number;
  last_cost_price: number;
  last_supplier_id: string;
  last_supplier_name: string;
  updated_at: string;
}

/** POST /inventory body; the backend makes the sku_id when it's left out. */
export interface SKUCreateRequest {
  sku_id?: string | null;
  name: string;
  aliases?: string[];
  unit?: SkuUnit;
  pack_size?: number;
  current_qty?: number;
  reorder_threshold?: number;
  avg_daily_burn?: number;
}

/** PUT /inventory/{sku_id} body: only the fields being changed. */
export type SKUUpdateRequest = Partial<
  Pick<
    SKU,
    | 'name'
    | 'aliases'
    | 'unit'
    | 'pack_size'
    | 'current_qty'
    | 'reorder_threshold'
    | 'avg_daily_burn'
  >
>;

/** GET /orders: confirmed orders, newest first. */
export interface OrdersListResponse {
  shop_id: string;
  orders: ConfirmedOrder[];
  total_count: number;
}

export interface Alert {
  sku_id: string;
  name: string;
  current_qty: number;
  unit: string;
  reorder_threshold: number;
  avg_daily_burn: number;
  days_left: number;
  fill_ratio: number;
  severity: AlertSeverity;
  uplift_note?: string | null;
}

// ---------- ui_event payloads (as emitted by the backend tools) ----------
/** procurement_tools.py execute_confirmed_order → emit_ui_event("ORDER_DISPATCHED") */
export interface OrderDispatchedPayload {
  draft_id: string;
  shop_id: string;
  status: 'CONFIRMED';
  confirmation_source: string;
  orders: ConfirmedOrder[];
  total_inr: number;
  total_savings_inr?: number;
}

/** clerk_tools.py update_stock → emit_ui_event("STOCK_UPDATED") */
export interface StockUpdatedPayload {
  updated: boolean;
  sku_id: string;
  name: string;
  qty_delta: number;
  current_qty: number;
  unit: string;
  days_left: number;
  reason: string;
}

export type UiEventMessage =
  | { type: 'ui_event'; event: 'ORDER_DRAFT_CREATED'; payload: OrderDraft }
  | {
      type: 'ui_event';
      event: 'ORDER_DISPATCHED';
      payload: OrderDispatchedPayload;
    }
  | { type: 'ui_event'; event: 'STOCK_UPDATED'; payload: StockUpdatedPayload }
  | {
      type: 'ui_event';
      event: 'BILL_SCANNED';
      payload: Record<string, unknown>;
    };

// ---------- WebSocket messages ----------
export type ServerMessage =
  | { type: 'audio_chunk'; data: string } // base64 PCM16 24 kHz mono
  | {
      type: 'transcript';
      role: 'user' | 'assistant';
      text: string;
      is_final: boolean;
    }
  | { type: 'interrupted' }
  | { type: 'turn_complete' }
  | { type: 'metrics'; ttfa_ms: number }
  | UiEventMessage;

export type ClientMessage =
  | { type: 'audio_chunk'; data: string } // base64 PCM16 16 kHz mono
  | { type: 'text_input'; text: string }
  | { type: 'video_frame'; data: string }; // base64 JPEG (not used yet)

// ---------- REST responses ----------
export interface HealthResponse {
  status: 'ok';
  live_model: string;
  specialist_model: string;
  local_dev: boolean;
}

export interface AlertsResponse {
  shop_id: string;
  festival_banner: string | null;
  alerts: Alert[];
}

export interface InventoryResponse {
  shop_id: string;
  items: SKU[];
  total_count: number;
}

/** One line of a handwritten list, matched to a SKU when the shop stocks it. */
export interface NoteItem {
  item: string;
  /** 0 when no number was written. */
  qty: number;
  unit: string;
  sku_id: string | null;
  sku_name: string | null;
  current_qty: number | null;
  sku_unit: string | null;
  /** The written amount in the SKU's unit (10 kg atta → 2 packets of 5 kg). */
  sku_qty: number | null;
}

/** POST /notes/read — what the photo says; nothing is changed yet. */
export interface NoteReadResponse {
  /** Pass to the agent so "add to stock" applies this list exactly once. */
  note_id: string;
  items: NoteItem[];
  unmatched_items: string[];
}

/** One item a note added to stock. */
export interface NoteStockedItem {
  sku_id: string;
  name: string;
  qty_delta: number;
  current_qty: number;
  unit: string;
  days_left: number;
}

/**
 * POST /notes/{note_id}/stock: a note is added once; asking again returns
 * already_added with no items and changes nothing.
 */
export interface NoteStockResponse {
  note_id: string;
  already_added: boolean;
  items: NoteStockedItem[];
  skipped: string[];
}

/** One line of a scanned supplier bill that was added to stock. */
export interface InvoiceItem {
  sku_id: string;
  sku_name: string;
  qty: number;
  unit: string;
  unit_price_inr: number;
}

export interface Invoice {
  invoice_id: string;
  supplier_id: string;
  supplier_name: string;
  invoice_date: string;
  gcs_image_uri?: string | null;
  items: InvoiceItem[];
  total_inr: number;
}

/**
 * POST /bills/scan: Gemini reads the bill and the backend adds every line it can
 * match straight to stock (no confirm step) and saves the invoice.
 */
export interface BillScanResponse {
  invoice: Invoice;
  updated_skus: string[];
  unmatched_items: string[];
}

export interface OrderConfirmResponse {
  draft_id: string;
  status: OrderDraftStatus;
  already_confirmed: boolean;
  orders: ConfirmedOrder[];
  total_inr: number;
  total_savings_inr: number;
}

export interface OrderCancelResponse {
  draft_id: string;
  status: OrderDraftStatus;
  message: string;
}

// ---------- Shops ----------
export interface ShopMetadata {
  shop_id: string;
  owner_uid: string;
  shopkeeper_name: string;
  shop_name: string;
  phone: string;
  email: string;
  gst_no: string | null;
  city: string;
  normalized_city: string;
  latitude: number | null;
  longitude: number | null;
  geopoint: { latitude: number; longitude: number } | null;
  geohash: string | null;
  preferred_language: 'hinglish' | 'hi' | 'en' | 'bn';
  created_at: string;
}

export interface ShopSearchParams {
  city?: string;
  lat?: number;
  lng?: number;
  radius_km?: number;
}

export interface ShopsListResponse {
  shops: ShopMetadata[];
  total_count: number;
}

export interface CreateShopRequest {
  shopkeeper_name: string;
  shop_name: string;
  phone: string;
  email: string;
  gst_no?: string | null;
  city: string;
  latitude?: number | null;
  longitude?: number | null;
  preferred_language?: 'hinglish' | 'hi' | 'en' | 'bn';
  owner_uid?: string | null;
  shop_id?: string | null;
  seed_starter_inventory?: boolean;
}

export interface ShopResponse {
  shop: ShopMetadata;
  seeded_skus: number;
}

// ---------- Khata ----------
export type KhataPartyType = 'supplier' | 'shopkeeper';
export type KhataEntryType = 'credit' | 'payment';

export interface KhataUser {
  user_id: string;
  user_name: string;
  aliases: string[];
  phone: string;
  party_type: KhataPartyType;
  shop_id: string | null;
  balance_due_inr: number;
  updated_at: string;
}

export interface KhataUserUpsertRequest {
  user_id?: string | null;
  user_name: string;
  aliases?: string[];
  phone?: string;
  party_type?: KhataPartyType;
  shop_id?: string | null;
  balance_due_inr?: number;
}

export interface KhataUsersListResponse {
  shop_id: string;
  users: KhataUser[];
  total_count: number;
  total_payable_inr: number;
}

export interface KhataEntry {
  entry_id: string;
  user_id: string;
  amount_inr: number;
  entry_type: KhataEntryType;
  note: string;
  created_at: string;
}

export interface KhataEntriesListResponse {
  shop_id: string;
  user_id: string;
  entries: KhataEntry[];
  total_count: number;
}

export interface KhataEntryCreateRequest {
  amount_inr: number;
  entry_type: KhataEntryType;
  note?: string;
}

export interface KhataEntryResponse {
  shop_id: string;
  user: KhataUser;
  entry: KhataEntry;
}

// ---------- Cross-shop supplier quotes ----------
export type SupplierQuoteStatus = 'active' | 'sold' | 'inactive' | 'expired';

export interface QuoteSellerInfo {
  user_id: string | null;
  shop_id: string;
  shop_name: string;
  shopkeeper_name: string;
  phone: string;
  city: string;
}

export interface SupplierQuote {
  quote_id: string;
  id: string;
  shop_id: string;
  owner_id: string | null;
  supplier_id: string;
  supplier_name: string;
  source_type: 'shop_resale';
  article_id: string;
  sku_id: string;
  item: string;
  qty: number;
  unit: string;
  price: number;
  unit_price_inr: number;
  supplier_price: number | null;
  note: string;
  status: SupplierQuoteStatus;
  city: string;
  normalized_city: string;
  latitude: number | null;
  longitude: number | null;
  preferred_channel: PreferredChannel;
  contact_target: string;
  delivery_eta_days: number;
  credit_days: number;
  valid_date: string;
  seller: QuoteSellerInfo | null;
  distance_km: number | null;
  created_at: string;
  updated_at: string;
}

export interface SupplierQuoteSearchParams {
  city?: string;
  lat?: number;
  lng?: number;
  radius_km?: number;
  status?: SupplierQuoteStatus;
  article_id?: string;
  sku_id?: string;
  exclude_shop_id?: string;
  min_price?: number;
  max_price?: number;
  sort_by?: 'price' | 'distance' | 'updated_at';
  limit?: number;
}

export type NearestSupplierQuoteSearchParams = Omit<
  SupplierQuoteSearchParams,
  'lat' | 'lng' | 'sort_by' | 'min_price' | 'max_price'
> & {
  lat: number;
  lng: number;
};

export interface SupplierQuotesListResponse {
  quotes: SupplierQuote[];
  total_count: number;
}

// ---------- Parsing ----------
const SERVER_TYPES = new Set([
  'audio_chunk',
  'transcript',
  'interrupted',
  'turn_complete',
  'metrics',
  'ui_event',
]);

/** Parse one WebSocket text frame. Returns null for anything we don't understand. */
export function parseServerMessage(raw: string): ServerMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const type = (value as { type?: unknown }).type;
  if (typeof type !== 'string' || !SERVER_TYPES.has(type)) {
    return null;
  }
  return value as ServerMessage;
}
