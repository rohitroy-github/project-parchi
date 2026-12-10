/**
 * Fixing a handwritten list the photo reader got wrong: change an item's name,
 * amount or unit, remove it, or add one it missed. Each line is matched to the
 * shop's stock again, the same way the backend does it
 * (backend/app/tools/clerk_tools.py: _note_qty_in_sku_units), so the card still
 * shows "= 2 packet · Stock mein: 6 packet" and which items the shop doesn't keep.
 *
 * The backend only knows the list as it was read, so an edited list is added to
 * stock here, item by item (stockEditedList), not with POST /notes/{id}/stock.
 */
import type {
  NoteItem,
  NoteStockResponse,
  NoteStockedItem,
  SKU,
} from '../api/protocol';
import type { RestApi } from '../api/transport';

/** Units a list can be written in → (what it measures, how many of the base unit). */
const NOTE_UNITS: Record<string, ['kg' | 'L' | 'count', number]> = {
  kg: ['kg', 1],
  kilo: ['kg', 1],
  kgs: ['kg', 1],
  किलो: ['kg', 1],
  g: ['kg', 0.001],
  gm: ['kg', 0.001],
  gram: ['kg', 0.001],
  grams: ['kg', 0.001],
  litre: ['L', 1],
  liter: ['L', 1],
  l: ['L', 1],
  ltr: ['L', 1],
  ml: ['L', 0.001],
  packet: ['count', 1],
  packets: ['count', 1],
  pkt: ['count', 1],
  pack: ['count', 1],
  piece: ['count', 1],
  pieces: ['count', 1],
  pc: ['count', 1],
  pcs: ['count', 1],
  dozen: ['count', 12],
};

/** The units the editor offers, in this order. */
export const EDIT_UNITS = ['kg', 'g', 'L', 'ml', 'packet', 'piece', 'dozen'];

/**
 * A written amount in the SKU's own unit: 10 kg of a 5 kg packet → 2 packets
 * (whole packets, rounded up); 2 packets of a 1 kg item sold by kg → 2 kg.
 * null when it can't be converted (no amount, or a unit like "bori").
 */
export function qtyInSkuUnits(
  qty: number,
  unit: string,
  sku: Pick<SKU, 'unit' | 'pack_size'>,
): number | null {
  if (!(qty > 0)) return null;
  const written = unit.trim().toLowerCase();
  if (!written) return qty;
  const known = NOTE_UNITS[written];
  if (!known) return null;
  const [dimension, factor] = known;
  const packSize = sku.pack_size > 0 ? sku.pack_size : 1;
  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  if (sku.unit === 'kg' || sku.unit === 'L') {
    if (dimension === sku.unit) return round3(qty * factor);
    if (dimension === 'count') return round3(qty * factor * packSize);
    return null;
  }
  if (dimension === 'count') return qty * factor;
  return Math.ceil(round3((qty * factor) / packSize));
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(w => w && !/^\d/.test(w));

/**
 * Shop items that fit a typed name, best first: the name or an alias exactly,
 * then every typed word in the name, then any word starting the same way.
 */
export function findSkus(query: string, skus: SKU[], limit = 4): SKU[] {
  const typed = words(query);
  if (typed.length === 0) return [];
  const scored = skus.flatMap(sku => {
    const names = [sku.name, ...sku.aliases].map(n => words(n));
    const exact = names.some(n => n.join(' ') === typed.join(' '));
    const all = names.some(n => typed.every(w => n.includes(w)));
    const some = names.some(n =>
      typed.some(w => n.some(word => word.startsWith(w) || w.startsWith(word))),
    );
    const score = exact ? 3 : all ? 2 : some ? 1 : 0;
    return score > 0 ? [{ sku, score }] : [];
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(s => s.sku);
}

/** The shop item a typed name surely means (exact, or every word in its name), else null. */
export function matchSku(query: string, skus: SKU[]): SKU | null {
  const typed = words(query);
  if (typed.length === 0) return null;
  const sure = skus.find(sku =>
    [sku.name, ...sku.aliases].some(n => {
      const name = words(n);
      return typed.every(w => name.includes(w));
    }),
  );
  return sure ?? null;
}

/** A list line as the shopkeeper wrote (or corrected) it, linked to a shop item or not. */
export function noteLine(
  written: { item: string; qty: number; unit: string },
  sku: SKU | null,
): NoteItem {
  const base = {
    item: written.item.trim(),
    qty: written.qty > 0 ? written.qty : 0,
    unit: written.unit.trim(),
  };
  if (!sku) {
    return {
      ...base,
      sku_id: null,
      sku_name: null,
      current_qty: null,
      sku_unit: null,
      sku_qty: null,
    };
  }
  return {
    ...base,
    sku_id: sku.sku_id,
    sku_name: sku.name,
    current_qty: sku.current_qty,
    sku_unit: sku.unit,
    sku_qty: qtyInSkuUnits(base.qty, base.unit, sku),
  };
}

/** "2.5" / "2,5" → 2.5; anything else → 0 (no amount written). */
export function parseQty(text: string): number {
  const n = Number(text.trim().replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Add an edited list to stock: each shop item once, with the amounts added up
 * (two lines of haldi → one update), from the stock as it is right now.
 * Items the shop doesn't keep, or with no amount it could convert, are skipped.
 *
 * `done` collects what's been added: pass the same array again after a failure
 * and items already added are not added a second time.
 */
export async function stockEditedList(
  noteId: string,
  items: NoteItem[],
  rest: Pick<RestApi, 'getInventory' | 'updateSku'>,
  done: NoteStockedItem[] = [],
): Promise<NoteStockResponse> {
  const adds = new Map<string, number>();
  const skipped: string[] = [];
  for (const item of items) {
    if (item.sku_id && item.sku_qty !== null && item.sku_qty > 0) {
      adds.set(item.sku_id, (adds.get(item.sku_id) ?? 0) + item.sku_qty);
    } else {
      skipped.push(item.item);
    }
  }
  const now = new Map(
    (await rest.getInventory()).items.map(sku => [sku.sku_id, sku]),
  );
  for (const [skuId, delta] of adds) {
    const sku = now.get(skuId);
    if (!sku) continue; // removed from the shop since the list was read
    if (done.some(d => d.sku_id === skuId)) continue;
    const qty = Math.round((sku.current_qty + delta) * 10000) / 10000;
    const saved = await rest.updateSku(skuId, { current_qty: qty });
    done.push({
      sku_id: skuId,
      name: saved.name ?? sku.name,
      qty_delta: delta,
      current_qty: saved.current_qty ?? qty,
      unit: saved.unit ?? sku.unit,
      days_left: saved.days_left ?? sku.days_left,
    });
  }
  return { note_id: noteId, already_added: false, items: done, skipped };
}
