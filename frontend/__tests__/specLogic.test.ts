/**
 * The rules behind the spec flows: which chat messages the app answers itself,
 * how a dictated surplus offer is read, the phone's
 * offer store and the server client's fallback.
 */
import { noteAnswer } from '../src/state/chatIntents';
import {
  asksForQuote,
  costPerUnit,
  createLocalQuotesApi,
  createRestQuotesApi,
  fitToStock,
  QuotesRejected,
  QuotesUnreachable,
  missingFields,
  parseQuoteSpeech,
  quoteValue,
  savingPerUnit,
} from '../src/state/quotes';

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

test('server client: uses the endpoints; falls back to the phone once on 404, warning once', async () => {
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
      if (url.endsWith('/nearby')) return reply(200, { quotes: [] });
      if (init?.method === 'POST') return reply(201, { id: 'rq_1' });
      return reply(200, {
        quotes: [{ quote_id: 'rq_1', item: 'Salt', status: 'active' }],
      });
    }) as typeof fetch,
  );
  expect(await live.listMine()).toEqual([
    {
      id: 'rq_1',
      quote_id: 'rq_1',
      item: 'Salt',
      status: 'active',
      supplier_price: null,
      note: '',
    },
  ]);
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

test('server client: refusals are shown, not mistaken for a missing endpoint; only offer fields are sent', async () => {
  const fallback = createLocalQuotesApi('shop_a', 'Kolkata', {
    storage: memory(),
    samples: true,
  });
  const bodies: unknown[] = [];
  const answers: [number, string][] = [
    [404, "No matching inventory SKU found for 'kesar' in shop 'shop_a'"],
    [400, "Unit 'kg' does not match inventory SKU 'sku_atta' unit 'packet'"],
    [
      409,
      "Insufficient inventory for 'sku_atta': requested 20, available 11 (current_qty=11, already_listed=0)",
    ],
  ];
  const api = createRestQuotesApi(
    'https://api.test',
    'shop_a',
    fallback,
    (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      const [status, detail] = answers.shift()!;
      return {
        ok: false,
        status,
        text: async () => JSON.stringify({ detail }),
        json: async () => ({ detail }),
      } as Response;
    }) as typeof fetch,
  );
  const offer = {
    id: undefined,
    sku_id: 'sku_atta',
    item: 'atta',
    qty: 20,
    unit: 'kg',
    price: 430,
    supplier_price: 440,
    note: '',
  };
  await expect(api.save(offer)).rejects.toBeInstanceOf(QuotesRejected);
  answers.unshift([
    404,
    "No matching inventory SKU found for 'kesar' in shop 'shop_a'",
  ]);
  await expect(api.save(offer)).rejects.toMatchObject({
    reason: 'not_in_stock',
  });
  await expect(api.save(offer)).rejects.toMatchObject({
    reason: 'wrong_unit',
    hint: 'packet',
  });
  await expect(api.save(offer)).rejects.toMatchObject({
    reason: 'not_enough_stock',
    hint: '11',
  });
  // Still the server (a refusal isn't "no endpoint"): nothing saved on the phone.
  expect(await fallback.listMine()).toEqual([]);
  expect(bodies[0]).toEqual({
    sku_id: 'sku_atta',
    item: 'atta',
    qty: 20,
    unit: 'kg',
    price: 430,
    supplier_price: 440,
    note: '',
  });
});

test('fitToStock: an offer in the stock unit, same total; units that do not convert stay', () => {
  const packet = { sku_id: 'sku_atta', unit: 'packet', pack_size: 5 };
  expect(
    fitToStock(
      {
        item: 'atta',
        qty: 50,
        unit: 'kg',
        price: 430,
        supplier_price: 440,
        note: '',
      },
      packet,
    ),
  ).toEqual({
    item: 'atta',
    sku_id: 'sku_atta',
    qty: 10,
    unit: 'packet',
    price: 2150,
    supplier_price: 2200,
    note: '',
  });
  expect(
    fitToStock(
      {
        item: 'cheeni',
        qty: 500,
        unit: 'g',
        price: 0.05,
        supplier_price: null,
        note: '',
      },
      { sku_id: 'sku_sugar', unit: 'kg', pack_size: 1 },
    ),
  ).toMatchObject({ qty: 0.5, unit: 'kg', price: 50 });
  expect(
    fitToStock(
      {
        item: 'tea',
        qty: 2,
        unit: 'kg',
        price: 500,
        supplier_price: null,
        note: '',
      },
      { sku_id: 'sku_tea', unit: 'packet', pack_size: 1 },
    ),
  ).toMatchObject({ qty: 2, unit: 'kg', sku_id: 'sku_tea' });
});
