import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createBackend, type Backend } from '../api';
import type {
  NoteItem,
  NoteStockedItem,
  NoteStockResponse,
  OrderCancelResponse,
  OrderConfirmResponse,
  UiEventMessage,
} from '../api/protocol';
import { createNoopAudio, type AudioIO } from '../audio/audio';
import { createLiveAudio } from '../audio/liveAudio';
import { config } from '../config';
import { log } from '../log';
import { stockEditedList } from './noteEdit';
import { chatToSave, loadChat, saveChat } from './chatHistory';
import {
  initialSessionState,
  sessionReducer,
  type SessionState,
} from './session';

export interface SessionActions {
  sendText(text: string): void;
  /** Show a reply the app wrote itself (not the agent) in the conversation. */
  addReply(text: string): void;
  /** Show a photo the shopkeeper sent (a handwritten list) as their message. */
  addPhoto(uri: string, text: string): void;
  /** Show what the shopkeeper said when the app answers it itself (the agent isn't asked). */
  addUserMessage(text: string): void;
  /** Ask the agent on the app's behalf: nothing is added to the chat (the app says what it asked). */
  askAgent(text: string): void;
  startMic(): Promise<boolean>;
  stopMic(): void;
  confirmDraft(draftId: string): Promise<OrderConfirmResponse>;
  cancelDraft(draftId: string): Promise<OrderCancelResponse>;
  /** Add a read handwritten list to stock (once), then refresh the stock. */
  stockNote(noteId: string): Promise<NoteStockResponse>;
  /**
   * Add a list the shopkeeper corrected: item by item, as corrected, since the
   * backend only has the list as it was read. Each list once.
   */
  stockEditedNote(
    noteId: string,
    items: NoteItem[],
  ): Promise<NoteStockResponse>;
  runDemo?: () => void;
}

interface SessionContextValue {
  state: SessionState;
  actions: SessionActions;
  backend: Backend;
  audio: AudioIO;
  /** Replies aren't read out (the agent's live voice is silenced too). */
  muted: boolean;
  setMuted(muted: boolean): void;
}

/** Mute is a choice for this phone, kept across app restarts. */
const MUTED_KEY = 'parchi.muted.v1';

const SessionContext = createContext<SessionContextValue | null>(null);

interface Props {
  children: ReactNode;
  /** Tests inject a backend; the app builds one from config. */
  backend?: Backend;
  audio?: AudioIO;
  /** The signed-in shopkeeper's shop; the demo shop when left out. */
  shopId?: string;
}

export function SessionProvider({
  children,
  backend: injectedBackend,
  audio: injectedAudio,
  shopId,
}: Props) {
  const backend = useMemo(
    () => injectedBackend ?? createBackend(config, shopId),
    [injectedBackend, shopId],
  );
  // Live backend → stream the mic and play Gemini's voice when the platform can;
  // the mock backend has no audio to play, so it keeps the no-op version.
  const audio = useMemo(
    () =>
      injectedAudio ??
      (backend.mode === 'live' ? createLiveAudio() : null) ??
      createNoopAudio(),
    [injectedAudio, backend],
  );
  const [state, dispatch] = useReducer(sessionReducer, initialSessionState);

  // Earlier chats come back when the app opens, and every change is saved.
  // Nothing is saved until the old chat has loaded, so it is never overwritten.
  const chatShop = shopId ?? config.SHOP_ID;
  const [loadedShop, setLoadedShop] = useState<string | null>(null);
  const chatLoaded = loadedShop === chatShop;
  useEffect(() => {
    let alive = true;
    loadChat(chatShop).then(bubbles => {
      if (!alive) return;
      if (bubbles.length > 0) {
        log.info('chat', `restored ${bubbles.length} earlier messages`);
        dispatch({ type: 'restore', bubbles });
      }
      setLoadedShop(chatShop);
    });
    return () => {
      alive = false;
    };
  }, [chatShop]);
  // Changes only when a message is finished, not with every streamed word.
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false);
  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(MUTED_KEY)
      .then(saved => {
        if (!alive || saved !== '1') return;
        mutedRef.current = true;
        setMutedState(true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const setMuted = useCallback(
    (next: boolean) => {
      mutedRef.current = next;
      setMutedState(next);
      if (next) audio.flush(); // stop the agent mid-sentence
      log.info('voice', next ? 'replies muted' : 'replies unmuted');
      AsyncStorage.setItem(MUTED_KEY, next ? '1' : '0').catch(() => {});
    },
    [audio],
  );

  const savedChat = useMemo(() => chatToSave(state.bubbles), [state.bubbles]);
  useEffect(() => {
    if (chatLoaded) void saveChat(chatShop, savedChat);
  }, [chatLoaded, chatShop, savedChat]);

  useEffect(() => {
    const offMessage = backend.transport.onMessage(message => {
      if (message.type === 'audio_chunk') {
        if (!mutedRef.current) audio.play(message.data);
        return;
      }
      if (message.type === 'interrupted') {
        audio.flush();
      }
      if (message.type === 'ui_event') logAgentEvent(message);
      if (message.type === 'metrics') {
        log.info('agent', `replying (first audio after ${message.ttfa_ms} ms)`);
      }
      dispatch({ type: 'server', message });
    });
    const offStatus = backend.transport.onStatus(status =>
      dispatch({ type: 'status', status }),
    );
    backend.transport.connect();
    return () => {
      offMessage();
      offStatus();
      audio.stopMic();
      backend.transport.close();
    };
  }, [backend, audio]);

  // The screen also stops the mic whenever the line isn't open (even while
  // first connecting): only log "stopped" when it was actually listening.
  const micOn = useRef(false);
  // Lists already added, so a corrected list can't go in twice either.
  const stockedNotes = useRef(new Set<string>());
  // What a corrected list has added so far, so a retry after a failure doesn't add it twice.
  const partlyStocked = useRef(new Map<string, NoteStockedItem[]>());

  const actions = useMemo<SessionActions>(
    () => ({
      sendText: text => {
        log.info('chat', `you: "${text.slice(0, 120)}"`);
        dispatch({ type: 'user_text', text });
        backend.transport.sendText(text);
      },
      addReply: text => dispatch({ type: 'app_reply', text }),
      addUserMessage: text => {
        log.info('chat', `you (answered by the app): "${text.slice(0, 120)}"`);
        dispatch({ type: 'user_message', text });
      },
      askAgent: text => {
        log.info('chat', `app asks the agent: "${text.slice(0, 160)}"`);
        backend.transport.sendText(text);
      },
      addPhoto: (uri, text) =>
        dispatch({ type: 'user_photo', text, image: uri }),
      startMic: async () => {
        const started = await audio
          .startMic(chunk => backend.transport.sendAudio(chunk))
          .catch(error => {
            log.error('mic', 'could not start the mic', error);
            return false;
          });
        micOn.current = started;
        if (started) log.info('mic', 'listening');
        else log.warn('mic', 'mic did not start (no permission or no mic)');
        return started;
      },
      stopMic: () => {
        audio.stopMic();
        if (micOn.current) log.info('mic', 'stopped');
        micOn.current = false;
      },
      confirmDraft: async draftId => {
        try {
          const response = await backend.rest.confirmOrder(draftId);
          log.info(
            'orders',
            `order ${draftId} confirmed: ${response.orders.length} sent`,
          );
          dispatch({ type: 'order_confirmed', response });
          return response;
        } catch (error) {
          log.error('orders', `could not confirm order ${draftId}`, error);
          throw error;
        }
      },
      cancelDraft: async draftId => {
        try {
          const response = await backend.rest.cancelOrder(draftId);
          log.info('orders', `order ${draftId} cancelled`);
          dispatch({ type: 'draft_cancelled', draftId });
          return response;
        } catch (error) {
          log.error('orders', `could not cancel order ${draftId}`, error);
          throw error;
        }
      },
      stockNote: async noteId => {
        try {
          const response = await backend.rest.stockNote(noteId);
          log.info(
            'note',
            response.already_added
              ? `list ${noteId} was already in stock; nothing added`
              : `list ${noteId} added to stock: ${response.items.length} lines, ${response.skipped.length} skipped`,
          );
          stockedNotes.current.add(noteId);
          if (response.items.length > 0) dispatch({ type: 'stock_changed' });
          return response;
        } catch (error) {
          log.error('note', `could not add list ${noteId} to stock`, error);
          throw error;
        }
      },
      stockEditedNote: async (noteId, items) => {
        if (stockedNotes.current.has(noteId)) {
          log.info(
            'note',
            `list ${noteId} was already in stock; nothing added`,
          );
          return {
            note_id: noteId,
            already_added: true,
            items: [],
            skipped: [],
          };
        }
        try {
          const done = partlyStocked.current.get(noteId) ?? [];
          partlyStocked.current.set(noteId, done);
          const response = await stockEditedList(
            noteId,
            items,
            backend.rest,
            done,
          );
          stockedNotes.current.add(noteId);
          partlyStocked.current.delete(noteId);
          log.info(
            'note',
            `corrected list ${noteId} added to stock: ${response.items.length} items, ${response.skipped.length} skipped`,
          );
          if (response.items.length > 0) dispatch({ type: 'stock_changed' });
          return response;
        } catch (error) {
          log.error(
            'note',
            `could not add corrected list ${noteId} to stock`,
            error,
          );
          // Some items may be in already: refresh so the stock shows what's true.
          dispatch({ type: 'stock_changed' });
          throw error;
        }
      },
      runDemo: backend.runDemo,
    }),
    [backend, audio],
  );

  const value = useMemo(
    () => ({ state, actions, backend, audio, muted, setMuted }),
    [state, actions, backend, audio, muted, setMuted],
  );
  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

/** For providers that also work without a session (tests, mock-only screens). */
export function useOptionalSession(): SessionContextValue | null {
  return useContext(SessionContext);
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) {
    throw new Error('useSession must be used inside <SessionProvider>');
  }
  return value;
}

/** What the agent did, from its UI events: one line each. */
function logAgentEvent(message: UiEventMessage) {
  switch (message.event) {
    case 'ORDER_DRAFT_CREATED':
      log.info(
        'agent',
        `order draft ${message.payload.draft_id}: ₹${message.payload.total_inr}, waiting for "haan"`,
      );
      return;
    case 'ORDER_DISPATCHED':
      log.info(
        'agent',
        `order ${message.payload.draft_id} sent: ${message.payload.orders.length} order(s)`,
      );
      return;
    case 'STOCK_UPDATED': {
      const p = message.payload;
      const delta = `${p.qty_delta > 0 ? '+' : ''}${p.qty_delta}`;
      log.info(
        'agent',
        `stock updated: ${p.name} ${delta} ${p.unit} → ${p.current_qty} ${p.unit}`,
      );
      return;
    }
    case 'BILL_SCANNED':
      log.info('agent', 'bill scanned and added to stock');
      return;
  }
}
