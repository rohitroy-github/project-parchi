/**
 * Correcting a read list: amounts in the shop's unit (same rules as the
 * backend), matching a typed name to a shop item, and adding a corrected list
 * to stock once, even after a failure halfway.
 */
import type { SKU } from '../src/api/protocol';
import {
  findSkus,
  matchSku,
  noteLine,
  parseQty,
  qtyInSkuUnits,
  stockEditedList,
} from '../src/state/noteEdit';

const sku = (over: Partial<SKU> & Pick<SKU, 'sku_id' | 'name'>): SKU => ({
  aliases: [],
  unit: 'kg',
  pack_size: 1,
  current_qty: 10,
  reorder_threshold: 5,
  avg_daily_burn: 1,
  days_left: 10,
  last_cost_price: 0,
  last_supplier_id: '',
  last_supplier_name: '',
  updated_at: '',
  ...over,
});

const atta = sku({
  sku_id: 'atta_5kg',
  name: 'Aashirvaad Atta 5 kg',
  aliases: ['atta', 'aata'],
  unit: 'packet',
  pack_size: 5,
  current_qty: 6,
});
const cheeni = sku({
  sku_id: 'cheeni_1kg',
  name: 'Sugar / Cheeni',
  current_qty: 18,
});
const haldi = sku({
  sku_id: 'haldi_100g',
  name: 'Haldi Powder 100 g',
  unit: 'packet',
  pack_size: 0.1,
  current_qty: 15,
});
const oil = sku({
  sku_id: 'oil_1l',
  name: 'Fortune Mustard Oil 1L',
  unit: 'L',
});
const skus = [atta, cheeni, haldi, oil];

test('amounts in the shop unit, like the backend', () => {
  expect(qtyInSkuUnits(10, 'kg', atta)).toBe(2); // 10 kg → 2 packets of 5 kg
  expect(qtyInSkuUnits(12, 'kg', atta)).toBe(3); // whole packets, rounded up
  expect(qtyInSkuUnits(3, 'packet', atta)).toBe(3);
  expect(qtyInSkuUnits(500, 'g', cheeni)).toBe(0.5);
  expect(qtyInSkuUnits(2, 'packet', cheeni)).toBe(2);
  expect(qtyInSkuUnits(1.6, 'kg', haldi)).toBe(16);
  expect(qtyInSkuUnits(2, 'dozen', haldi)).toBe(24);
  expect(qtyInSkuUnits(500, 'ml', oil)).toBe(0.5);
  expect(qtyInSkuUnits(2, 'kg', oil)).toBeNull(); // kg of a litre item
  expect(qtyInSkuUnits(1, 'bori', cheeni)).toBeNull();
  expect(qtyInSkuUnits(0, 'kg', cheeni)).toBeNull();
  expect(qtyInSkuUnits(4, '', cheeni)).toBe(4);
});

test('a typed name finds the shop item', () => {
  expect(matchSku('atta', skus)?.sku_id).toBe('atta_5kg');
  expect(matchSku('Cheeni', skus)?.sku_id).toBe('cheeni_1kg');
  expect(matchSku('haldi powder', skus)?.sku_id).toBe('haldi_100g');
  expect(matchSku('maida', skus)).toBeNull();
  expect(matchSku('', skus)).toBeNull();
  // Suggestions while typing: words that start the same way.
  expect(findSkus('mus', skus).map(s => s.sku_id)).toEqual(['oil_1l']);
  expect(findSkus('kaju', skus)).toEqual([]);
});

test('a corrected line is linked to a shop item, or marked as not kept', () => {
  expect(noteLine({ item: ' atta ', qty: 15, unit: 'kg' }, atta)).toEqual({
    item: 'atta',
    qty: 15,
    unit: 'kg',
    sku_id: 'atta_5kg',
    sku_name: 'Aashirvaad Atta 5 kg',
    current_qty: 6,
    sku_unit: 'packet',
    sku_qty: 3,
  });
  expect(noteLine({ item: 'kaju', qty: 1, unit: 'kg' }, null)).toMatchObject({
    sku_id: null,
    sku_qty: null,
  });
  expect(parseQty('2,5')).toBe(2.5);
  expect(parseQty('abc')).toBe(0);
});

function fakeRest(failOn?: string) {
  const stock = new Map(skus.map(s => [s.sku_id, { ...s }]));
  const updates: [string, number][] = [];
  return {
    updates,
    rest: {
      getInventory: async () => ({
        shop_id: 's',
        items: [...stock.values()],
        total_count: stock.size,
      }),
      updateSku: async (skuId: string, changes: { current_qty?: number }) => {
        if (skuId === failOn) {
          failOn = undefined; // fails once
          throw new Error('offline');
        }
        const row = stock.get(skuId)!;
        row.current_qty = changes.current_qty!;
        updates.push([skuId, row.current_qty]);
        return row;
      },
    },
  };
}

test('a corrected list goes into stock: each item once, amounts added up', async () => {
  const { rest, updates } = fakeRest();
  const result = await stockEditedList(
    'note_1',
    [
      noteLine({ item: 'haldi', qty: 600, unit: 'g' }, haldi),
      noteLine({ item: 'haldi powder', qty: 1, unit: 'kg' }, haldi),
      noteLine({ item: 'atta', qty: 10, unit: 'kg' }, atta),
      noteLine({ item: 'maida', qty: 100, unit: 'kg' }, null),
      noteLine({ item: 'cheeni', qty: 1, unit: 'bori' }, cheeni),
    ],
    rest,
  );
  expect(updates).toEqual([
    ['haldi_100g', 31], // 15 + 6 + 10 packets
    ['atta_5kg', 8],
  ]);
  expect(result.items.map(i => [i.name, i.qty_delta, i.current_qty])).toEqual([
    ['Haldi Powder 100 g', 16, 31],
    ['Aashirvaad Atta 5 kg', 2, 8],
  ]);
  expect(result.skipped).toEqual(['maida', 'cheeni']);
});

test('after a failure halfway, trying again does not add an item twice', async () => {
  const { rest, updates } = fakeRest('cheeni_1kg');
  const lines = [
    noteLine({ item: 'atta', qty: 10, unit: 'kg' }, atta),
    noteLine({ item: 'cheeni', qty: 5, unit: 'kg' }, cheeni),
  ];
  const done: Parameters<typeof stockEditedList>[3] = [];
  await expect(stockEditedList('n', lines, rest, done)).rejects.toThrow(
    'offline',
  );
  const result = await stockEditedList('n', lines, rest, done);
  expect(updates).toEqual([
    ['atta_5kg', 8],
    ['cheeni_1kg', 23],
  ]);
  expect(result.items.map(i => i.sku_id)).toEqual(['atta_5kg', 'cheeni_1kg']);
});
