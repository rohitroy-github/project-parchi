import type {
  AlertsResponse,
  BillScanResponse,
  CreateShopRequest,
  KhataEntriesListResponse,
  KhataEntryCreateRequest,
  KhataEntryResponse,
  KhataUser,
  KhataUserUpsertRequest,
  KhataUsersListResponse,
  HealthResponse,
  InventoryResponse,
  NearestSupplierQuoteSearchParams,
  NoteReadResponse,
  NoteStockResponse,
  OrderCancelResponse,
  OrderConfirmResponse,
  OrderReceiveResponse,
  OrderStageRequest,
  OrderStageResponse,
  OrdersListResponse,
  ShopResponse,
  ShopSearchParams,
  ShopsListResponse,
  SKU,
  SupplierQuote,
  SupplierQuoteSearchParams,
  SupplierQuotesListResponse,
} from './protocol';
import type { RestApi } from './transport';
import { log, reasonOf } from '../log';

function queryOf(params?: object): string {
  const query = new URLSearchParams();
  Object.entries(params ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      query.set(key, String(value));
    }
  });
  const encoded = query.toString();
  return encoded ? `?${encoded}` : '';
}

/** Real REST client for the Parchi backend. */
export function createRestApi(apiUrl: string, shopId: string): RestApi {
  const base = `${apiUrl}/api/v1/shops/${encodeURIComponent(shopId)}`;
  const shops = `${apiUrl}/api/v1/shops`;
  const supplierQuotes = `${apiUrl}/api/v1/supplier-quotes`;
  const sku = (skuId: string) =>
    `${base}/inventory/${encodeURIComponent(skuId)}`;

  // Every call is logged as "GET /inventory → 200 (182 ms)": the path after the
  // shop, never the body (photos are megabytes of base64).
  const pathOf = (url: string) =>
    url.startsWith(base)
      ? url.slice(base.length) || '/'
      : url.slice(apiUrl.length);

  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const method = init?.method ?? 'GET';
    const call = `${method} ${pathOf(url)}`;
    const started = Date.now();
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...init?.headers },
      });
    } catch (error) {
      log.error(
        'api',
        `${call} → no response from ${apiUrl} (${reasonOf(error)})`,
      );
      throw error;
    }
    const took = `${Date.now() - started} ms`;
    if (!response.ok) {
      // Keep the server's reason (e.g. FastAPI's "detail") for the console.
      const reason = (await response.text().catch(() => '')).slice(0, 300);
      log.error(
        'api',
        `${call} → ${response.status} (${took})${reason ? `: ${reason}` : ''}`,
      );
      throw new Error(
        `${method} ${url} failed: ${response.status}${
          reason ? ` ${reason}` : ''
        }`,
      );
    }
    log.info('api', `${call} → ${response.status} (${took})`);
    return (await response.json()) as T;
  }

  return {
    health: () => request<HealthResponse>(`${apiUrl}/health`),
    getAlerts: () => request<AlertsResponse>(`${base}/alerts`),
    getInventory: () => request<InventoryResponse>(`${base}/inventory`),
    createSku: body =>
      request<SKU>(`${base}/inventory`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    updateSku: (skuId, changes) =>
      request<SKU>(sku(skuId), {
        method: 'PUT',
        body: JSON.stringify(changes),
      }),
    deleteSku: async skuId => {
      await request<unknown>(sku(skuId), { method: 'DELETE' });
    },
    listOrders: () => request<OrdersListResponse>(`${base}/orders`),
    listSalesOrders: () => request<OrdersListResponse>(`${base}/sales-orders`),
    stageOrder: body =>
      request<OrderStageResponse>(`${base}/orders/stage`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    receiveOrder: orderId =>
      request<OrderReceiveResponse>(
        `${base}/orders/${encodeURIComponent(orderId)}/receive`,
        { method: 'POST' },
      ),
    listShops: params =>
      request<ShopsListResponse>(`${shops}${queryOf(params)}`),
    createShop: body =>
      request<ShopResponse>(shops, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    getShop: requestedShopId =>
      request<ShopResponse>(`${shops}/${encodeURIComponent(requestedShopId)}`),
    listKhataUsers: partyType =>
      request<KhataUsersListResponse>(
        `${base}/khata${queryOf({ party_type: partyType })}`,
      ),
    upsertKhataUser: body =>
      request<KhataUser>(`${base}/khata`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    getKhataUser: userId =>
      request<KhataUser>(`${base}/khata/${encodeURIComponent(userId)}`),
    deleteKhataUser: async userId => {
      await request<unknown>(`${base}/khata/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
      });
    },
    listKhataEntries: userId =>
      request<KhataEntriesListResponse>(
        `${base}/khata/${encodeURIComponent(userId)}/entries`,
      ),
    createKhataEntry: (userId, body) =>
      request<KhataEntryResponse>(
        `${base}/khata/${encodeURIComponent(userId)}/entries`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
      ),
    listSupplierQuotes: params =>
      request<SupplierQuotesListResponse>(
        `${supplierQuotes}${queryOf(params)}`,
      ),
    listNearestSupplierQuotes: params =>
      request<SupplierQuotesListResponse>(
        `${supplierQuotes}/nearest${queryOf(params)}`,
      ),
    getSupplierQuote: quoteId =>
      request<SupplierQuote>(
        `${supplierQuotes}/${encodeURIComponent(quoteId)}`,
      ),
    readNote: ({ base64, mimeType }) =>
      request<NoteReadResponse>(`${base}/notes/read`, {
        method: 'POST',
        body: JSON.stringify({
          image_b64: `data:${mimeType};base64,${base64}`,
        }),
      }),
    stockNote: noteId =>
      request<NoteStockResponse>(
        `${base}/notes/${encodeURIComponent(noteId)}/stock`,
        { method: 'POST' },
      ),
    scanBill: ({ base64, mimeType }) =>
      request<BillScanResponse>(`${base}/bills/scan`, {
        method: 'POST',
        body: JSON.stringify({
          image_b64: `data:${mimeType};base64,${base64}`,
        }),
      }),
    confirmOrder: draftId =>
      request<OrderConfirmResponse>(
        `${base}/orders/${encodeURIComponent(draftId)}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({ confirmation_source: 'tap' }),
        },
      ),
    cancelOrder: draftId =>
      request<OrderCancelResponse>(
        `${base}/orders/${encodeURIComponent(draftId)}/cancel`,
        { method: 'POST' },
      ),
  };
}
