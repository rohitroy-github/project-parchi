/**
 * Inventory and past orders for the Maal and Orders pages.
 *
 * Live backend: the Maal page shows GET /inventory, refetches after every
 * STOCK_UPDATED / BILL_SCANNED, and saves edits to /inventory; Orders shows
 * GET /orders plus anything confirmed since. Mock backend: inventory edits are
 * saved in AsyncStorage and past orders are sample data.
 */
import type { ConfirmedOrder, SKU, SkuUnit } from '../api/protocol';

export const UNITS = ['kg', 'g', 'L', 'packet', 'piece'] as const;
export type Unit = (typeof UNITS)[number];

export interface InventoryItem {
  id: string;
  name: string;
  qty: number;
  unit: Unit;
  /** Show "Kam hai" at or below this quantity. */
  lowAt: number;
}

/** Slider range and step for each unit, so 200 kg and 750 g are both easy to reach. */
export const QTY_RANGE: Record<Unit, { max: number; step: number }> = {
  kg: { max: 500, step: 1 },
  g: { max: 5000, step: 50 },
  L: { max: 200, step: 1 },
  packet: { max: 200, step: 1 },
  piece: { max: 500, step: 1 },
};

/** Keep a quantity on the unit's slider: inside 0…max and on a step. */
export function clampQty(qty: number, unit: Unit): number {
  const { max, step } = QTY_RANGE[unit];
  const stepped = Math.round(qty / step) * step;
  return Math.min(max, Math.max(0, stepped));
}

export const isLow = (item: InventoryItem) => item.qty <= item.lowAt;

/** Backend SKUs → Maal page rows (the id stays the sku_id). */
export function inventoryFromSkus(skus: SKU[]): InventoryItem[] {
  return skus.map(sku => ({
    id: sku.sku_id,
    name: sku.name,
    qty: sku.current_qty,
    unit: sku.unit,
    lowAt: sku.reorder_threshold,
  }));
}

/**
 * A Maal page row as backend SKU fields. The backend has no grams, so grams
 * are sent as kg (750 g → 0.75 kg).
 */
export function skuFields(item: Omit<InventoryItem, 'id'>): {
  name: string;
  unit: SkuUnit;
  current_qty: number;
  reorder_threshold: number;
} {
  const grams = item.unit === 'g';
  return {
    name: item.name.trim(),
    unit: item.unit === 'g' ? 'kg' : item.unit,
    current_qty: grams ? item.qty / 1000 : item.qty,
    reorder_threshold: grams ? item.lowAt / 1000 : item.lowAt,
  };
}

export const SAMPLE_INVENTORY: InventoryItem[] = [
  { id: 'rice', name: 'Chawal / Rice', qty: 120, unit: 'kg', lowAt: 50 },
  { id: 'sooji', name: 'Sooji', qty: 35, unit: 'kg', lowAt: 15 },
  { id: 'atta', name: 'Aashirvaad Atta 5 kg', qty: 6, unit: 'packet', lowAt: 8 },
  { id: 'cheeni', name: 'Cheeni / Sugar', qty: 18, unit: 'kg', lowAt: 15 },
  { id: 'tel', name: 'Sarson tel / Mustard oil', qty: 7, unit: 'L', lowAt: 10 },
  { id: 'chana', name: 'Chana dal', qty: 14, unit: 'kg', lowAt: 8 },
  { id: 'haldi', name: 'Haldi powder', qty: 750, unit: 'g', lowAt: 500 },
  { id: 'parle', name: 'Parle-G biscuit', qty: 48, unit: 'piece', lowAt: 24 },
];

// ---------- Inventory reducer ----------

export type InventoryAction =
  | { type: 'load'; items: InventoryItem[] }
  | { type: 'add'; item: Omit<InventoryItem, 'id'>; id: string }
  | { type: 'update'; id: string; changes: Partial<Omit<InventoryItem, 'id'>> }
  | { type: 'remove'; id: string };

export function inventoryReducer(
  items: InventoryItem[],
  action: InventoryAction,
): InventoryItem[] {
  switch (action.type) {
    case 'load':
      return action.items;
    case 'add': {
      const name = action.item.name.trim();
      if (!name) return items;
      const unit = action.item.unit;
      return [
        ...items,
        { ...action.item, id: action.id, name, qty: clampQty(action.item.qty, unit) },
      ];
    }
    case 'update':
      return items.map(item => {
        if (item.id !== action.id) return item;
        const next = { ...item, ...action.changes };
        const name = next.name.trim();
        return {
          ...next,
          name: name || item.name,
          qty: clampQty(next.qty, next.unit),
        };
      });
    case 'remove':
      return items.filter(item => item.id !== action.id);
  }
}

// ---------- Orders ----------

export type OrderStatus = 'sent' | 'delivered' | 'pending';

export interface OrderLine {
  name: string;
  qty: number;
  unit: string;
  /** Price per unit, in rupees. */
  rate: number;
}

export interface ShopOrder {
  /** Shown to the shopkeeper, e.g. "PO-1045". */
  id: string;
  date: string; // ISO
  supplier: string;
  channel: string;
  status: OrderStatus;
  lines: OrderLine[];
}

export const orderTotal = (order: ShopOrder) =>
  order.lines.reduce((sum, line) => sum + line.qty * line.rate, 0);

const DAY_MS = 24 * 60 * 60 * 1000;

/** Sample past orders, dated back from `now` so the list always looks recent. */
export function sampleOrders(now: Date = new Date()): ShopOrder[] {
  const daysAgo = (n: number, hour: number) => {
    const d = new Date(now.getTime() - n * DAY_MS);
    d.setHours(hour, 15, 0, 0);
    return d.toISOString();
  };
  return [
    {
      id: 'PO-1045',
      date: daysAgo(1, 10),
      supplier: 'Mishra Traders',
      channel: 'WhatsApp',
      status: 'sent',
      lines: [
        { name: 'Chawal / Rice', qty: 200, unit: 'kg', rate: 58 },
        { name: 'Sooji', qty: 50, unit: 'kg', rate: 44 },
      ],
    },
    {
      id: 'PO-1044',
      date: daysAgo(3, 17),
      supplier: 'Gupta Traders',
      channel: 'Call',
      status: 'delivered',
      lines: [
        { name: 'Cheeni / Sugar', qty: 20, unit: 'kg', rate: 42 },
        { name: 'Chana dal', qty: 10, unit: 'kg', rate: 96 },
      ],
    },
    {
      id: 'PO-1043',
      date: daysAgo(6, 11),
      supplier: 'Sharma Wholesale',
      channel: 'WhatsApp',
      status: 'delivered',
      lines: [
        { name: 'Sarson tel / Mustard oil', qty: 15, unit: 'L', rate: 141 },
        { name: 'Aashirvaad Atta 5 kg', qty: 10, unit: 'packet', rate: 265 },
        { name: 'Parle-G biscuit', qty: 96, unit: 'piece', rate: 5 },
      ],
    },
    {
      id: 'PO-1042',
      date: daysAgo(9, 9),
      supplier: 'Mishra Traders',
      channel: 'WhatsApp',
      status: 'pending',
      lines: [{ name: 'Haldi powder', qty: 2, unit: 'kg', rate: 320 }],
    },
  ];
}

/**
 * Order history from the backend plus orders confirmed since it loaded,
 * once each (by order_id), newest first.
 */
export function mergeOrders(
  recent: ConfirmedOrder[],
  history: ConfirmedOrder[],
): ConfirmedOrder[] {
  const byId = new Map<string, ConfirmedOrder>();
  [...history, ...recent].forEach(order => byId.set(order.order_id, order));
  return [...byId.values()].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );
}

const CHANNEL_NAMES: Record<string, string> = {
  whatsapp: 'WhatsApp',
  call: 'Call',
  gmail: 'Gmail',
  email: 'Email',
};

/**
 * Orders confirmed by voice, newest first, as list rows. The inbox only ever
 * grows at the front, so numbering from the oldest keeps each order's id stable.
 */
export function ordersFromInbox(
  inbox: ConfirmedOrder[],
  firstNumber = 1046,
): ShopOrder[] {
  return inbox.map((order, i) => ({
    id: `PO-${firstNumber + (inbox.length - 1 - i)}`,
    date: order.created_at,
    supplier: order.supplier_name,
    channel:
      CHANNEL_NAMES[order.dispatch_channel.toLowerCase()] ??
      order.dispatch_channel,
    status: 'sent',
    lines: order.items.map(item => ({
      name: item.sku_name,
      qty: item.qty,
      unit: item.unit,
      rate: item.unit_price_inr,
    })),
  }));
}
