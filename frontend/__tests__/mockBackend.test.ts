import { createMockBackend } from '../src/api/mock/mockBackend';
import type { OrderDraft, ServerMessage } from '../src/api/protocol';

jest.useFakeTimers();

function setup() {
  const backend = createMockBackend({ stepMs: 10 });
  const received: ServerMessage[] = [];
  backend.transport.onMessage(m => received.push(m));
  backend.transport.connect();
  return { backend, received };
}

const draftFrom = (messages: ServerMessage[]): OrderDraft | undefined => {
  for (const m of messages) {
    if (m.type === 'ui_event' && m.event === 'ORDER_DRAFT_CREATED') {
      return m.payload;
    }
  }
  return undefined;
};

describe('mock backend demo script', () => {
  afterEach(() => jest.clearAllTimers());

  it('plays the demo: stock update, barge-in, then an order draft worth ₹145 savings', () => {
    const { backend, received } = setup();
    backend.runDemo!();
    jest.runAllTimers();

    expect(
      received.some(m => m.type === 'ui_event' && m.event === 'STOCK_UPDATED'),
    ).toBe(true);
    expect(received.some(m => m.type === 'interrupted')).toBe(true);
    expect(received.some(m => m.type === 'metrics')).toBe(true);

    const draft = draftFrom(received);
    expect(draft).toBeDefined();
    expect(draft!.status).toBe('AWAITING_CONFIRMATION');
    expect(draft!.total_inr).toBe(2955);
    expect(draft!.total_savings_inr).toBe(145);
    expect(draft!.orders.map(o => o.supplier_name)).toEqual([
      'Gupta Traders',
      'Sharma Wholesale',
    ]);
  });

  it('confirms once: two MOCK_DISPATCHED orders, a second confirm does not resend', async () => {
    const { backend, received } = setup();
    backend.runDemo!();
    jest.runAllTimers();
    const draft = draftFrom(received)!;

    const first = await backend.rest.confirmOrder(draft.draft_id);
    expect(first.already_confirmed).toBe(false);
    expect(first.orders.map(o => o.dispatch_status)).toEqual([
      'MOCK_DISPATCHED',
      'MOCK_DISPATCHED',
    ]);

    const dispatchedEvents = () =>
      received.filter(
        m => m.type === 'ui_event' && m.event === 'ORDER_DISPATCHED',
      ).length;
    expect(dispatchedEvents()).toBe(1);

    const second = await backend.rest.confirmOrder(draft.draft_id);
    expect(second.already_confirmed).toBe(true);
    expect(dispatchedEvents()).toBe(1);
  });

  it('blocks sending a cancelled draft', async () => {
    const { backend, received } = setup();
    backend.runDemo!();
    jest.runAllTimers();
    const draft = draftFrom(received)!;

    const cancelled = await backend.rest.cancelOrder(draft.draft_id);
    expect(cancelled.status).toBe('CANCELLED');
    await expect(backend.rest.confirmOrder(draft.draft_id)).rejects.toThrow(
      'DRAFT_CANCELLED',
    );
  });

  it('a typed "haan" confirms the pending draft like a spoken one', () => {
    const { backend, received } = setup();
    backend.runDemo!();
    jest.runAllTimers();

    backend.transport.sendText('haan, bhej do');
    jest.runAllTimers();
    const dispatched = received.find(
      m => m.type === 'ui_event' && m.event === 'ORDER_DISPATCHED',
    );
    expect(dispatched).toBeDefined();
  });

  it('serves alerts that reflect the atta sale', async () => {
    const { backend } = setup();
    const before = await backend.rest.getAlerts();
    expect(before.alerts.find(a => a.sku_id === 'atta_5kg')?.current_qty).toBe(
      6,
    );

    backend.runDemo!();
    jest.runAllTimers();
    const after = await backend.rest.getAlerts();
    const atta = after.alerts.find(a => a.sku_id === 'atta_5kg')!;
    expect(atta.current_qty).toBe(4);
    expect(atta.severity).toBe('critical');
  });
});
