/**
 * Accounts on the Parchi backend (/api/v1/auth/*), used whenever a backend URL
 * is configured. Same AuthService interface as the on-phone demo accounts, so
 * the screens don't change.
 *
 * Sign-up sends the whole form at once: the backend creates the account, the
 * shop (with its own shop_id and starter stock) and the profile together.
 * The session (access token + user + profile) is kept on the phone, checked
 * with GET /auth/me on start, and still opens the app offline.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { log, reasonOf } from '../log';
import { AUTH_ERROR_KEYS, GENERIC_AUTH_ERROR } from './errors';
import type { KeyValueStore } from './localAuthService';
import type { AuthErrorKey, AuthService, AuthUser, ShopProfile } from './types';

export interface RemoteAuthDeps {
  storage: KeyValueStore;
  fetch: typeof fetch;
}

interface StoredSession {
  token: string;
  user: AuthUser;
  profile: ShopProfile;
}

interface SessionResponse {
  user: AuthUser;
  profile: ShopProfile;
  shop_id: string;
  access_token: string;
}

const SESSION_KEY = 'parchi.remote.session.v1';

/** A failed request, carrying the friendly message to show. */
class AuthRequestError extends Error {
  constructor(readonly status: number, readonly messageKey: AuthErrorKey) {
    super(`auth request failed: ${status}`);
  }
}

const BY_STATUS: Record<number, AuthErrorKey> = {
  401: 'auth.error.wrongCredentials',
  409: 'auth.error.emailInUse',
  429: 'auth.error.tooManyRequests',
};

function errorKeyOf(status: number, body: unknown): AuthErrorKey {
  const key = (body as { messageKey?: unknown } | null)?.messageKey;
  if (AUTH_ERROR_KEYS.includes(key as AuthErrorKey)) return key as AuthErrorKey;
  return BY_STATUS[status] ?? GENERIC_AUTH_ERROR;
}

const userOf = (user: AuthUser): AuthUser => ({
  uid: user.uid,
  email: user.email ?? null,
  displayName: user.displayName ?? null,
  provider: user.provider ?? 'password',
});

export function createRemoteAuthService(
  apiUrl: string,
  deps: RemoteAuthDeps = {
    storage: AsyncStorage,
    fetch: (...a) => fetch(...a),
  },
): AuthService {
  const { storage } = deps;
  const auth = `${apiUrl.replace(/\/+$/, '')}/api/v1/auth`;
  const listeners = new Set<(user: AuthUser | null) => void>();

  const notify = (user: AuthUser | null) => listeners.forEach(cb => cb(user));

  async function readSession(): Promise<StoredSession | null> {
    const raw = await storage.getItem(SESSION_KEY).catch(() => null);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredSession;
    } catch {
      return null;
    }
  }

  const writeSession = (session: StoredSession) =>
    storage.setItem(SESSION_KEY, JSON.stringify(session));

  /**
   * JSON request; a network failure becomes `auth.error.network`. Logged as
   * "POST /login → 401 (auth.error.wrongCredentials)": never the body, which
   * holds the password, nor the token.
   */
  async function call<T>(
    path: string,
    init: RequestInit & { token?: string } = {},
  ): Promise<T> {
    const { token, ...rest } = init;
    const shown = path.startsWith('/profile/') ? '/profile/…' : path;
    const request = `${rest.method ?? 'GET'} ${shown}`;
    const started = Date.now();
    let response: Response;
    try {
      response = await deps.fetch(`${auth}${path}`, {
        ...rest,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
    } catch (error) {
      log.error(
        'auth',
        `${request} → no response from ${auth} (${reasonOf(error)})`,
      );
      throw new AuthRequestError(0, 'auth.error.network');
    }
    const took = `${Date.now() - started} ms`;
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const key = errorKeyOf(response.status, body);
      // A wrong password is the user's slip; a 5xx is the server's.
      (response.status >= 500 ? log.error : log.warn)(
        'auth',
        `${request} → ${response.status} (${took}, ${key})`,
      );
      throw new AuthRequestError(response.status, key);
    }
    log.info('auth', `${request} → ${response.status} (${took})`);
    return body as T;
  }

  async function startSession(
    response: SessionResponse,
  ): Promise<{ user: AuthUser; profile: ShopProfile }> {
    const user = userOf(response.user);
    const profile = { ...response.profile, shop_id: response.shop_id };
    await writeSession({ token: response.access_token, user, profile });
    return { user, profile };
  }

  const failed = (error: unknown): { ok: false; messageKey: AuthErrorKey } => ({
    ok: false,
    messageKey:
      error instanceof AuthRequestError ? error.messageKey : GENERIC_AUTH_ERROR,
  });

  return {
    onAuthChanged(cb) {
      listeners.add(cb);
      let active = true;
      (async (): Promise<AuthUser | null> => {
        const session = await readSession();
        if (!session) return null;
        try {
          const fresh = await call<SessionResponse>('/me', {
            token: session.token,
          });
          await writeSession({
            token: session.token,
            user: userOf(fresh.user),
            profile: { ...fresh.profile, shop_id: fresh.shop_id },
          });
          log.info('auth', `still logged in (shop ${fresh.shop_id})`);
          return userOf(fresh.user);
        } catch (error) {
          // Token no longer valid (401) or account gone (404) → signed out.
          // Offline or a server hiccup → keep the saved session.
          if (
            error instanceof AuthRequestError &&
            (error.status === 401 || error.status === 404)
          ) {
            log.warn(
              'auth',
              `saved login is no longer valid (${error.status}), logged out`,
            );
            await storage.removeItem(SESSION_KEY).catch(() => {});
            return null;
          }
          log.warn(
            'auth',
            `couldn't check the saved login (${reasonOf(error)}); keeping it`,
          );
          return session.user;
        }
      })()
        .catch(() => null)
        .then(user => {
          if (active) cb(user);
        });
      return () => {
        active = false;
        listeners.delete(cb);
      };
    },

    // The backend needs the shop details in the same request: see signUpWithProfile.
    signUp: async () => ({ ok: false, messageKey: GENERIC_AUTH_ERROR }),

    async signUpWithProfile(values) {
      try {
        const response = await call<SessionResponse>('/signup', {
          method: 'POST',
          body: JSON.stringify({
            shopkeeper_name: values.shopkeeper_name,
            shop_name: values.shop_name,
            phone: values.phone,
            email: values.email,
            password: values.password,
            gst_no: values.gst_no,
            city: values.city,
            preferred_language: values.preferred_language,
            voice_rate: 1.0,
            seed_starter_inventory: true,
          }),
        });
        const { user, profile } = await startSession(response);
        log.info('auth', `signed up: new shop ${response.shop_id}`);
        notify(user);
        return { ok: true, user, profile };
      } catch (error) {
        log.warn('auth', `sign-up failed (${failed(error).messageKey})`);
        return { ok: false, messageKey: failed(error).messageKey };
      }
    },

    async signIn(email, password) {
      try {
        const response = await call<SessionResponse>('/login', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim(), password }),
        });
        const { user } = await startSession(response);
        log.info('auth', `logged in (shop ${response.shop_id})`);
        notify(user);
        return { ok: true, user };
      } catch (error) {
        log.warn('auth', `login failed (${failed(error).messageKey})`);
        return failed(error);
      }
    },

    // Google sign-in isn't on the backend yet; the button stays hidden.
    signInWithGoogle: async () => ({
      ok: false,
      messageKey: GENERIC_AUTH_ERROR,
    }),

    async signOut() {
      await storage.removeItem(SESSION_KEY).catch(() => {});
      log.info('auth', 'logged out');
      notify(null);
    },

    async getProfile(uid) {
      const session = await readSession();
      // Login, sign-up and /me all just saved the latest profile.
      if (session?.user.uid === uid) return session.profile;
      try {
        return await call<ShopProfile>(`/profile/${encodeURIComponent(uid)}`);
      } catch (error) {
        if (error instanceof AuthRequestError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },

    async saveProfile(uid, profile) {
      const session = await readSession();
      const saved = await call<ShopProfile>(
        `/profile/${encodeURIComponent(uid)}`,
        {
          method: 'PUT',
          token: session?.token,
          body: JSON.stringify({
            shopkeeper_name: profile.shopkeeper_name,
            shop_name: profile.shop_name,
            phone: profile.phone,
            gst_no: profile.gst_no,
            city: profile.city,
            preferred_language: profile.preferred_language,
            voice_rate: profile.voice_rate,
          }),
        },
      );
      if (session?.user.uid === uid) {
        await writeSession({ ...session, profile: { ...profile, ...saved } });
      }
    },
  };
}
