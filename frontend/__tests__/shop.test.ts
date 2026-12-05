import type { ConfirmedOrder } from '../src/api/protocol';
import {
  QTY_RANGE,
  SAMPLE_INVENTORY,
  clampQty,
  inventoryReducer,
  isLow,
  orderTotal,
  ordersFromInbox,
  sampleOrders,
  type InventoryItem,
} from '../src/state/shop';

const rice: InventoryItem = { id: 'rice', name: 'Chawal', qty: 120, unit: 'kg', lowAt: 50 };

describe('clampQty', () => {
  test('keeps a quantity inside the unit range and on its step', () => {
    expect(clampQty(-4, 'kg')).toBe(0);
    expect(clampQty(9999, 'kg')).toBe(QTY_RANGE.kg.max);
    expect(clampQty(12.4, 'kg')).toBe(12);
    expect(clampQty(730, 'g')).toBe(750); // gram slider moves in 50s
  });
});

describe('inventoryReducer', () => {
  test('adds an item with a trimmed name and a clamped quantity', () => {
    const next = inventoryReducer([], {
      type: 'add',
      id: 'n1',
      item: { name: '  Sooji ', qty: 900, unit: 'kg', lowAt: 0 },
    });
    expect(next).toEqual([{ id: 'n1', name: 'Sooji', qty: 500, unit: 'kg', lowAt: 0 }]);
  });

  test('ignores an item with no name', () => {
    const next = inventoryReducer([rice], {
      type: 'add',
      id: 'n1',
      item: { name: '   ', qty: 5, unit: 'kg', lowAt: 0 },
    });
    expect(next).toEqual([rice]);
  });

  test('changing the unit re-fits the quantity to the new slider', () => {
    const [changed] = inventoryReducer([rice], {
      type: 'update',
      id: 'rice',
      changes: { unit: 'g', qty: 1234 },
    });
    expect(changed).toMatchObject({ unit: 'g', qty: 1250 });
  });

  test('an update never blanks the name', () => {
    const [changed] = inventoryReducer([rice], {
      type: 'update',
      id: 'rice',
      changes: { name: ' ' },
    });
    expect(changed.name).toBe('Chawal');
  });

  test('removes by id', () => {
    expect(inventoryReducer([rice], { type: 'remove', id: 'rice' })).toEqual([]);
  });

  test('sample inventory marks low stock', () => {
    const low = SAMPLE_INVENTORY.filter(isLow).map(i => i.id);
    expect(low).toEqual(expect.arrayContaining(['atta', 'tel']));
    expect(low).not.toContain('rice');
  });
});

describe('orders', () => {
  test('the newest sample order is 200 kg rice and 50 kg sooji', () => {
    const [latest] = sampleOrders(new Date('2026-12-05T12:00:00'));
    expect(latest.id).toBe('PO-1045');
    expect(latest.lines.map(l => `${l.qty} ${l.unit} ${l.name}`)).toEqual([
      '200 kg Chawal / Rice',
      '50 kg Sooji',
    ]);
    expect(orderTotal(latest)).toBe(200 * 58 + 50 * 44);
  });

  test('voice orders keep the same id as more arrive', () => {
    const make = (id: string): ConfirmedOrder => ({
      order_id: id,
      draft_id: 'd',
      supplier_id: 's',
      supplier_name: 'Gupta Traders',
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
      total_inr: 840,
      savings_inr: 40,
      dispatch_channel: 'whatsapp',
      dispatch_status: 'SENT' as ConfirmedOrder['dispatch_status'],
      external_ref: 'x',
      created_at: '2026-12-05T10:00:00Z',
    });
    const first = ordersFromInbox([make('a')]);
    expect(first[0]).toMatchObject({ id: 'PO-1046', channel: 'WhatsApp', status: 'sent' });
    const later = ordersFromInbox([make('b'), make('a')]); // newest first
    expect(later.map(o => o.id)).toEqual(['PO-1047', 'PO-1046']);
    expect(orderTotal(later[0])).toBe(840);
  });
});
