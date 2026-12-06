import { buildDemoDraft } from '../src/api/mock/fixtures';
import type { ConfirmedOrder, ServerMessage } from '../src/api/protocol';
import {
  initialSessionState,
  sessionReducer,
  type SessionState,
} from '../src/state/session';

const apply = (state: SessionState, ...messages: ServerMessage[]) =>
  messages.reduce(
    (s, message) => sessionReducer(s, { type: 'server', message }),
    state,
  );

const order = (id: string, draftId: string): ConfirmedOrder => ({
  order_id: id,
  draft_id: draftId,
  supplier_id: 'sharma_wholesale',
  supplier_name: 'Sharma Wholesale',
  items: [],
  total_inr: 2115,
  savings_inr: 105,
  dispatch_channel: 'whatsapp',
  dispatch_status: 'MOCK_DISPATCHED',
  external_ref: 'wa_1',
  created_at: '2026-12-05T10:00:00Z',
});

describe('sessionReducer', () => {
  it('replaces a partial transcript with the final one in the same bubble', () => {
    const s = apply(
      initialSessionState,
      { type: 'transcript', role: 'user', text: 'Atta kitna', is_final: false },
      {
        type: 'transcript',
        role: 'user',
        text: 'Atta kitna bacha hai?',
        is_final: true,
      },
    );
    expect(s.bubbles).toHaveLength(1);
    expect(s.bubbles[0]).toMatchObject({
      role: 'user',
      text: 'Atta kitna bacha hai?',
      final: true,
    });
  });

  it('appends delta-style partial chunks', () => {
    const s = apply(
      initialSessionState,
      {
        type: 'transcript',
        role: 'assistant',
        text: '5 kg ke ',
        is_final: false,
      },
      {
        type: 'transcript',
        role: 'assistant',
        text: '6 packet',
        is_final: false,
      },
    );
    expect(s.bubbles[0].text).toBe('5 kg ke 6 packet');
  });

  it('keeps the streamed text when the final transcript comes back cut short', () => {
    const s = apply(
      initialSessionState,
      { type: 'transcript', role: 'assistant', text: 'Sharma Wholesale ', is_final: false },
      { type: 'transcript', role: 'assistant', text: 'se 10 litre.', is_final: false },
      { type: 'transcript', role: 'assistant', text: ' Order confirm karein?', is_final: false },
      { type: 'transcript', role: 'assistant', text: 'Sharma Wholesale se 10', is_final: true },
    );
    expect(s.bubbles).toHaveLength(1);
    expect(s.bubbles[0]).toMatchObject({
      text: 'Sharma Wholesale se 10 litre. Order confirm karein?',
      final: true,
    });
  });

  it('starts a new bubble when the speaker changes', () => {
    const s = apply(
      initialSessionState,
      { type: 'transcript', role: 'user', text: 'Atta?', is_final: true },
      {
        type: 'transcript',
        role: 'assistant',
        text: '6 packet',
        is_final: true,
      },
    );
    expect(s.bubbles.map(b => b.role)).toEqual(['user', 'assistant']);
  });

  it('marks the open assistant bubble as interrupted on barge-in', () => {
    const s = apply(
      initialSessionState,
      {
        type: 'transcript',
        role: 'assistant',
        text: 'Aur cheeni',
        is_final: false,
      },
      { type: 'interrupted' },
    );
    expect(s.bubbles[0]).toMatchObject({ final: true, interrupted: true });
  });

  it('records latency from metrics', () => {
    expect(
      apply(initialSessionState, { type: 'metrics', ttfa_ms: 640 }).lastTtfaMs,
    ).toBe(640);
  });

  it('stores a draft, then clears it and fills the inbox on ORDER_DISPATCHED', () => {
    const draft = buildDemoDraft('draft_1');
    let s = apply(initialSessionState, {
      type: 'ui_event',
      event: 'ORDER_DRAFT_CREATED',
      payload: draft,
    });
    expect(s.draft?.total_savings_inr).toBe(145);

    s = apply(s, {
      type: 'ui_event',
      event: 'ORDER_DISPATCHED',
      payload: {
        draft_id: 'draft_1',
        shop_id: 'shop_demo_01',
        status: 'CONFIRMED',
        confirmation_source: 'voice',
        orders: [order('o1', 'draft_1')],
        total_inr: 2955,
      },
    });
    expect(s.draft).toBeNull();
    expect(s.inbox.map(o => o.order_id)).toEqual(['o1']);
    expect(s.lastDispatchedDraftId).toBe('draft_1');
  });

  it('does not duplicate inbox entries when REST and WebSocket both report the order', () => {
    let s = sessionReducer(initialSessionState, {
      type: 'order_confirmed',
      response: {
        draft_id: 'draft_1',
        status: 'CONFIRMED',
        already_confirmed: false,
        orders: [order('o1', 'draft_1')],
        total_inr: 2955,
        total_savings_inr: 145,
      },
    });
    s = apply(s, {
      type: 'ui_event',
      event: 'ORDER_DISPATCHED',
      payload: {
        draft_id: 'draft_1',
        shop_id: 'shop_demo_01',
        status: 'CONFIRMED',
        confirmation_source: 'tap',
        orders: [order('o1', 'draft_1')],
        total_inr: 2955,
      },
    });
    expect(s.inbox).toHaveLength(1);
  });

  it('bumps stockVersion on STOCK_UPDATED', () => {
    const s = apply(initialSessionState, {
      type: 'ui_event',
      event: 'STOCK_UPDATED',
      payload: {
        updated: true,
        sku_id: 'atta_5kg',
        name: 'Aashirvaad Atta 5 kg',
        qty_delta: -2,
        current_qty: 4,
        unit: 'packet',
        days_left: 2,
        reason: 'sale',
      },
    });
    expect(s.stockVersion).toBe(1);
    expect(s.lastStockUpdate?.current_qty).toBe(4);
  });

  it('clears the draft when it is cancelled', () => {
    let s = apply(initialSessionState, {
      type: 'ui_event',
      event: 'ORDER_DRAFT_CREATED',
      payload: buildDemoDraft('draft_2'),
    });
    s = sessionReducer(s, { type: 'draft_cancelled', draftId: 'draft_2' });
    expect(s.draft).toBeNull();
  });
});
