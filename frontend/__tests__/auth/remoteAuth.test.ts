/**
 * Accounts on the backend (/api/v1/auth/*) with a fake fetch: sign-up sends the
 * whole form and starts a session with the backend's shop_id, errors become
 * friendly messages, and a saved session is checked with /me on start.
 */
import type { KeyValueStore } from '../../src/auth/localAuthService';
import { createRemoteAuthService } from '../../src/auth/remoteAuthService';
import type { AuthUser, ShopProfile } from '../../src/auth/types';
import type { SignUpValues } from '../../src/auth/validation';

const API = 'https://parchi.example';

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async k => data.get(k) ?? null,
    setItem: async (k, v) => {
      data.set(k, v);
    },
    removeItem: async k => {
      data.delete(k);
    },
  };
}

const user: AuthUser = {
  uid: 'u_1',
  email: 'r@example.com',
  displayName: null,
  provider: 'password',
};

const profile: ShopProfile = {
  shopkeeper_name: 'Ramesh Sharma',
  shop_name: 'Sharma Kirana Store',
  phone: '9876543210',
  email: 'r@example.com',
  gst_no: null,
  preferred_language: 'hi',
  voice_rate: 1.0,
  city: 'Kolkata',
  shop_id: 'shop_sharma_ab12',
  auth_provider: 'password',
  onboarded: true,
  created_at: '2026-12-06T00:00:00Z',
};

const session = {
  ok: true,
  user,
  profile,
  shop_id: 'shop_sharma_ab12',
  access_token: 'tok_1',
  token_type: 'bearer',
};

type Reply = { status: number; body: unknown } | 'offline';

/** fetch that answers by "METHOD /path" and records each call. */
function fakeFetch(replies: Record<string, Reply>) {
  const calls: { key: string; init: RequestInit }[] = [];
  const fn = jest.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? 'GET'} ${url.replace(API, '')}`;
    calls.push({ key, init });
    const reply = replies[key];
    if (!reply || reply === 'offline')
      throw new TypeError('Network request failed');
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.body,
    } as Response;
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const values: SignUpValues = {
  shopkeeper_name: 'Ramesh Sharma',
  shop_name: 'Sharma Kirana Store',
  phone: '9876543210',
  email: 'r@example.com',
  password: 'secret12',
  gst_no: null,
  city: 'Kolkata',
  preferred_language: 'hi',
};

const firstUser = (service: ReturnType<typeof createRemoteAuthService>) =>
  new Promise<AuthUser | null>(resolve => {
    const off = service.onAuthChanged(u => {
      off();
      resolve(u);
    });
  });

test('sign-up sends the whole form and starts a session with the shop_id', async () => {
  const storage = memoryStore();
  const { fetch, calls } = fakeFetch({
    'POST /api/v1/auth/signup': { status: 201, body: session },
  });
  const service = createRemoteAuthService(API, { storage, fetch });

  const result = await service.signUpWithProfile!(values);
  expect(result).toEqual({ ok: true, user, profile });
  expect(JSON.parse(calls[0].init.body as string)).toEqual({
    ...values,
    voice_rate: 1.0,
    seed_starter_inventory: true,
  });
  expect(await service.getProfile('u_1')).toEqual(profile);
});

test('backend errors become friendly messages', async () => {
  const { fetch } = fakeFetch({
    'POST /api/v1/auth/signup': {
      status: 409,
      body: { detail: 'Email in use', messageKey: 'auth.error.emailInUse' },
    },
    'POST /api/v1/auth/login': { status: 401, body: { detail: 'Invalid' } },
  });
  const service = createRemoteAuthService(API, {
    storage: memoryStore(),
    fetch,
  });
  expect(await service.signUpWithProfile!(values)).toEqual({
    ok: false,
    messageKey: 'auth.error.emailInUse',
  });
  expect(await service.signIn('r@example.com', 'nope')).toEqual({
    ok: false,
    messageKey: 'auth.error.wrongCredentials',
  });

  const offline = createRemoteAuthService(API, {
    storage: memoryStore(),
    fetch: fakeFetch({}).fetch,
  });
  expect(await offline.signIn('r@example.com', 'secret12')).toEqual({
    ok: false,
    messageKey: 'auth.error.network',
  });
});

test('login is remembered; the next start checks it with /me', async () => {
  const storage = memoryStore();
  const first = createRemoteAuthService(API, {
    storage,
    fetch: fakeFetch({
      'POST /api/v1/auth/login': { status: 200, body: session },
    }).fetch,
  });
  const seen: (AuthUser | null)[] = [];
  first.onAuthChanged(u => seen.push(u));
  expect(await first.signIn(' r@example.com ', 'secret12')).toEqual({
    ok: true,
    user,
  });
  expect(seen.at(-1)).toEqual(user);

  const me = fakeFetch({
    'GET /api/v1/auth/me': { status: 200, body: session },
  });
  const restarted = createRemoteAuthService(API, { storage, fetch: me.fetch });
  expect(await firstUser(restarted)).toEqual(user);
  expect(me.calls[0].init.headers).toMatchObject({
    Authorization: 'Bearer tok_1',
  });
});

test('an expired token signs out; being offline keeps the saved session', async () => {
  const storage = memoryStore();
  await createRemoteAuthService(API, {
    storage,
    fetch: fakeFetch({
      'POST /api/v1/auth/login': { status: 200, body: session },
    }).fetch,
  }).signIn('r@example.com', 'secret12');

  const offline = createRemoteAuthService(API, {
    storage,
    fetch: fakeFetch({}).fetch,
  });
  expect(await firstUser(offline)).toEqual(user);

  const expired = createRemoteAuthService(API, {
    storage,
    fetch: fakeFetch({ 'GET /api/v1/auth/me': { status: 401, body: {} } })
      .fetch,
  });
  expect(await firstUser(expired)).toBeNull();
  expect(storage.data.size).toBe(0);
});

test('a session for an account the backend no longer has signs out', async () => {
  const storage = memoryStore();
  await createRemoteAuthService(API, {
    storage,
    fetch: fakeFetch({
      'POST /api/v1/auth/login': { status: 200, body: session },
    }).fetch,
  }).signIn('r@example.com', 'secret12');

  const gone = createRemoteAuthService(API, {
    storage,
    fetch: fakeFetch({
      'GET /api/v1/auth/me': {
        status: 404,
        body: { detail: 'User profile not found' },
      },
    }).fetch,
  });
  expect(await firstUser(gone)).toBeNull();
  expect(storage.data.size).toBe(0);
});

test('saving the profile PUTs the editable fields with the token', async () => {
  const storage = memoryStore();
  const { fetch, calls } = fakeFetch({
    'POST /api/v1/auth/login': { status: 200, body: session },
    'PUT /api/v1/auth/profile/u_1': {
      status: 200,
      body: { ...profile, preferred_language: 'bn' },
    },
  });
  const service = createRemoteAuthService(API, { storage, fetch });
  await service.signIn('r@example.com', 'secret12');
  await service.saveProfile('u_1', { ...profile, preferred_language: 'bn' });

  const put = calls[1];
  expect(put.init.headers).toMatchObject({ Authorization: 'Bearer tok_1' });
  expect(JSON.parse(put.init.body as string)).toEqual({
    shopkeeper_name: 'Ramesh Sharma',
    shop_name: 'Sharma Kirana Store',
    phone: '9876543210',
    gst_no: null,
    city: 'Kolkata',
    preferred_language: 'bn',
    voice_rate: 1.0,
  });
  expect((await service.getProfile('u_1'))?.preferred_language).toBe('bn');

  await service.signOut();
  expect(storage.data.size).toBe(0);
});
