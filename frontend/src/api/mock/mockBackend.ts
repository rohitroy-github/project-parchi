/**
 * In-app mock backend. Speaks exactly the contract in ../protocol.ts so the
 * screens can be built before the real server exists. Behaviour mirrors the
 * backend's tools: two-phase order, idempotent confirm, cancelled drafts blocked.
 */
import type {
  ConfirmedOrder,
  KhataEntry,
  KhataEntryCreateRequest,
  KhataEntryResponse,
  KhataUser,
  KhataUserUpsertRequest,
  OrderCancelResponse,
  OrderConfirmResponse,
  OrderDraft,
  OrderReceiveResponse,
  OrderStageRequest,
  ServerMessage,
  SKU,
  SkuUnit,
  ShopMetadata,
  SupplierQuote,
} from '../protocol';
import {
  createEmitter,
  type Backend,
  type ConnectionStatus,
} from '../transport';
import {
  buildAlerts,
  buildDemoDraft,
  FESTIVAL_BANNER,
  INITIAL_STOCK,
  SHOP_ID,
} from './fixtures';
import {
  buildOrderDraft,
  orderReply,
  understand,
  type Intent,
} from './understand';

type Step = [delayMs: number, action: () => void];

export interface MockBackendOptions {
  /** Base pause between scripted messages. Tests pass 0-ish values. */
  stepMs?: number;
}

const CHANNEL_SAY = {
  whatsapp: 'WhatsApp',
  call: 'phone',
  gmail: 'email',
} as const;

/** "Mishra Traders ko WhatsApp par order bhej diya." (+ the saving, if any) */
function sentReply(draft: OrderDraft): string {
  const first = draft.orders[0];
  const who =
    draft.orders.length > 1
      ? 'Dono order bhej diye.'
      : `${first.supplier_name} ko ${
          CHANNEL_SAY[first.channel]
        } par order bhej diya.`;
  return draft.total_savings_inr > 0
    ? `${who} Is order par ₹${draft.total_savings_inr.toLocaleString(
        'en-IN',
      )} bache.`
    : who;
}

/** A mock stock row as the backend's SKU. */
function toSku(row: (typeof INITIAL_STOCK)[number]): SKU {
  return {
    sku_id: row.sku_id,
    name: row.name,
    aliases: [],
    unit: (['kg', 'L', 'packet', 'piece'].includes(row.unit)
      ? row.unit
      : 'piece') as SkuUnit,
    pack_size: row.pack_size ?? 1,
    current_qty: row.current_qty,
    reorder_threshold: row.reorder_threshold,
    avg_daily_burn: row.avg_daily_burn,
    days_left:
      row.avg_daily_burn > 0 ? row.current_qty / row.avg_daily_burn : 0,
    last_cost_price: 0,
    last_supplier_id: '',
    last_supplier_name: '',
    updated_at: new Date().toISOString(),
  };
}

export function createMockBackend(options: MockBackendOptions = {}): Backend {
  const stepMs = options.stepMs ?? 700;
  const messages = createEmitter<ServerMessage>();
  const status = createEmitter<ConnectionStatus>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  let stock = INITIAL_STOCK.map(row => ({ ...row }));
  let draftCounter = 0;
  let draft: OrderDraft | null = null;
  const confirmed = new Map<string, ConfirmedOrder[]>();
  let billCount = 0;
  let khataCounter = 0;
  let khataUsers: KhataUser[] = [];
  const khataEntries = new Map<string, KhataEntry[]>();
  // The demo note's stocked lines; each note is added to stock once.
  const NOTE_STOCK: [skuId: string, qty: number][] = [
    ['atta_5kg', 2],
    ['cheeni_1kg', 5],
  ];
  const stockedNotes = new Set<string>();

  const emit = (message: ServerMessage) => messages.emit(message);

  function mockShop(
    shopId: string,
    details: {
      shopkeeper_name?: string;
      shop_name?: string;
      phone?: string;
      email?: string;
      city?: string;
      owner_uid?: string | null;
    } = {},
  ): ShopMetadata {
    const city = details.city ?? 'Kolkata';
    return {
      shop_id: shopId,
      owner_uid: details.owner_uid ?? 'mock_owner',
      shopkeeper_name: details.shopkeeper_name ?? 'Demo Shopkeeper',
      shop_name: details.shop_name ?? 'Demo Kirana',
      phone: details.phone ?? '',
      email: details.email ?? '',
      gst_no: null,
      city,
      normalized_city: city.trim().toLowerCase(),
      latitude: null,
      longitude: null,
      geopoint: null,
      geohash: null,
      preferred_language: 'hinglish',
      created_at: new Date().toISOString(),
    };
  }

  /** Run steps one after another; each delay counts from the previous step. */
  function schedule(steps: Step[]) {
    let at = 0;
    for (const [delay, action] of steps) {
      at += delay;
      const timer = setTimeout(() => {
        timers.delete(timer);
        action();
      }, at);
      timers.add(timer);
    }
  }

  /** One spoken turn: user words, latency, Parchi's reply in two partial chunks. */
  /**
   * `echoUser`: the scripted demo plays the user's words too; typed/spoken
   * text_input is never echoed (same as the real server), the app shows it.
   */
  function turn(
    userText: string,
    reply: string,
    ttfaMs: number,
    extra: Step[] = [],
    echoUser = true,
  ): Step[] {
    const cut = Math.max(1, Math.floor(reply.length / 2));
    const userSteps: Step[] = echoUser
      ? [
          [
            stepMs,
            () =>
              emit({
                type: 'transcript',
                role: 'user',
                text: userText.slice(0, 12),
                is_final: false,
              }),
          ],
          [
            stepMs / 2,
            () =>
              emit({
                type: 'transcript',
                role: 'user',
                text: userText,
                is_final: true,
              }),
          ],
        ]
      : [[stepMs * 1.5, () => {}]];
    return [
      ...userSteps,
      ...extra,
      [stepMs / 2, () => emit({ type: 'metrics', ttfa_ms: ttfaMs })],
      [
        0,
        () =>
          emit({
            type: 'transcript',
            role: 'assistant',
            text: reply.slice(0, cut),
            is_final: false,
          }),
      ],
      [
        stepMs / 2,
        () =>
          emit({
            type: 'transcript',
            role: 'assistant',
            text: reply,
            is_final: true,
          }),
      ],
      [0, () => emit({ type: 'turn_complete' })],
    ];
  }

  /** With an intent: the single order the shopkeeper asked for. Without: the scripted two-supplier demo order. */
  function stageOrderSteps(
    userText: string,
    echoUser = true,
    intent?: Extract<Intent, { kind: 'order' }>,
  ): Step[] {
    const reply = intent
      ? orderReply(intent)
      : 'Pichli baar Gupta Traders se tel ₹148/L liya tha. Sharma Wholesale aaj ₹141 de raha hai, kal delivery. Cheeni Gupta ji ki sabse sasti hai. Bhej doon?';
    return turn(
      userText,
      reply,
      820,
      [
        [
          stepMs / 2,
          () => {
            draftCounter += 1;
            const id = `draft_mock_${draftCounter}`;
            draft = intent ? buildOrderDraft(id, intent) : buildDemoDraft(id);
            emit({
              type: 'ui_event',
              event: 'ORDER_DRAFT_CREATED',
              payload: draft,
            });
          },
        ],
      ],
      echoUser,
    );
  }

  function dispatchDraft(source: 'voice' | 'tap'): OrderConfirmResponse {
    if (!draft) {
      throw new Error('DRAFT_NOT_FOUND');
    }
    const existing = confirmed.get(draft.draft_id);
    if (existing) {
      return {
        draft_id: draft.draft_id,
        status: 'CONFIRMED',
        already_confirmed: true,
        orders: existing,
        total_inr: draft.total_inr,
        total_savings_inr: draft.total_savings_inr,
      };
    }
    if (draft.status !== 'AWAITING_CONFIRMATION') {
      throw new Error(`DRAFT_${draft.status}`);
    }
    const current = draft;
    current.status = 'CONFIRMED';
    const now = new Date().toISOString();
    const orders: ConfirmedOrder[] = current.orders.map(group => ({
      order_id: `ord_${current.draft_id}_${group.supplier_id}`,
      draft_id: current.draft_id,
      supplier_id: group.supplier_id,
      supplier_name: group.supplier_name,
      items: group.items,
      total_inr: group.subtotal_inr,
      savings_inr: group.items.reduce(
        (sum, item) => sum + item.line_savings_inr,
        0,
      ),
      dispatch_channel: group.channel,
      dispatch_status: 'MOCK_DISPATCHED',
      external_ref: `${group.channel}_mock_${current.draft_id}`,
      created_at: now,
    }));
    confirmed.set(current.draft_id, orders);
    emit({
      type: 'ui_event',
      event: 'ORDER_DISPATCHED',
      payload: {
        draft_id: current.draft_id,
        shop_id: SHOP_ID,
        status: 'CONFIRMED',
        confirmation_source: source,
        orders,
        total_inr: current.total_inr,
        total_savings_inr: current.total_savings_inr,
      },
    });
    schedule([
      [stepMs / 2, () => emit({ type: 'metrics', ttfa_ms: 590 })],
      [
        0,
        () =>
          emit({
            type: 'transcript',
            role: 'assistant',
            text: sentReply(current),
            is_final: true,
          }),
      ],
      [0, () => emit({ type: 'turn_complete' })],
    ]);
    return {
      draft_id: current.draft_id,
      status: 'CONFIRMED',
      already_confirmed: false,
      orders,
      total_inr: current.total_inr,
      total_savings_inr: current.total_savings_inr,
    };
  }

  function cancelDraft(): OrderCancelResponse {
    if (!draft) {
      throw new Error('DRAFT_NOT_FOUND');
    }
    if (draft.status === 'AWAITING_CONFIRMATION') {
      draft.status = 'CANCELLED';
    }
    schedule([
      [
        stepMs / 2,
        () =>
          emit({
            type: 'transcript',
            role: 'assistant',
            text: 'Theek hai, order cancel kar diya. Kuch nahi bheja.',
            is_final: true,
          }),
      ],
      [0, () => emit({ type: 'turn_complete' })],
    ]);
    return {
      draft_id: draft.draft_id,
      status: draft.status,
      message: 'Order draft cancelled',
    };
  }

  function sellAtta() {
    stock = stock.map(row =>
      row.sku_id === 'atta_5kg'
        ? { ...row, current_qty: row.current_qty - 2 }
        : row,
    );
    const atta = stock.find(row => row.sku_id === 'atta_5kg')!;
    emit({
      type: 'ui_event',
      event: 'STOCK_UPDATED',
      payload: {
        updated: true,
        sku_id: atta.sku_id,
        name: atta.name,
        qty_delta: -2,
        current_qty: atta.current_qty,
        unit: atta.unit,
        days_left: atta.current_qty / atta.avg_daily_burn,
        reason: 'sale',
      },
    });
  }

  function runDemo() {
    schedule([
      ...turn(
        'Atta kitna bacha hai?',
        '5 kg ke 6 packet bache. 3 din ka stock.',
        640,
      ),
      ...turn(
        'Do packet atta bik gaya, Sharma ji ka 200 udhaar likh do.',
        'Likh diya. Atta ab 4 packet, Sharma ji ka khata ₹650.',
        710,
        [[stepMs / 2, sellAtta]],
      ),
      // Barge-in: Parchi starts talking, the shopkeeper cuts in.
      [
        stepMs,
        () =>
          emit({
            type: 'transcript',
            role: 'assistant',
            text: 'Aur cheeni 18 kilo bachi hai, tel 7 litre, chana dal',
            is_final: false,
          }),
      ],
      [stepMs, () => emit({ type: 'interrupted' })],
      ...stageOrderSteps(
        'Agle hafte ke liye 20 kilo cheeni, 10 litre tel… nahi, 15 litre.',
      ),
    ]);
  }

  return {
    mode: 'mock',
    runDemo,
    transport: {
      connect() {
        status.emit('connecting');
        schedule([[0, () => status.emit('open')]]);
      },
      close() {
        timers.forEach(clearTimeout);
        timers.clear();
        status.emit('closed');
      },
      sendAudio() {
        // The mock ignores audio; the real backend streams it to Gemini Live.
      },
      sendText(text: string) {
        const awaiting = draft?.status === 'AWAITING_CONFIRMATION';
        const intent = understand(text, awaiting);
        const say = (reply: string) =>
          schedule(turn(text, reply, 600, [], false));
        switch (intent.kind) {
          case 'order':
            schedule(stageOrderSteps(text, false, intent));
            return;
          case 'yes':
            schedule([[stepMs, () => dispatchDraft('voice')]]);
            return;
          case 'no':
            schedule([[stepMs, () => cancelDraft()]]);
            return;
          case 'stock': {
            const row = stock.find(r => r.sku_id === intent.item.stockSkuId);
            say(
              row
                ? `${row.name}: ${row.current_qty} ${
                    row.unit
                  } bache hain, lagbhag ${Math.floor(
                    row.current_qty / row.avg_daily_burn,
                  )} din ka stock.`
                : `${intent.item.say} ka stock abhi record mein nahi hai.`,
            );
            return;
          }
          case 'udhaar':
            say(
              `Likh diya. ${
                intent.name
              } ji ke khate mein ₹${intent.amount.toLocaleString(
                'en-IN',
              )} udhaar jod diya.`,
            );
            return;
          case 'unknown':
            say(
              "Maaf kijiye, samajh nahi aaya. Aise boliye: '20 kilo cheeni order kar do'.",
            );
        }
      },
      onMessage: messages.on,
      onStatus: status.on,
    },
    rest: {
      health: async () => ({
        status: 'ok',
        live_model: 'mock',
        specialist_model: 'mock',
        local_dev: true,
      }),
      getAlerts: async () => ({
        shop_id: SHOP_ID,
        festival_banner: FESTIVAL_BANNER,
        alerts: buildAlerts(stock),
      }),
      getInventory: async () => {
        const items = stock.map(toSku);
        return { shop_id: SHOP_ID, items, total_count: items.length };
      },
      createSku: async body => {
        const row = {
          sku_id:
            body.sku_id || `sku_${stock.length + 1}_${Date.now().toString(36)}`,
          name: body.name,
          current_qty: body.current_qty ?? 0,
          unit: body.unit ?? 'packet',
          reorder_threshold: body.reorder_threshold ?? 0,
          avg_daily_burn: body.avg_daily_burn ?? 1,
        };
        stock = [...stock, row];
        return toSku(row);
      },
      updateSku: async (skuId, changes) => {
        const row = stock.find(r => r.sku_id === skuId);
        if (!row) throw new Error('SKU_NOT_FOUND');
        Object.assign(row, changes);
        return toSku(row);
      },
      deleteSku: async skuId => {
        stock = stock.filter(r => r.sku_id !== skuId);
      },
      listOrders: async () => {
        const orders = [...confirmed.values()]
          .flat()
          .sort((a, b) => b.created_at.localeCompare(a.created_at));
        return { shop_id: SHOP_ID, orders, total_count: orders.length };
      },
      listSalesOrders: async () => ({
        shop_id: SHOP_ID,
        orders: [],
        total_count: 0,
      }),
      stageOrder: async (_request: OrderStageRequest) => {
        throw new Error('ORDER_STAGE_UNAVAILABLE_IN_MOCK');
      },
      receiveOrder: async orderId => {
        for (const [draftId, orders] of confirmed) {
          const index = orders.findIndex(order => order.order_id === orderId);
          if (index < 0) continue;
          const order = orders[index];
          if (order.received) {
            return { order, already_received: true, updated_skus: [] };
          }
          const received = {
            ...order,
            received: true,
            received_at: new Date().toISOString(),
          };
          confirmed.set(
            draftId,
            orders.map((item, i) => (i === index ? received : item)),
          );
          const updatedSkus: string[] = [];
          received.items.forEach(item => {
            const row = stock.find(
              candidate => candidate.sku_id === item.sku_id,
            );
            if (!row) return;
            row.current_qty += item.qty;
            updatedSkus.push(row.sku_id);
          });
          return {
            order: received,
            already_received: false,
            updated_skus: updatedSkus,
          };
        }
        throw new Error('ORDER_NOT_FOUND');
      },
      listShops: async () => ({ shops: [], total_count: 0 }),
      createShop: async request => ({
        shop: mockShop(
          request.shop_id ?? `shop_mock_${Date.now().toString(36)}`,
          request,
        ),
        seeded_skus: 0,
      }),
      getShop: async requestedShopId => {
        if (requestedShopId !== SHOP_ID) throw new Error('SHOP_NOT_FOUND');
        return { shop: mockShop(SHOP_ID), seeded_skus: stock.length };
      },
      listKhataUsers: async partyType => {
        const users = partyType
          ? khataUsers.filter(user => user.party_type === partyType)
          : khataUsers;
        return {
          shop_id: SHOP_ID,
          users,
          total_count: users.length,
          total_payable_inr: users.reduce(
            (total, user) => total + user.balance_due_inr,
            0,
          ),
        };
      },
      upsertKhataUser: async request => {
        const userId = request.user_id || `khata_mock_${++khataCounter}`;
        const existing = khataUsers.find(user => user.user_id === userId);
        const user: KhataUser = {
          user_id: userId,
          user_name: request.user_name,
          aliases: request.aliases ?? [],
          phone: request.phone ?? '',
          party_type: request.party_type ?? 'supplier',
          shop_id: request.shop_id ?? null,
          balance_due_inr: request.balance_due_inr ?? 0,
          updated_at: new Date().toISOString(),
        };
        khataUsers = existing
          ? khataUsers.map(value => (value.user_id === userId ? user : value))
          : [...khataUsers, user];
        return user;
      },
      getKhataUser: async userId => {
        const user = khataUsers.find(item => item.user_id === userId);
        if (!user) throw new Error('KHATA_USER_NOT_FOUND');
        return user;
      },
      deleteKhataUser: async userId => {
        const next = khataUsers.filter(user => user.user_id !== userId);
        if (next.length === khataUsers.length) {
          throw new Error('KHATA_USER_NOT_FOUND');
        }
        khataUsers = next;
        khataEntries.delete(userId);
      },
      listKhataEntries: async userId => {
        if (!khataUsers.some(user => user.user_id === userId)) {
          throw new Error('KHATA_USER_NOT_FOUND');
        }
        const entries = khataEntries.get(userId) ?? [];
        return {
          shop_id: SHOP_ID,
          user_id: userId,
          entries,
          total_count: entries.length,
        };
      },
      createKhataEntry: async (
        userId: string,
        request: KhataEntryCreateRequest,
      ): Promise<KhataEntryResponse> => {
        const user = khataUsers.find(item => item.user_id === userId);
        if (!user) throw new Error('KHATA_USER_NOT_FOUND');
        const entry: KhataEntry = {
          entry_id: `entry_mock_${++khataCounter}`,
          user_id: userId,
          amount_inr: request.amount_inr,
          entry_type: request.entry_type,
          note: request.note ?? '',
          created_at: new Date().toISOString(),
        };
        const balanceDelta =
          request.entry_type === 'credit'
            ? request.amount_inr
            : -request.amount_inr;
        const updatedUser = {
          ...user,
          balance_due_inr: user.balance_due_inr + balanceDelta,
          updated_at: entry.created_at,
        };
        khataUsers = khataUsers.map(item =>
          item.user_id === userId ? updatedUser : item,
        );
        khataEntries.set(userId, [entry, ...(khataEntries.get(userId) ?? [])]);
        return { shop_id: SHOP_ID, user: updatedUser, entry };
      },
      listSupplierQuotes: async () => ({ quotes: [], total_count: 0 }),
      listNearestSupplierQuotes: async () => ({
        quotes: [],
        total_count: 0,
      }),
      getSupplierQuote: async (quoteId: string): Promise<SupplierQuote> => {
        throw new Error(`SUPPLIER_QUOTE_NOT_FOUND: ${quoteId}`);
      },
      // No OCR offline: every photo "says" the same short list.
      readNote: async () => {
        await new Promise(resolve => setTimeout(resolve, stepMs));
        const line = (
          item: string,
          qty: number,
          skuId: string | null,
          skuQty: number | null,
        ) => {
          const row = stock.find(r => r.sku_id === skuId);
          return {
            item,
            qty,
            unit: 'kg',
            sku_id: row?.sku_id ?? null,
            sku_name: row?.name ?? null,
            current_qty: row?.current_qty ?? null,
            sku_unit: row?.unit ?? null,
            sku_qty: row ? skuQty : null,
          };
        };
        return {
          note_id: 'note_demo1',
          items: [
            line('atta', 10, 'atta_5kg', 2), // 2 packets of 5 kg
            line('cheeni', 5, 'cheeni_1kg', 5),
            line('maida', 100, null, null),
          ],
          unmatched_items: ['maida'],
        };
      },
      stockNote: async noteId => {
        await new Promise(resolve => setTimeout(resolve, stepMs));
        if (noteId !== 'note_demo1') throw new Error('NOTE_NOT_FOUND');
        if (stockedNotes.has(noteId)) {
          return {
            note_id: noteId,
            already_added: true,
            items: [],
            skipped: [],
          };
        }
        stockedNotes.add(noteId);
        const items = NOTE_STOCK.flatMap(([skuId, qty]) => {
          const row = stock.find(r => r.sku_id === skuId);
          if (!row) return [];
          row.current_qty += qty;
          const sku = toSku(row);
          return [
            {
              sku_id: sku.sku_id,
              name: sku.name,
              qty_delta: qty,
              current_qty: sku.current_qty,
              unit: sku.unit,
              days_left: sku.days_left,
            },
          ];
        });
        return {
          note_id: noteId,
          already_added: false,
          items,
          skipped: ['maida'],
        };
      },
      // Demo bill: Gupta Traders delivered cheeni and mustard oil (added to
      // stock straight away, like the backend), plus a line the shop doesn't keep.
      scanBill: async () => {
        await new Promise(resolve => setTimeout(resolve, stepMs));
        const lines: [skuId: string, qty: number, price: number][] = [
          ['cheeni_1kg', 10, 42],
          ['mustard_oil_1l', 5, 148],
        ];
        const items = lines.flatMap(([skuId, qty, price]) => {
          const row = stock.find(r => r.sku_id === skuId);
          if (!row) return [];
          row.current_qty += qty;
          return [
            {
              sku_id: row.sku_id,
              sku_name: row.name,
              qty,
              unit: toSku(row).unit,
              unit_price_inr: price,
            },
          ];
        });
        billCount += 1;
        return {
          invoice: {
            invoice_id: `inv_demo${billCount}`,
            supplier_id: 'gupta_traders',
            supplier_name: 'Gupta Traders',
            invoice_date: new Date().toISOString().slice(0, 10),
            items,
            total_inr: items.reduce((t, i) => t + i.qty * i.unit_price_inr, 0),
          },
          updated_skus: items.map(i => i.sku_id),
          unmatched_items: ['Haldiram Bhujia'],
        };
      },
      confirmOrder: async draftId => {
        if (!draft || draft.draft_id !== draftId) {
          throw new Error('DRAFT_NOT_FOUND');
        }
        return dispatchDraft('tap');
      },
      cancelOrder: async draftId => {
        if (!draft || draft.draft_id !== draftId) {
          throw new Error('DRAFT_NOT_FOUND');
        }
        return cancelDraft();
      },
    },
  };
}
