/**
 * The rules behind the spec flows: which chat messages the app answers itself,
 * how much a refill orders, how a dictated surplus offer is read, the phone's
 * offer store and the server client's fallback.
 */
import type { SKU } from '../src/api/protocol';
import {
  asksForPendingBalance,
  asksForRefill,
  noteAnswer,
} from '../src/state/chatIntents';
import {
  asksForQuote,
  costPerUnit,
  createLocalQuotesApi,
  createRestQuotesApi,
  QuoteInventoryError,
  QuotesUnreachable,
  missingFields,
  parseQuoteSpeech,
  quoteValue,
  savingPerUnit,
} from '../src/state/quotes';
import { refillPlan } from '../src/state/refill';

test('noteAnswer: short add/order answers; a request with an amount or a long one is not', () => {
  expect(noteAnswer('stock mein jod do')).toBe('stock');
  expect(noteAnswer('Inventory mein add karo')).toBe('stock');
  expect(noteAnswer('add it to stock')).toBe('stock');
  expect(noteAnswer('स्टॉक में जोड़ दो')).toBe('stock');
  expect(noteAnswer('order kar do')).toBe('order');
  expect(noteAnswer('mangwa do')).toBe('order');
  expect(noteAnswer('ऑर्डर कर दो')).toBe('order');
  expect(noteAnswer('20 kilo cheeni order kar do')).toBeNull();
  expect(noteAnswer('atta kitna bacha hai')).toBeNull();
  expect(noteAnswer('')).toBeNull();
  expect(
    noteAnswer(
      'mujhe ye batao ki pichle hafte kaun sa supplier sabse sasta tha aur order kitna gaya',
    ),
  ).toBeNull();
});

test('asksForRefill: refill / stock add-up / maal mangwao; not ordinary questions', () => {
  for (const said of [
    'refill',
    'Stock refill karo',
    'stock add-up kar do',
    'stock addup',
    'restock karo',
    'maal mangwao',
    'kam wala maal mangwao',
    'स्टॉक भरो',
  ]) {
    expect([said, asksForRefill(said)]).toEqual([said, true]);
  }
  for (const said of [
    'atta kitna bacha hai',
    'inventory mei kya kya hai',
    '10 kilo cheeni order karo',
  ]) {
    expect([said, asksForRefill(said)]).toEqual([said, false]);
  }
});

test('pending balance questions: total payable only, not named accounts or money changes', () => {
  for (const text of [
    'pending balance',
    "What's my pending balance?",
    'show my outstanding balance',
    'How much do I owe?',
    'khata balance',
    'mera kitna udhaar baki hai',
    'कितना उधार बाकी है?',
    'আমার কত টাকা বাকি আছে?',
  ]) {
    expect([text, asksForPendingBalance(text)]).toEqual([text, true]);
  }
  for (const text of [
    'Ramesh ka pending balance',
    'pay my pending balance',
    'set pending balance to 200',
    'Ramesh ka 200 udhaar likho',
    'pending orders',
    'inventory balance',
    '',
  ]) {
    expect([text, asksForPendingBalance(text)]).toEqual([text, false]);
  }
});

const sku = (over: Partial<SKU>): SKU =>
  ({
    sku_id: 'x',
    name: 'X',
    unit: 'kg',
    current_qty: 0,
    reorder_threshold: 10,
    avg_daily_burn: 1,
    ...over,
  } as SKU);

test('refillPlan: only items at or below reorder level; back to 2× reorder level or a week, whole units', () => {
  const plan = refillPlan([
    sku({
      sku_id: 'b',
      name: 'Besan',
      current_qty: 10,
      reorder_threshold: 10,
      avg_daily_burn: 1,
    }),
    sku({
      sku_id: 'a',
      name: 'Atta',
      current_qty: 3,
      reorder_threshold: 5,
      avg_daily_burn: 4.1,
    }),
    sku({
      sku_id: 'c',
      name: 'Cheeni',
      current_qty: 11,
      reorder_threshold: 10,
    }),
  ]);
  expect(plan.map(l => [l.name, l.order_qty])).toEqual([
    ['Atta', 26], // a week of 4.1/day = 28.7 → 26 more
    ['Besan', 10], // 2 × 10 = 20 → 10 more
  ]);
  expect(refillPlan([sku({ current_qty: 20 })])).toEqual([]);
  // Already at the target: still orders at least one.
  expect(
    refillPlan([
      sku({ current_qty: 0, reorder_threshold: 0, avg_daily_burn: 0 }),
    ])[0].order_qty,
  ).toBe(1);
});

test('parseQuoteSpeech: your surplus offer — item, quantity, your price, the supplier price', () => {
  expect(
    parseQuoteSpeech(
      'Mere paas 50 kilo atta extra hai, 430 rupaye kilo, supplier 440 de raha hai',
    ),
  ).toEqual([
    {
      item: 'atta',
      qty: 50,
      unit: 'kg',
      price: 430,
      supplier_price: 440,
      note: '',
    },
  ]);
  expect(
    parseQuoteSpeech('atta surplus bechna hai 50 kg 430 per kg supplier 440'),
  ).toMatchObject([{ item: 'atta', qty: 50, price: 430, supplier_price: 440 }]);
  expect(
    parseQuoteSpeech(
      'मेरे पास 50 किलो आटा है 430 रुपये किलो, सप्लायर 440 दे रहा है',
    ),
  ).toMatchObject([
    { item: 'आटा', qty: 50, unit: 'kg', price: 430, supplier_price: 440 },
  ]);
  // Two items → two offers.
  expect(
    parseQuoteSpeech(
      '20 litre sarson tel 140 rupaye litre aur 30 kilo cheeni 41 rupaye',
    ).map(d => [d.item, d.qty, d.unit, d.price]),
  ).toEqual([
    ['sarson tel', 20, 'L', 140],
    ['cheeni', 30, 'kg', 41],
  ]);
  // "ka" marks the price; spoken numbers; no amount said.
  expect(parseQuoteSpeech('250 ka 10 want to atta kg')).toMatchObject([
    { item: 'atta', qty: 10, price: 250 },
  ]);
  expect(parseQuoteSpeech('das kilo atta dhai sau rupaye')).toMatchObject([
    { item: 'atta', qty: 10, price: 250 },
  ]);
  expect(parseQuoteSpeech('want to quote atta for 250 per kg')).toMatchObject([
    { item: 'atta', qty: 0, unit: 'kg', price: 250 },
  ]);
  expect(parseQuoteSpeech('quote banao')).toEqual([]);
});

test('asksForQuote, missingFields, savingPerUnit, quoteValue', () => {
  expect(asksForQuote('atta surplus bechna hai')).toBe(true);
  expect(asksForQuote('quote banao 50 kilo atta')).toBe(true);
  expect(asksForQuote('atta kitna bacha hai')).toBe(false);
  expect(asksForQuote('50 kilo atta extra hai, 430 rupaye kilo')).toBe(true);
  expect(asksForQuote('extra cheeni order karo 10 kilo')).toBe(false);
  expect(asksForQuote('extra hai kya')).toBe(false);
  expect(missingFields({ item: 'atta', qty: 0, price: 250 })).toEqual(['qty']);
  expect(missingFields({ item: ' ', qty: 1, price: 0 })).toEqual([
    'item',
    'price',
  ]);
  expect(savingPerUnit(430, 440)).toBe(10);
  expect(savingPerUnit(450, 440)).toBe(-10);
  expect(savingPerUnit(430, null)).toBe(0);
  expect(quoteValue({ qty: 50, price: 430 })).toBe(21500);
});

const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      data.set(k, v);
    },
  };
};

test('phone offer store: per shop; create, update, sold, delete; samples only when asked', async () => {
  const storage = memory();
  let clock = Date.parse('2026-12-10T10:00:00Z');
  const api = createLocalQuotesApi('shop_a', 'Kolkata', {
    storage,
    now: () => new Date(clock),
    samples: true,
  });
  const atta = await api.save({
    item: ' Atta ',
    qty: 50,
    unit: 'kg',
    price: 430,
    supplier_price: 440,
    note: '',
  });
  expect(atta).toMatchObject({
    shop_id: 'shop_a',
    item: 'Atta',
    status: 'active',
  });
  clock += 60_000;
  const sold = await api.save({ ...atta, status: 'sold' });
  expect(sold).toMatchObject({
    id: atta.id,
    status: 'sold',
    created_at: atta.created_at,
  });
  expect(
    await createLocalQuotesApi('shop_b', 'Kolkata', { storage }).listMine(),
  ).toEqual([]);
  await api.remove(atta.id);
  expect(await api.listMine()).toEqual([]);

  const nearby = await api.listNearby();
  expect(nearby.sample).toBe(true);
  expect(nearby.quotes.map(q => q.seller.shop_name)).toContain('Gupta Kirana');
  expect(nearby.quotes.every(q => q.seller.city === 'Kolkata')).toBe(true);
  expect(
    (await createLocalQuotesApi('shop_a', 'Kolkata', { storage }).listNearby())
      .quotes,
  ).toEqual([]);
});

test('server client: saves the inventory SKU; only a missing collection GET enables local fallback', async () => {
  const calls: string[] = [];
  const reply = (status: number, body?: unknown) =>
    ({
      ok: status < 400,
      status,
      json: async () => body,
      text: async () => '',
    } as Response);
  const fallback = createLocalQuotesApi('shop_a', 'Kolkata', {
    storage: memory(),
    samples: true,
  });

  // A server that has the endpoints.
  const live = createRestQuotesApi(
    'https://api.test',
    'shop_a',
    fallback,
    (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/inventory')) {
        return reply(200, {
          items: [sku({ sku_id: 'atta_5kg', name: 'Atta', aliases: ['atta'] })],
        });
      }
      if (url.endsWith('/nearby')) return reply(200, { quotes: [] });
      if (init?.method === 'POST') return reply(201, { id: 'rq_1' });
      return reply(200, { quotes: [{ id: 'rq_1' }] });
    }) as typeof fetch,
  );
  expect(await live.listMine()).toEqual([{ id: 'rq_1' }]);
  expect(await live.listNearby()).toEqual({ quotes: [], sample: false });
  await live.save({
    item: 'atta',
    qty: 1,
    unit: 'kg',
    price: 1,
    supplier_price: null,
    note: '',
  });
  expect(calls).toEqual([
    'GET https://api.test/api/v1/shops/shop_a/resale-quotes',
    'GET https://api.test/api/v1/shops/shop_a/resale-quotes/nearby',
    'GET https://api.test/api/v1/shops/shop_a/inventory',
    'POST https://api.test/api/v1/shops/shop_a/resale-quotes',
  ]);

  // A server without them: 404 once, then the phone without asking again.
  calls.length = 0;
  const old = createRestQuotesApi(
    'https://api.test',
    'shop_a',
    fallback,
    (async (url: string) => {
      calls.push(url);
      return reply(404);
    }) as typeof fetch,
  );
  expect(await old.listMine()).toEqual([]);
  const saved = await old.save({
    item: 'atta',
    qty: 50,
    unit: 'kg',
    price: 430,
    supplier_price: 440,
    note: '',
  });
  expect(await old.listMine()).toEqual([saved]);
  expect((await old.listNearby()).sample).toBe(true);
  expect(calls).toHaveLength(1);
});

describe('server quotes: inventory-backed SKU matching', () => {
  const draft = {
    item: 'atta',
    qty: 2,
    unit: 'packet',
    price: 250,
    supplier_price: null,
    note: '',
  };
  const stock = [
    sku({
      sku_id: 'atta_5kg',
      name: 'Aashirvaad Atta 5kg',
      aliases: ['atta', 'wheat flour'],
      unit: 'packet',
    }),
    sku({
      sku_id: 'oil_1l',
      name: 'Fortune Oil 1L',
      aliases: ['oil'],
      unit: 'packet',
    }),
  ];
  const reply = (status: number, body: unknown): Response =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as Response);

  function client(inventory = stock, writeStatus = 201) {
    const local = createLocalQuotesApi('shop_a', 'Kolkata', {
      storage: memory(),
    });
    const fetch = jest.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (String(_url).endsWith('/inventory')) {
          return reply(200, { items: inventory });
        }
        if (init?.method) {
          return reply(
            writeStatus,
            writeStatus >= 400
              ? { detail: 'Inventory SKU no longer exists' }
              : { ...JSON.parse(String(init.body)), id: 'rq_1' },
          );
        }
        return reply(200, { quotes: [] });
      },
    );
    return {
      api: createRestQuotesApi('https://api.test/', 'shop_a', local, fetch),
      fetch,
      local,
    };
  }

  test('fetches fresh inventory for creates and edits, resolving names, aliases and SKU IDs', async () => {
    const { api, fetch } = client();
    for (const item of [
      'atta',
      'WHEAT FLOUR',
      'Aashirvaad Atta 5kg',
      'atta_5kg',
    ]) {
      const saved = await api.save({ ...draft, item });
      expect(saved.sku_id).toBe('atta_5kg');
    }
    await api.save({ ...draft, id: 'rq_1', item: 'oil' });
    const calls = fetch.mock.calls;
    expect(
      calls.filter(([url]) => String(url).endsWith('/inventory')),
    ).toHaveLength(5);
    const write = calls[calls.length - 1];
    expect(write[0]).toBe(
      'https://api.test/api/v1/shops/shop_a/resale-quotes/rq_1',
    );
    expect(write[1]?.method).toBe('PUT');
    expect(JSON.parse(String(write[1]?.body))).toMatchObject({
      sku_id: 'oil_1l',
      item: 'oil',
      qty: 2,
      unit: 'packet',
      price: 250,
    });
  });

  test('uses a previously selected SKU ID only if it still exists in inventory', async () => {
    const { api, fetch } = client();
    await api.save({ ...draft, id: 'rq_1', sku_id: 'atta_5kg' });
    await expect(
      api.save({ ...draft, id: 'rq_1', sku_id: 'deleted_sku' }),
    ).rejects.toBeInstanceOf(QuoteInventoryError);
    expect(fetch.mock.calls.filter(([, init]) => init?.method)).toHaveLength(1);
  });

  test('unknown or ambiguous names never submit a write or save locally', async () => {
    const { api, fetch, local } = client([
      ...stock,
      sku({
        sku_id: 'atta_10kg',
        name: 'Aashirvaad Atta 10kg',
        aliases: ['atta'],
      }),
    ]);
    await expect(api.save({ ...draft, item: 'maida' })).rejects.toMatchObject({
      reason: 'notFound',
    });
    await expect(api.save(draft)).rejects.toMatchObject({
      reason: 'ambiguous',
    });
    expect(fetch.mock.calls.every(([, init]) => !init?.method)).toBe(true);
    expect(await local.listMine()).toEqual([]);
    // Pack size in a full inventory name disambiguates the same-brand items.
    expect(
      (await api.save({ ...draft, item: 'Aashirvaad Atta 10kg' })).sku_id,
    ).toBe('atta_10kg');
  });

  test('partial names preserve pack sizes instead of silently choosing a different pack', async () => {
    const { api, fetch } = client();
    await expect(
      api.save({ ...draft, item: 'atta 10kg' }),
    ).rejects.toMatchObject({
      reason: 'notFound',
    });
    expect(fetch.mock.calls).toHaveLength(1);
  });

  test('a rejected write keeps its server reason and never switches to local samples', async () => {
    const { api, fetch, local } = client(stock, 404);
    await expect(api.save(draft)).rejects.toThrow(
      'Inventory SKU no longer exists',
    );
    expect(await local.listMine()).toEqual([]);
    expect(await api.listNearby()).toEqual({ quotes: [], sample: false });
    expect(fetch.mock.calls).toHaveLength(3);
  });

  test('a failed inventory lookup cannot be mistaken for an unavailable quotes endpoint', async () => {
    const local = createLocalQuotesApi('shop_a', 'Kolkata', {
      storage: memory(),
    });
    const fetch = jest.fn(async () =>
      reply(404, { detail: 'Inventory not found' }),
    );
    const api = createRestQuotesApi('https://api.test', 'shop_a', local, fetch);
    await expect(api.save(draft)).rejects.toThrow('Inventory not found');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await local.listMine()).toEqual([]);
  });
});

test('costPerUnit: what you pay per unit of an offer, converting packets and grams; null if it does not convert', () => {
  const atta = { unit: 'packet', pack_size: 5, last_cost_price: 235 };
  expect(costPerUnit(atta, 'kg')).toBe(47);
  expect(costPerUnit(atta, 'packet')).toBe(235);
  expect(
    costPerUnit({ unit: 'kg', pack_size: 1, last_cost_price: 44 }, 'g'),
  ).toBe(0.04);
  expect(
    costPerUnit({ unit: 'L', pack_size: 1, last_cost_price: 148 }, 'L'),
  ).toBe(148);
  expect(
    costPerUnit({ unit: 'packet', pack_size: 1, last_cost_price: 130 }, 'kg'),
  ).toBeNull();
  expect(
    costPerUnit({ unit: 'kg', pack_size: 1, last_cost_price: 44 }, 'L'),
  ).toBeNull();
  expect(
    costPerUnit({ unit: 'kg', pack_size: 1, last_cost_price: 0 }, 'kg'),
  ).toBeNull();
});

test('server client: a server that never answers gives up after the timeout (no hang, no fallback)', async () => {
  jest.useFakeTimers();
  try {
    const fallback = createLocalQuotesApi('shop_a', 'Kolkata', {
      storage: memory(),
      samples: true,
    });
    let aborted = false;
    const silent = createRestQuotesApi(
      'https://api.test',
      'shop_a',
      fallback,
      ((_url: string, init?: RequestInit) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
        });
        return new Promise<Response>(() => {}); // never settles
      }) as typeof fetch,
      8000,
    );
    const pending = silent.listMine();
    const settled = expect(pending).rejects.toBeInstanceOf(QuotesUnreachable);
    await jest.advanceTimersByTimeAsync(8000);
    await settled;
    expect(aborted).toBe(true);
    // A network failure isn't "no endpoint": it doesn't switch to the phone.
    const save = silent.save({
      item: 'atta',
      qty: 1,
      unit: 'kg',
      price: 1,
      supplier_price: null,
      note: '',
    });
    const saveSettled = expect(save).rejects.toBeInstanceOf(QuotesUnreachable);
    await jest.advanceTimersByTimeAsync(8000);
    await saveSettled;
    expect(await fallback.listMine()).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});
