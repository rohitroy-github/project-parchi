import type {
  ConfirmedOrder,
  OrderConfirmResponse,
  OrderDraft,
  ServerMessage,
  StockUpdatedPayload,
} from '../api/protocol';
import type { ConnectionStatus } from '../api/transport';

export interface Bubble {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  final: boolean;
  interrupted?: boolean;
  /** A photo the shopkeeper sent (a handwritten list), shown in the bubble. */
  image?: string;
  /** From an earlier visit: shown, never spoken again. */
  restored?: boolean;
  /** Written by the app (not the agent): spoken with the phone's voice even in live voice mode. */
  fromApp?: boolean;
  /** The shopkeeper's message that the app answered itself (never sent to the agent). */
  local?: boolean;
}

export interface SessionState {
  status: ConnectionStatus;
  bubbles: Bubble[];
  lastTtfaMs: number | null;
  draft: OrderDraft | null;
  inbox: ConfirmedOrder[];
  /** draft_id of the last order that went out; screens react to it changing. */
  lastDispatchedDraftId: string | null;
  /** Bumped on every STOCK_UPDATED so the Alerts screen refetches. */
  stockVersion: number;
  lastStockUpdate: StockUpdatedPayload | null;
  nextBubbleId: number;
}

export const initialSessionState: SessionState = {
  status: 'idle',
  bubbles: [],
  lastTtfaMs: null,
  draft: null,
  inbox: [],
  lastDispatchedDraftId: null,
  stockVersion: 0,
  lastStockUpdate: null,
  nextBubbleId: 1,
};

export type SessionAction =
  | { type: 'status'; status: ConnectionStatus }
  /** What the shopkeeper said or typed. The server never echoes text_input, so the app adds it. */
  | { type: 'user_text'; text: string }
  | { type: 'server'; message: ServerMessage }
  | { type: 'order_confirmed'; response: OrderConfirmResponse }
  | { type: 'draft_cancelled'; draftId: string }
  | { type: 'stock_changed' }
  /** A reply the app writes itself (e.g. what a list added to stock). */
  | { type: 'app_reply'; text: string }
  /** The shopkeeper sent a photo of a list. */
  | { type: 'user_photo'; text: string; image: string }
  /** What the shopkeeper said that the app answers itself (not sent to the agent). */
  | { type: 'user_message'; text: string }
  /** The conversation saved on this phone, put back when the app opens. */
  | { type: 'restore'; bubbles: Bubble[] };

/** Append a finished bubble, closing any still streaming in. */
function appendFinal(
  state: SessionState,
  bubble: Omit<Bubble, 'id' | 'final'>,
): SessionState {
  const closed = state.bubbles.map(b => (b.final ? b : { ...b, final: true }));
  return {
    ...state,
    bubbles: [...closed, { ...bubble, id: state.nextBubbleId, final: true }],
    nextBubbleId: state.nextBubbleId + 1,
  };
}

/**
 * Merge a transcript chunk into the open bubble of the same role.
 * Works whether the server sends cumulative text or deltas. A final message
 * replaces the bubble text with the full sentence — unless it is shorter than
 * what already streamed in (Gemini Live sometimes cuts the final transcript off
 * mid-sentence), then the streamed text stays.
 */
function applyTranscript(
  state: SessionState,
  role: Bubble['role'],
  text: string,
  isFinal: boolean,
): SessionState {
  const last = state.bubbles[state.bubbles.length - 1];
  if (last && last.role === role && !last.final) {
    const merged = isFinal
      ? text.length >= last.text.length
        ? text
        : last.text
      : text.startsWith(last.text)
      ? text
      : last.text + text;
    const updated: Bubble = { ...last, text: merged, final: isFinal };
    return { ...state, bubbles: [...state.bubbles.slice(0, -1), updated] };
  }
  // A new speaker closes whatever bubble was still open.
  const closed = state.bubbles.map(b => (b.final ? b : { ...b, final: true }));
  const bubble: Bubble = { id: state.nextBubbleId, role, text, final: isFinal };
  return {
    ...state,
    bubbles: [...closed, bubble],
    nextBubbleId: state.nextBubbleId + 1,
  };
}

function addToInbox(
  inbox: ConfirmedOrder[],
  orders: ConfirmedOrder[],
): ConfirmedOrder[] {
  const known = new Set(inbox.map(o => o.order_id));
  const fresh = orders.filter(o => !known.has(o.order_id));
  return [...fresh, ...inbox];
}

function markDispatched(
  state: SessionState,
  draftId: string,
  orders: ConfirmedOrder[],
): SessionState {
  return {
    ...state,
    inbox: addToInbox(state.inbox, orders),
    draft: state.draft?.draft_id === draftId ? null : state.draft,
    lastDispatchedDraftId: draftId,
  };
}

function applyServerMessage(
  state: SessionState,
  message: ServerMessage,
): SessionState {
  switch (message.type) {
    case 'transcript':
      return applyTranscript(
        state,
        message.role,
        message.text,
        message.is_final,
      );
    case 'interrupted': {
      const bubbles = state.bubbles.map(b =>
        b.role === 'assistant' && !b.final
          ? { ...b, final: true, interrupted: true }
          : b,
      );
      return { ...state, bubbles };
    }
    case 'turn_complete': {
      const bubbles = state.bubbles.map(b =>
        b.role === 'assistant' && !b.final ? { ...b, final: true } : b,
      );
      return { ...state, bubbles };
    }
    case 'metrics':
      return { ...state, lastTtfaMs: message.ttfa_ms };
    case 'audio_chunk':
      return state; // audio goes straight to the player, never into state
    case 'ui_event':
      switch (message.event) {
        case 'ORDER_DRAFT_CREATED':
          return { ...state, draft: message.payload };
        case 'ORDER_DISPATCHED':
          return markDispatched(
            state,
            message.payload.draft_id,
            message.payload.orders,
          );
        case 'STOCK_UPDATED':
          return {
            ...state,
            stockVersion: state.stockVersion + 1,
            lastStockUpdate: message.payload,
          };
        case 'BILL_SCANNED':
          return { ...state, stockVersion: state.stockVersion + 1 };
      }
  }
  return state;
}

export function sessionReducer(
  state: SessionState,
  action: SessionAction,
): SessionState {
  switch (action.type) {
    case 'status':
      return { ...state, status: action.status };
    case 'user_text':
      return applyTranscript(state, 'user', action.text, true);
    case 'server':
      return applyServerMessage(state, action.message);
    case 'order_confirmed':
      // REST confirm may not push ORDER_DISPATCHED over the socket (no session id),
      // so the HTTP response alone must be enough to update the inbox.
      return markDispatched(
        state,
        action.response.draft_id,
        action.response.orders,
      );
    case 'draft_cancelled':
      return {
        ...state,
        draft: state.draft?.draft_id === action.draftId ? null : state.draft,
      };
    case 'stock_changed':
      // A REST write (e.g. adding a note to stock) changed stock: refetch it.
      return { ...state, stockVersion: state.stockVersion + 1 };
    case 'app_reply':
      // Its own finished bubble: never merged into a reply still streaming in.
      return appendFinal(state, {
        role: 'assistant',
        text: action.text,
        fromApp: true,
      });
    case 'user_message':
      return appendFinal(state, {
        role: 'user',
        text: action.text,
        local: true,
      });
    case 'user_photo':
      return appendFinal(state, {
        role: 'user',
        text: action.text,
        image: action.image,
      });
    case 'restore': {
      // Earlier chats go above anything said since the app opened.
      const bubbles = [...action.bubbles, ...state.bubbles].map((b, i) => ({
        ...b,
        id: i + 1,
      }));
      return { ...state, bubbles, nextBubbleId: bubbles.length + 1 };
    }
  }
}
