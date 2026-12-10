/**
 * Demo data matching the backend seed (Parchi-Backend scripts/seed_demo_data.py),
 * as verified by check_backend.py on 5 Dec 2026.
 */
import type {
  Alert,
  AlertSeverity,
  OrderDraft,
  SupplierOrderGroup,
} from '../protocol';

export const SHOP_ID = 'shop_demo_01';

interface StockRow {
  sku_id: string;
  name: string;
  current_qty: number;
  unit: string;
  /** How much one packet holds (5 for a 5 kg atta packet); 1 if not set. */
  pack_size?: number;
  reorder_threshold: number;
  avg_daily_burn: number;
  uplift_note?: string;
}

export const INITIAL_STOCK: StockRow[] = [
  {
    sku_id: 'atta_5kg',
    name: 'Aashirvaad Atta 5 kg',
    current_qty: 6,
    unit: 'packet',
    pack_size: 5,
    reorder_threshold: 8,
    avg_daily_burn: 2,
    uplift_note: 'Festival week',
  },
  {
    sku_id: 'mustard_oil_1l',
    name: 'Fortune Mustard Oil 1L',
    current_qty: 7,
    unit: 'L',
    reorder_threshold: 10,
    avg_daily_burn: 2.5,
    uplift_note: 'Festival week',
  },
  {
    sku_id: 'milk_1l',
    name: 'Amul Taaza Toned Milk 1L',
    current_qty: 12,
    unit: 'L',
    reorder_threshold: 15,
    avg_daily_burn: 6,
  },
  {
    sku_id: 'cheeni_1kg',
    name: 'Sugar / Cheeni',
    current_qty: 18,
    unit: 'kg',
    reorder_threshold: 15,
    avg_daily_burn: 4,
  },
  {
    sku_id: 'chana_dal_1kg',
    name: 'Chana Dal 1 kg',
    current_qty: 14,
    unit: 'kg',
    reorder_threshold: 8,
    avg_daily_burn: 2,
  },
];

export const FESTIVAL_BANNER =
  'Stock-out in ~3 days: Atta 5 kg · mustard oil (festival week)';

function severityFor(daysLeft: number): AlertSeverity {
  if (daysLeft <= 3) {
    return 'critical';
  }
  if (daysLeft <= 5) {
    return 'warning';
  }
  return 'ok';
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Build backend-shaped alerts (sorted most urgent first) from stock rows. */
export function buildAlerts(stock: StockRow[]): Alert[] {
  return stock
    .map(row => {
      const days_left = round2(row.current_qty / row.avg_daily_burn);
      return {
        ...row,
        days_left,
        fill_ratio: Math.min(
          1,
          round2(row.current_qty / (row.reorder_threshold * 2)),
        ),
        severity: severityFor(days_left),
        uplift_note: row.uplift_note ?? null,
      };
    })
    .sort((a, b) => a.days_left - b.days_left);
}

const ORDER_GROUPS: SupplierOrderGroup[] = [
  {
    supplier_id: 'gupta_traders',
    supplier_name: 'Gupta Traders',
    channel: 'call',
    contact_target: '+91 90000 00001',
    items: [
      {
        sku_id: 'cheeni_1kg',
        sku_name: 'Sugar / Cheeni',
        qty: 20,
        unit: 'kg',
        unit_price_inr: 42,
        last_price_inr: 44,
        last_supplier_name: 'Gupta Traders',
        line_total_inr: 840,
        line_savings_inr: 40,
      },
    ],
    subtotal_inr: 840,
    delivery_eta_text: 'Kal tak (1 din)',
  },
  {
    supplier_id: 'sharma_wholesale',
    supplier_name: 'Sharma Wholesale',
    channel: 'whatsapp',
    contact_target: '+91 90000 00002',
    items: [
      {
        sku_id: 'mustard_oil_1l',
        sku_name: 'Fortune Mustard Oil 1L',
        qty: 15,
        unit: 'L',
        unit_price_inr: 141,
        last_price_inr: 148,
        last_supplier_name: 'Gupta Traders',
        line_total_inr: 2115,
        line_savings_inr: 105,
      },
    ],
    subtotal_inr: 2115,
    delivery_eta_text: 'Kal tak (1 din)',
  },
];

/** The demo order: 20 kg cheeni + 15 L tel → ₹2,955 total, ₹145 saved. */
export function buildDemoDraft(
  draftId: string,
  now: Date = new Date(),
): OrderDraft {
  return {
    draft_id: draftId,
    shop_id: SHOP_ID,
    status: 'AWAITING_CONFIRMATION',
    orders: ORDER_GROUPS,
    total_inr: 2955,
    total_savings_inr: 145,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 5 * 60 * 1000).toISOString(),
  };
}
