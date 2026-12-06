/**
 * The app against a live-mode backend, with fakes only at the edges
 * (in-memory accounts, a scripted WebSocket transport, fake mic/speaker):
 * mic streams PCM chunks, Gemini's audio is played (not phone TTS), barge-in
 * flushes playback, and the Maal page shows backend stock and refetches it.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import App from '../App';
import type { AudioIO } from '../src/audio/audio';
import {
  createEmitter,
  type Backend,
  type ConnectionStatus,
} from '../src/api/transport';
import type { ServerMessage, SKU } from '../src/api/protocol';
import { reconnectDelayMs, createWsTransport } from '../src/api/wsTransport';
import {
  base64ToBytes,
  bytesToBase64,
  floatToPcm16Base64,
  pcm16Base64ToFloat,
  resample,
} from '../src/audio/pcm';
import {
  createLocalAuthService,
  type KeyValueStore,
} from '../src/auth/localAuthService';
import { setLanguage } from '../src/i18n';
import { inventoryFromSkus } from '../src/state/shop';

jest.useFakeTimers();

// ---------- pcm ----------

test('base64 matches the standard encoding both ways', () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253]);
  const encoded = bytesToBase64(bytes);
  expect(encoded).toBe('AAEC+vv8/Q==');
  expect(Array.from(base64ToBytes(encoded))).toEqual(Array.from(bytes));
  expect(bytesToBase64(new Uint8Array([77]))).toBe('TQ==');
  expect(bytesToBase64(new Uint8Array([77, 97]))).toBe('TWE=');
});

test('PCM16 round trip keeps the samples and little-endian layout', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const encoded = floatToPcm16Base64(samples);
  const bytes = base64ToBytes(encoded);
  expect(bytes.length).toBe(10);
  expect([bytes[6], bytes[7]]).toEqual([0xff, 0x7f]); // +1 → 32767 LE
  expect([bytes[8], bytes[9]]).toEqual([0x00, 0x80]); // -1 → -32768 LE
  const back = pcm16Base64ToFloat(encoded);
  back.forEach((v, i) => expect(v).toBeCloseTo(samples[i], 3));
});

test('resample 48 kHz → 16 kHz keeps a third of the samples', () => {
  const input = new Float32Array(4800).map((_, i) => Math.sin(i / 10));
  expect(resample(input, 48000, 16000).length).toBe(1600);
  expect(resample(input, 16000, 16000)).toBe(input);
});

// ---------- WebSocket reconnect ----------

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  serverOpen() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  serverDrop() {
    this.readyState = 3;
    this.onclose?.();
  }
}

test('the transport reconnects after a drop, and stops after close()', () => {
  const realWs = globalThis.WebSocket;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
  FakeSocket.all = [];
  try {
    const transport = createWsTransport('ws://test/ws/voice/shop_demo_01');
    const statuses: ConnectionStatus[] = [];
    transport.onStatus(s => statuses.push(s));

    transport.connect();
    FakeSocket.all[0].serverOpen();
    transport.sendAudio('AAAA');
    expect(JSON.parse(FakeSocket.all[0].sent[0])).toEqual({
      type: 'audio_chunk',
      data: 'AAAA',
    });

    FakeSocket.all[0].serverDrop();
    expect(statuses).toEqual(['connecting', 'open', 'closed']);
    jest.advanceTimersByTime(reconnectDelayMs(1));
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].serverOpen();
    expect(statuses.at(-1)).toBe('open');

    transport.close();
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(2);
  } finally {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = realWs;
  }
});

test('reconnect waits grow and cap at 10 s', () => {
  expect([1, 2, 3, 4, 5, 6].map(reconnectDelayMs)).toEqual([
    1000, 2000, 4000, 8000, 10000, 10000,
  ]);
});

// ---------- the app in live mode ----------

const sku = (id: string, name: string, qty: number, low: number): SKU => ({
  sku_id: id,
  name,
  aliases: [],
  unit: 'L',
  pack_size: 1,
  current_qty: qty,
  reorder_threshold: low,
  avg_daily_burn: 1,
  days_left: qty,
  last_cost_price: 140,
  last_supplier_id: 'gupta',
  last_supplier_name: 'Gupta Traders',
  updated_at: '2026-12-06T00:00:00Z',
});

function fakeLiveBackend(stock: { items: SKU[] }) {
  const messages = createEmitter<ServerMessage>();
  const status = createEmitter<ConnectionStatus>();
  const sentAudio: string[] = [];
  const sentText: string[] = [];
  const getInventory = jest.fn(async () => ({
    shop_id: 'shop_demo_01',
    items: stock.items,
    total_count: stock.items.length,
  }));
  const backend: Backend = {
    mode: 'live',
    transport: {
      connect: () => setTimeout(() => status.emit('open'), 0),
      close: () => {},
      sendAudio: data => void sentAudio.push(data),
      sendText: text => void sentText.push(text),
      onMessage: messages.on,
      onStatus: status.on,
    },
    rest: {
      health: async () => ({
        status: 'ok',
        live_model: 'live',
        specialist_model: 'flash',
        local_dev: true,
      }),
      getAlerts: async () => ({
        shop_id: 'shop_demo_01',
        festival_banner: null,
        alerts: [],
      }),
      getInventory,
      confirmOrder: async () => {
        throw new Error('not used');
      },
      cancelOrder: async () => {
        throw new Error('not used');
      },
    },
  };
  return {
    backend,
    sentAudio,
    sentText,
    getInventory,
    server: (m: ServerMessage) => act(async () => messages.emit(m)),
  };
}

function fakeAudio() {
  let onChunk: ((c: string) => void) | null = null;
  const audio: AudioIO & {
    played: string[];
    flushes: number;
    micOpen: () => boolean;
    speak: (chunk: string) => void;
  } = {
    available: true,
    played: [],
    flushes: 0,
    micOpen: () => onChunk !== null,
    speak: chunk => onChunk?.(chunk),
    startMic: async cb => {
      onChunk = cb;
      return true;
    },
    stopMic: () => {
      onChunk = null;
    },
    play: chunk => void audio.played.push(chunk),
    flush: () => {
      audio.flushes += 1;
    },
  };
  return audio;
}

function memoryAuth() {
  const data = new Map<string, string>();
  const storage: KeyValueStore = {
    getItem: async k => data.get(k) ?? null,
    setItem: async (k, v) => {
      data.set(k, v);
    },
    removeItem: async k => {
      data.delete(k);
    },
  };
  return createLocalAuthService({
    storage,
    hash: async t => `x${t}`,
    newId: () => 'uid_1',
    newSalt: () => 'salt',
  });
}

const flush = () =>
  act(async () => {
    jest.runAllTimers();
  });

async function signUp() {
  const hinglish = screen.queryByTestId('language-hinglish'); // fresh open asks first
  if (hinglish) await fireEvent.press(hinglish);
  await fireEvent.press(screen.getByRole('link', { name: 'Sign up karein' }));
  await fireEvent.changeText(screen.getByTestId('signup-email'), 'r@example.com');
  await fireEvent.changeText(screen.getByTestId('signup-shopkeeper_name'), 'Ramesh Sharma');
  await fireEvent.changeText(screen.getByTestId('signup-shop_name'), 'Sharma Kirana Store');
  await fireEvent.changeText(screen.getByTestId('signup-phone'), '+91 98765 43210');
  await fireEvent.changeText(screen.getByTestId('signup-password'), 'secret12');
  await fireEvent.changeText(screen.getByTestId('signup-city'), 'Kolkata');
  await fireEvent.press(screen.getByRole('button', { name: 'Account banao' }));
  await flush();
}

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

test('live voice: mic streams PCM, Gemini audio plays, barge-in flushes, no phone TTS', async () => {
  const live = fakeLiveBackend({ items: [] });
  const audio = fakeAudio();
  const spoken: string[] = [];
  await render(
    <App
      authService={memoryAuth()}
      backend={live.backend}
      audio={audio}
      speaker={{ speak: t => void spoken.push(t), stop: () => {} }}
    />,
  );
  await flush();
  await signUp();
  expect(screen.getByText('Namaste, Ramesh ji')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('mic-button'));
  await flush();
  expect(audio.micOpen()).toBe(true);
  expect(screen.getByText('Sun raha hoon…')).toBeTruthy();
  audio.speak('UENNMTZr');
  expect(live.sentAudio).toEqual(['UENNMTZr']);

  await live.server({
    type: 'transcript',
    role: 'user',
    text: 'Mustard oil kitna bacha hai?',
    is_final: true,
  });
  await live.server({ type: 'audio_chunk', data: 'AAAA' });
  await live.server({
    type: 'transcript',
    role: 'assistant',
    text: 'Mustard oil 5 litre bacha hai.',
    is_final: true,
  });
  expect(screen.getByText('Mustard oil kitna bacha hai?')).toBeTruthy();
  expect(screen.getByText('Mustard oil 5 litre bacha hai.')).toBeTruthy();
  expect(audio.played).toEqual(['AAAA']);
  expect(spoken).toEqual([]); // Gemini's voice, not the phone's

  const before = audio.flushes;
  await live.server({ type: 'interrupted' });
  expect(audio.flushes).toBe(before + 1);

  // Tap again: mic closes.
  await fireEvent.press(screen.getByTestId('mic-button'));
  expect(audio.micOpen()).toBe(false);
});

test('live voice: Maal page shows backend stock and refetches after STOCK_UPDATED', async () => {
  const stock = { items: [sku('mustard_oil_1l', 'Fortune Mustard Oil 1L', 5, 10)] };
  const live = fakeLiveBackend(stock);
  await render(
    <App
      authService={memoryAuth()}
      backend={live.backend}
      audio={fakeAudio()}
      speaker={{ speak: () => {}, stop: () => {} }}
    />,
  );
  await flush();
  await signUp();

  await fireEvent.press(screen.getByTestId('open-menu'));
  await fireEvent.press(screen.getByRole('button', { name: /Inventory/ }));
  await flush();
  expect(screen.getByText('Fortune Mustard Oil 1L')).toBeTruthy();
  expect(screen.getByTestId('inventory-qty-mustard_oil_1l')).toHaveTextContent('5');
  expect(screen.queryByText('Chawal / Rice')).toBeNull(); // no sample data in live mode

  stock.items = [sku('mustard_oil_1l', 'Fortune Mustard Oil 1L', 17, 10)];
  await live.server({
    type: 'ui_event',
    event: 'STOCK_UPDATED',
    payload: {
      updated: true,
      sku_id: 'mustard_oil_1l',
      name: 'Fortune Mustard Oil 1L',
      qty_delta: 12,
      current_qty: 17,
      unit: 'L',
      days_left: 17,
      reason: 'restock',
    },
  });
  await flush();
  expect(live.getInventory).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('inventory-qty-mustard_oil_1l')).toHaveTextContent('17');
});

test('backend SKUs map onto Maal page rows', () => {
  expect(inventoryFromSkus([sku('tel', 'Tel', 7, 10)])).toEqual([
    { id: 'tel', name: 'Tel', qty: 7, unit: 'L', lowAt: 10 },
  ]);
});

test('web points a local-network backend at the page host; public backends stay', () => {
  const { resolveBackendUrl } = require('../src/config') as typeof import('../src/config');
  expect(resolveBackendUrl('http://192.168.1.9:8090/', 'localhost')).toBe('http://localhost:8090');
  expect(resolveBackendUrl('http://192.168.1.9:8090', '192.168.1.23')).toBe('http://192.168.1.23:8090');
  expect(resolveBackendUrl('http://10.0.0.5:8090', 'localhost')).toBe('http://localhost:8090');
  expect(resolveBackendUrl('https://parchi-xyz.a.run.app', 'localhost')).toBe(
    'https://parchi-xyz.a.run.app',
  );
  expect(resolveBackendUrl('http://192.168.1.9:8090', undefined)).toBe('http://192.168.1.9:8090'); // phone
  expect(resolveBackendUrl('', 'localhost')).toBe(''); // mock
});
