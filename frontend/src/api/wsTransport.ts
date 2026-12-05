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

/** Real WebSocket transport for `${WS_URL}/ws/voice/${SHOP_ID}`. */
export function createWsTransport(url: string): VoiceTransport {
  let socket: WebSocket | null = null;
  const messages = createEmitter<ServerMessage>();
  const status = createEmitter<ConnectionStatus>();

  const send = (message: ClientMessage) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };

  return {
    connect() {
      if (socket) {
        return;
      }
      status.emit('connecting');
      const ws = new WebSocket(url);
      socket = ws;
      ws.onopen = () => status.emit('open');
      ws.onmessage = event => {
        const message =
          typeof event.data === 'string'
            ? parseServerMessage(event.data)
            : null;
        if (message) {
          messages.emit(message);
        }
      };
      ws.onerror = () => status.emit('error');
      ws.onclose = () => {
        if (socket === ws) {
          socket = null;
        }
        status.emit('closed');
      };
    },
    close() {
      socket?.close();
      socket = null;
    },
    sendAudio: data => send({ type: 'audio_chunk', data }),
    sendText: text => send({ type: 'text_input', text }),
    onMessage: messages.on,
    onStatus: status.on,
  };
}
