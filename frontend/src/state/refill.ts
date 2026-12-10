/**
 * "Stock refill karo": which items are running low and how much to order, so
 * the agent can compare supplier quotes for exactly those and stage the
 * cheapest order (ConfirmCard shows it; nothing is sent until "Haan").
 *
 * Low = at or below its reorder level. Order enough to get back to twice the
 * reorder level, or a week of sales if that's more, in whole units.
 */
import type { SKU } from '../api/protocol';

export interface RefillLine {
  sku_id: string;
  name: string;
  unit: string;
  current_qty: number;
  order_qty: number;
}

const WEEK_DAYS = 7;

export function refillPlan(skus: SKU[]): RefillLine[] {
  return skus
    .filter(sku => sku.current_qty <= sku.reorder_threshold)
    .map(sku => {
      const target = Math.max(
        sku.reorder_threshold * 2,
        sku.avg_daily_burn * WEEK_DAYS,
      );
      return {
        sku_id: sku.sku_id,
        name: sku.name,
        unit: sku.unit,
        current_qty: sku.current_qty,
        order_qty: Math.max(1, Math.ceil(target - sku.current_qty)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
