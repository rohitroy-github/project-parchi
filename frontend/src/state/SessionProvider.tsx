import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  type ReactNode,
} from 'react';
import { createBackend, type Backend } from '../api';
import type {
  NoteStockResponse,
  BillScanResponse,
  OrderCancelResponse,
  OrderConfirmResponse,
} from '../api/protocol';
import { createNoopAudio, type AudioIO } from '../audio/audio';
import { createLiveAudio } from '../audio/liveAudio';
import { config } from '../config';
import {
  initialSessionState,
  sessionReducer,
  type SessionState,
} from './session';

export interface SessionActions {
  sendText(text: string): void;
  /** Show a reply the app wrote itself (not the agent) in the conversation. */
  addReply(text: string): void;
  startMic(): Promise<boolean>;
  stopMic(): void;
  confirmDraft(draftId: string): Promise<OrderConfirmResponse>;
  cancelDraft(draftId: string): Promise<OrderCancelResponse>;
  /** Add a read handwritten list to stock (once), then refresh the stock. */
  stockNote(noteId: string): Promise<NoteStockResponse>;
  /** Scan a supplier bill (the backend adds it to stock), then refresh the stock. */
  scanBill(photo: {
    base64: string;
    mimeType: string;
  }): Promise<BillScanResponse>;
  runDemo?: () => void;
}

interface SessionContextValue {
  state: SessionState;
  actions: SessionActions;
  backend: Backend;
  audio: AudioIO;
}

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

  useEffect(() => {
    const offMessage = backend.transport.onMessage(message => {
      if (message.type === 'audio_chunk') {
        audio.play(message.data);
        return;
      }
      if (message.type === 'interrupted') {
        audio.flush();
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

  const actions = useMemo<SessionActions>(
    () => ({
      sendText: text => {
        dispatch({ type: 'user_text', text });
        backend.transport.sendText(text);
      },
      addReply: text => dispatch({ type: 'app_reply', text }),
      startMic: () =>
        audio.startMic(chunk => backend.transport.sendAudio(chunk)),
      stopMic: () => audio.stopMic(),
      confirmDraft: async draftId => {
        const response = await backend.rest.confirmOrder(draftId);
        dispatch({ type: 'order_confirmed', response });
        return response;
      },
      cancelDraft: async draftId => {
        const response = await backend.rest.cancelOrder(draftId);
        dispatch({ type: 'draft_cancelled', draftId });
        return response;
      },
      stockNote: async noteId => {
        const response = await backend.rest.stockNote(noteId);
        if (response.items.length > 0) dispatch({ type: 'stock_changed' });
        return response;
      },
      scanBill: async photo => {
        const response = await backend.rest.scanBill(photo);
        if (response.updated_skus.length > 0)
          dispatch({ type: 'stock_changed' });
        return response;
      },
      runDemo: backend.runDemo,
    }),
    [backend, audio],
  );

  const value = useMemo(
    () => ({ state, actions, backend, audio }),
    [state, actions, backend, audio],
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
