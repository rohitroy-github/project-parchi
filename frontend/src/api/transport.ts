import type {
  AlertsResponse,
  HealthResponse,
  InventoryResponse,
  NoteReadResponse,
  NoteStockResponse,
  BillScanResponse,
  CreateShopRequest,
  KhataEntriesListResponse,
  KhataEntryCreateRequest,
  KhataEntryResponse,
  KhataUser,
  KhataUserUpsertRequest,
  KhataUsersListResponse,
  NearestSupplierQuoteSearchParams,
  OrderCancelResponse,
  OrderConfirmResponse,
  OrderReceiveResponse,
  OrderStageRequest,
  OrderStageResponse,
  OrdersListResponse,
  ShopResponse,
  ShopSearchParams,
  ShopsListResponse,
  SupplierQuote,
  SupplierQuoteSearchParams,
  SupplierQuotesListResponse,
  ServerMessage,
  SKU,
  SKUCreateRequest,
  SKUUpdateRequest,
} from './protocol';

export type ConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'closed'
  | 'error';

/** The live voice channel (WS /ws/voice/{shop_id}). */
export interface VoiceTransport {
  connect(): void;
  close(): void;
  sendAudio(base64Pcm16k: string): void;
  sendText(text: string): void;
  onMessage(listener: (message: ServerMessage) => void): () => void;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
}

/** REST endpoints for shop-scoped and cross-shop backend resources. */
export interface RestApi {
  health(): Promise<HealthResponse>;
  getAlerts(): Promise<AlertsResponse>;
  getInventory(): Promise<InventoryResponse>;
  createSku(sku: SKUCreateRequest): Promise<SKU>;
  updateSku(skuId: string, changes: SKUUpdateRequest): Promise<SKU>;
  deleteSku(skuId: string): Promise<void>;
  listOrders(): Promise<OrdersListResponse>;
  listSalesOrders(): Promise<OrdersListResponse>;
  stageOrder(request: OrderStageRequest): Promise<OrderStageResponse>;
  receiveOrder(orderId: string): Promise<OrderReceiveResponse>;
  listShops(params?: ShopSearchParams): Promise<ShopsListResponse>;
  createShop(request: CreateShopRequest): Promise<ShopResponse>;
  getShop(shopId: string): Promise<ShopResponse>;
  listKhataUsers(
    partyType?: KhataUser['party_type'],
  ): Promise<KhataUsersListResponse>;
  upsertKhataUser(request: KhataUserUpsertRequest): Promise<KhataUser>;
  getKhataUser(userId: string): Promise<KhataUser>;
  deleteKhataUser(userId: string): Promise<void>;
  listKhataEntries(userId: string): Promise<KhataEntriesListResponse>;
  createKhataEntry(
    userId: string,
    request: KhataEntryCreateRequest,
  ): Promise<KhataEntryResponse>;
  listSupplierQuotes(
    params?: SupplierQuoteSearchParams,
  ): Promise<SupplierQuotesListResponse>;
  listNearestSupplierQuotes(
    params: NearestSupplierQuoteSearchParams,
  ): Promise<SupplierQuotesListResponse>;
  getSupplierQuote(quoteId: string): Promise<SupplierQuote>;
  /** Read a photo of a handwritten list; nothing in the shop changes. */
  readNote(photo: {
    base64: string;
    mimeType: string;
  }): Promise<NoteReadResponse>;
  /** Add a read list to stock: only items the shop stocks, and only once. */
  stockNote(noteId: string): Promise<NoteStockResponse>;
  /** Read a supplier bill photo; the backend adds its items to stock at once. */
  scanBill(photo: {
    base64: string;
    mimeType: string;
  }): Promise<BillScanResponse>;
  confirmOrder(draftId: string): Promise<OrderConfirmResponse>;
  cancelOrder(draftId: string): Promise<OrderCancelResponse>;
}

export interface Backend {
  mode: 'mock' | 'live';
  transport: VoiceTransport;
  rest: RestApi;
  /** Mock only: plays the scripted demo conversation. */
  runDemo?: () => void;
}

/** Minimal typed event emitter used by the transports. */
export function createEmitter<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    on(listener: (value: T) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(value: T): void {
      listeners.forEach(listener => listener(value));
    },
  };
}
