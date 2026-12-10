/**
 * The [Parchi] console logs: every API call with its status and time, the
 * server's reason on failure, login steps without the password or token, and
 * the chat connection dropping, retrying and losing a message.
 */
import { createRestApi } from '../src/api/rest';
import { createWsTransport } from '../src/api/wsTransport';
import { createRemoteAuthService } from '../src/auth/remoteAuthService';
import type { KeyValueStore } from '../src/auth/localAuthService';
import { log } from '../src/log';

const API = 'https://parchi.example';
const info = console.info as jest.Mock;
let warn: jest.SpyInstance;
let error: jest.SpyInstance;

/** Every logged line (first argument of each console call), in order. */
const lines = (...spies: (jest.Mock | jest.SpyInstance)[]) =>
  spies.flatMap(spy => spy.mock.calls.map(call => String(call[0])));
/** Everything logged, details included, as one string. */
const everything = () =>
  [info, warn, error]
    .flatMap(spy => spy.mock.calls.flat())
    .map(v => (v instanceof Error ? v.message : JSON.stringify(v)))
    .join(' ');

beforeEach(() => {
  info.mockClear();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  error = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
});

const reply = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response);

test('log lines start with [Parchi] and the area; details are passed along', () => {
  const details = { sku: 'atta_5kg' };
  log.error('stock', 'could not save', details);
  expect(error).toHaveBeenCalledWith('[Parchi] stock: could not save', details);
  log.info('chat', 'connected');
  expect(info).toHaveBeenCalledWith('[Parchi] chat: connected');
});

describe('API calls', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test('a call that works: method, path after the shop, status and time', async () => {
    globalThis.fetch = jest.fn(async () =>
      reply(200, { items: [], total_count: 0 }),
    ) as unknown as typeof fetch;
    await createRestApi(API, 'shop_1').getInventory();
    expect(lines(info)).toEqual([
      expect.stringMatching(
        /^\[Parchi\] api: GET \/inventory → 200 \(\d+ ms\)$/,
      ),
    ]);
  });

  test('a call the server refuses: an error with its reason, never the photo', async () => {
    globalThis.fetch = jest.fn(async () =>
      reply(400, { detail: 'Bill OCR failed' }),
    ) as unknown as typeof fetch;
    await expect(
      createRestApi(API, 'shop_1').scanBill({
        base64: 'SECRETPHOTOBYTES',
        mimeType: 'image/jpeg',
      }),
    ).rejects.toThrow('400');
    expect(lines(error)).toEqual([
      expect.stringMatching(
        /^\[Parchi\] api: POST \/bills\/scan → 400 \(\d+ ms\): \{"detail":"Bill OCR failed"\}$/,
      ),
    ]);
    expect(everything()).not.toContain('SECRETPHOTOBYTES');
  });

  test('no answer at all: says which server could not be reached', async () => {
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    await expect(createRestApi(API, 'shop_1').listOrders()).rejects.toThrow();
    expect(lines(error)).toEqual([
      `[Parchi] api: GET /orders → no response from ${API} (Network request failed)`,
    ]);
  });
});

describe('login', () => {
  function store(): KeyValueStore {
    const data = new Map<string, string>();
    return {
      getItem: async k => data.get(k) ?? null,
      setItem: async (k, v) => {
        data.set(k, v);
      },
      removeItem: async k => {
        data.delete(k);
      },
    };
  }
  const session = {
    user: {
      uid: 'u_1',
      email: 'r@example.com',
      displayName: null,
      provider: 'password',
    },
    profile: { shop_name: 'Sharma Kirana' },
    shop_id: 'shop_sharma_ab12',
    access_token: 'TOKEN-SHOULD-NOT-SHOW',
  };

  test('a login logs the request and the shop, never the password or token', async () => {
    const fetch = jest.fn(async () => reply(200, session));
    const auth = createRemoteAuthService(API, {
      storage: store(),
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await auth.signIn('r@example.com', 'PASSWORD-SHOULD-NOT-SHOW');
    expect(lines(info)).toEqual([
      expect.stringMatching(/^\[Parchi\] auth: POST \/login → 200 \(\d+ ms\)$/),
      '[Parchi] auth: logged in (shop shop_sharma_ab12)',
    ]);
    expect(everything()).not.toMatch(
      /PASSWORD-SHOULD-NOT-SHOW|TOKEN-SHOULD-NOT-SHOW/,
    );
  });

  test('a wrong password is a warning with the reason shown to the user', async () => {
    const fetch = jest.fn(async () => reply(401, { detail: 'nope' }));
    const auth = createRemoteAuthService(API, {
      storage: store(),
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await auth.signIn('r@example.com', 'PASSWORD-SHOULD-NOT-SHOW');
    expect(lines(warn)).toEqual([
      expect.stringMatching(
        /^\[Parchi\] auth: POST \/login → 401 \(\d+ ms, auth\.error\.wrongCredentials\)$/,
      ),
      '[Parchi] auth: login failed (auth.error.wrongCredentials)',
    ]);
    expect(lines(error)).toEqual([]);
    expect(everything()).not.toContain('PASSWORD-SHOULD-NOT-SHOW');
  });
});

describe('chat connection', () => {
  class FakeSocket {
    static OPEN = 1;
    static all: FakeSocket[] = [];
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: ((e?: { code?: number; reason?: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    constructor(public url: string) {
      FakeSocket.all.push(this);
    }
    send() {}
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
  }
  const realWs = globalThis.WebSocket;
  beforeEach(() => {
    jest.useFakeTimers();
    FakeSocket.all = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
  });
  afterEach(() => {
    jest.useRealTimers();
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = realWs;
  });

  test('connect, drop, retry, reconnect, and a message lost while down', () => {
    const transport = createWsTransport('wss://parchi.example/ws/voice/shop_1');
    transport.connect();
    const first = FakeSocket.all[0];
    first.readyState = FakeSocket.OPEN;
    first.onopen?.();
    first.onmessage?.({ data: '{"type":"mystery","x":1}' });
    first.onmessage?.({ data: '{"type":"mystery","x":2}' }); // said once

    first.readyState = 3;
    first.onclose?.({ code: 1006 });
    transport.sendText('atta kitna hai');
    jest.advanceTimersByTime(1000);
    const second = FakeSocket.all[1];
    second.readyState = FakeSocket.OPEN;
    second.onopen?.();
    transport.close();

    expect(lines(info)).toEqual([
      '[Parchi] chat: connecting to wss://parchi.example/ws/voice/shop_1',
      '[Parchi] chat: connected',
      '[Parchi] chat: connecting to wss://parchi.example/ws/voice/shop_1',
      '[Parchi] chat: connected again (after 1 retries)',
      '[Parchi] chat: closed by the app',
    ]);
    expect(lines(warn)).toEqual([
      '[Parchi] chat: ignored a message the app doesn\'t understand (type "mystery")',
      '[Parchi] chat: connection dropped (code 1006), retrying in 1 s (attempt 1)',
      '[Parchi] chat: message not sent: not connected to the server',
    ]);
  });
});
