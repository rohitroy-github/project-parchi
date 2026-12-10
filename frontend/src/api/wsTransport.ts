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
import { log } from '../log';

/** What a frame says it is, for "ignored a message" logs (never its data). */
function frameType(data: unknown): string {
  if (typeof data !== 'string') return 'binary frame';
  const type = /"type"\s*:\s*"([^"]{1,40})"/.exec(data)?.[1];
  return type ? `type "${type}"` : 'not JSON';
}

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
  const ignored = new Set<string>();
  let droppedAudio = false;

  const send = (message: ClientMessage) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
      if (message.type === 'audio_chunk') droppedAudio = false;
      return;
    }
    // Typed text is lost if the line is down: say so every time. Audio comes
    // many times a second, so say it once per outage.
    if (message.type === 'text_input') {
      log.warn('chat', 'message not sent: not connected to the server');
    } else if (!droppedAudio) {
      droppedAudio = true;
      log.warn('chat', 'mic audio not sent: not connected to the server');
    }
  };

  const open = () => {
    status.emit('connecting');
    log.info('chat', `connecting to ${url}`);
    const ws = new WebSocket(url);
    socket = ws;
    ws.onopen = () => {
      log.info(
        'chat',
        attempts > 0
          ? `connected again (after ${attempts} retries)`
          : 'connected',
      );
      attempts = 0;
      status.emit('open');
    };
    ws.onmessage = event => {
      const message =
        typeof event.data === 'string' ? parseServerMessage(event.data) : null;
      if (message) {
        messages.emit(message);
        return;
      }
      const kind = frameType(event.data);
      if (!ignored.has(kind)) {
        ignored.add(kind);
        log.warn(
          'chat',
          `ignored a message the app doesn't understand (${kind})`,
        );
      }
    };
    ws.onerror = () => {
      log.warn('chat', 'connection error');
      status.emit('error');
    };
    ws.onclose = (event?: { code?: number; reason?: string }) => {
      if (socket !== ws) return; // an old socket closing after close()/reconnect
      socket = null;
      status.emit('closed');
      const why = `code ${event?.code ?? '?'}${
        event?.reason ? `, ${event.reason}` : ''
      }`;
      if (wanted) {
        attempts += 1;
        const delay = reconnectDelayMs(attempts);
        log.warn(
          'chat',
          `connection dropped (${why}), retrying in ${
            delay / 1000
          } s (attempt ${attempts})`,
        );
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (wanted && !socket) open();
        }, delay);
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
        log.info('chat', 'closed by the app');
      }
    },
    sendAudio: data => send({ type: 'audio_chunk', data }),
    sendText: text => send({ type: 'text_input', text }),
    onMessage: messages.on,
    onStatus: status.on,
  };
}
