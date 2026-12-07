import type {
  AlertsResponse,
  BillScanResponse,
  HealthResponse,
  InventoryResponse,
  NoteReadResponse,
  NoteStockResponse,
  OrderCancelResponse,
  OrderConfirmResponse,
  OrdersListResponse,
  SKU,
} from './protocol';
import type { RestApi } from './transport';

/** Real REST client for the Parchi backend. */
export function createRestApi(apiUrl: string, shopId: string): RestApi {
  const base = `${apiUrl}/api/v1/shops/${encodeURIComponent(shopId)}`;
  const sku = (skuId: string) => `${base}/inventory/${encodeURIComponent(skuId)}`;

  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    });
    if (!response.ok) {
      // Keep the server's reason (e.g. FastAPI's "detail") for the console.
      const reason = await response.text().catch(() => '');
      throw new Error(
        `${init?.method ?? 'GET'} ${url} failed: ${response.status}${
          reason ? ` ${reason.slice(0, 300)}` : ''
        }`,
      );
    }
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
    readNote: ({ base64, mimeType }) =>
      request<NoteReadResponse>(`${base}/notes/read`, {
        method: 'POST',
        body: JSON.stringify({ image_b64: `data:${mimeType};base64,${base64}` }),
      }),
    stockNote: noteId =>
      request<NoteStockResponse>(
        `${base}/notes/${encodeURIComponent(noteId)}/stock`,
        { method: 'POST' },
      ),
    scanBill: ({ base64, mimeType }) =>
      request<BillScanResponse>(`${base}/bills/scan`, {
        method: 'POST',
        body: JSON.stringify({ image_b64: `data:${mimeType};base64,${base64}` }),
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
