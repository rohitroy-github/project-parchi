import { createRestApi } from '../../src/api/rest';
import type { OrderStageRequest } from '../../src/api/protocol';

const API = 'https://parchi.example';
const response = () =>
  ({
    ok: true,
    status: 200,
    json: async () => ({}),
  } as Response);

describe('REST API routes', () => {
  const originalFetch = globalThis.fetch;
  const fetchMock = jest.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) => response(),
  );
  const api = createRestApi(API, 'shop/one');

  beforeEach(() => {
    fetchMock.mockClear();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  test('wires sales orders, REST order staging, and receiving', async () => {
    const request: OrderStageRequest = {
      items: [{ item_query: 'atta', qty: 3 }],
      session_id: 'session-1',
    };
    await api.listSalesOrders();
    await api.stageOrder(request);
    await api.receiveOrder('order/one');

    expect(
      fetchMock.mock.calls.map(([url, init]) => [url, init?.method]),
    ).toEqual([
      [`${API}/api/v1/shops/shop%2Fone/sales-orders`, undefined],
      [`${API}/api/v1/shops/shop%2Fone/orders/stage`, 'POST'],
      [`${API}/api/v1/shops/shop%2Fone/orders/order%2Fone/receive`, 'POST'],
    ]);
    expect(fetchMock.mock.calls[1][1]?.body).toBe(JSON.stringify(request));
  });

  test('wires shop lookup and filtered quote discovery query parameters', async () => {
    await api.listShops({ city: 'New Delhi', lat: 28.6, lng: 77.2 });
    const newShop = {
      shopkeeper_name: 'Rohit Roy',
      shop_name: 'Parchi Kirana',
      phone: '9876543210',
      email: 'rohit@example.com',
      city: 'New Delhi',
    };
    await api.createShop(newShop);
    await api.getShop('shop/one');
    await api.listSupplierQuotes({
      city: 'New Delhi',
      min_price: 10,
      max_price: 40,
      sort_by: 'price',
    });
    await api.listNearestSupplierQuotes({
      lat: 28.6,
      lng: 77.2,
      radius_km: 15,
    });
    await api.getSupplierQuote('quote/one');

    const urls = fetchMock.mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map(url => url.pathname)).toEqual([
      '/api/v1/shops',
      '/api/v1/shops',
      '/api/v1/shops/shop%2Fone',
      '/api/v1/supplier-quotes',
      '/api/v1/supplier-quotes/nearest',
      '/api/v1/supplier-quotes/quote%2Fone',
    ]);
    expect(urls[0].searchParams.get('city')).toBe('New Delhi');
    expect(urls[0].searchParams.get('lat')).toBe('28.6');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('POST');
    expect(fetchMock.mock.calls[1][1]?.body).toBe(JSON.stringify(newShop));
    expect(urls[3].searchParams.get('min_price')).toBe('10');
    expect(urls[3].searchParams.get('max_price')).toBe('40');
    expect(urls[4].searchParams.get('radius_km')).toBe('15');
  });

  test('wires Khata account and ledger operations with the expected verbs', async () => {
    await api.listKhataUsers('supplier');
    await api.upsertKhataUser({ user_name: 'Metro', party_type: 'supplier' });
    await api.getKhataUser('metro');
    await api.listKhataEntries('metro');
    await api.createKhataEntry('metro', {
      amount_inr: 100,
      entry_type: 'payment',
    });
    await api.deleteKhataUser('metro');

    expect(
      fetchMock.mock.calls.map(([url, init]) => [url, init?.method]),
    ).toEqual([
      [`${API}/api/v1/shops/shop%2Fone/khata?party_type=supplier`, undefined],
      [`${API}/api/v1/shops/shop%2Fone/khata`, 'POST'],
      [`${API}/api/v1/shops/shop%2Fone/khata/metro`, undefined],
      [`${API}/api/v1/shops/shop%2Fone/khata/metro/entries`, undefined],
      [`${API}/api/v1/shops/shop%2Fone/khata/metro/entries`, 'POST'],
      [`${API}/api/v1/shops/shop%2Fone/khata/metro`, 'DELETE'],
    ]);
  });
});
