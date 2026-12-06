import {
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from './protocol';
import {
  createEmitter,
  type ConnectionStatus,
  type VoiceTransport,
} from './transport';

/** Wait before reconnect attempt n (1-based): 1 s, 2 s, 4 s … capped at 10 s. */
export const reconnectDelayMs = (attempt: number) =>
  Math.min(10_000, 1000 * 2 ** (attempt - 1));

/**
 * Real WebSocket transport for `${WS_URL}/ws/voice/${SHOP_ID}`.
 * Reconnects by itself after a drop (server restart, Wi-Fi blip) until close().
 */
export function createWsTransport(url: string): VoiceTransport {
  let socket: WebSocket | null = null;
  let wanted = false;
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const messages = createEmitter<ServerMessage>();
  const status = createEmitter<ConnectionStatus>();

  const send = (message: ClientMessage) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };

  const open = () => {
    status.emit('connecting');
    const ws = new WebSocket(url);
    socket = ws;
    ws.onopen = () => {
      attempts = 0;
      status.emit('open');
    };
    ws.onmessage = event => {
      const message =
        typeof event.data === 'string' ? parseServerMessage(event.data) : null;
      if (message) {
        messages.emit(message);
      }
    };
    ws.onerror = () => status.emit('error');
    ws.onclose = () => {
      if (socket !== ws) return; // an old socket closing after close()/reconnect
      socket = null;
      status.emit('closed');
      if (wanted) {
        attempts += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (wanted && !socket) open();
        }, reconnectDelayMs(attempts));
      }
    };
  };

  return {
    connect() {
      wanted = true;
      if (socket || retryTimer) {
        return;
      }
      open();
    },
    close() {
      wanted = false;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const ws = socket;
      socket = null;
      if (ws) {
        ws.close();
        status.emit('closed');
      }
    },
    sendAudio: data => send({ type: 'audio_chunk', data }),
    sendText: text => send({ type: 'text_input', text }),
    onMessage: messages.on,
    onStatus: status.on,
  };
}
