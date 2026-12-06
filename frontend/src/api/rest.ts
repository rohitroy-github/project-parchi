import type {
  AlertsResponse,
  HealthResponse,
  InventoryResponse,
  OrderCancelResponse,
  OrderConfirmResponse,
} from './protocol';
import type { RestApi } from './transport';

/** Real REST client for the Parchi backend. */
export function createRestApi(apiUrl: string, shopId: string): RestApi {
  const base = `${apiUrl}/api/v1/shops/${encodeURIComponent(shopId)}`;

  async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    });
    if (!response.ok) {
      throw new Error(
        `${init?.method ?? 'GET'} ${url} failed: ${response.status}`,
      );
    }
    return (await response.json()) as T;
  }

  return {
    health: () => request<HealthResponse>(`${apiUrl}/health`),
    getAlerts: () => request<AlertsResponse>(`${base}/alerts`),
    getInventory: () => request<InventoryResponse>(`${base}/inventory`),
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
