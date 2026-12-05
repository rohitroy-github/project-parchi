/**
 * Accounts kept on the phone (demo decision, 5 Dec): no Firebase project needed.
 * Same AuthService interface as the planned Firebase version, so screens don't change.
 *
 * Passwords are never stored: only a random salt and SHA-256(salt + password).
 * Good enough for an on-device demo; real accounts move to Firebase (plan T23).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import type { AuthResult, AuthService, AuthUser, ShopProfile } from './types';

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface LocalAuthDeps {
  storage: KeyValueStore;
  hash(text: string): Promise<string>;
  newId(): string;
  newSalt(): string;
}

interface StoredAccount {
  uid: string;
  email: string;
  salt: string;
  hash: string;
}

const KEY = {
  accounts: 'parchi.auth.accounts',
  session: 'parchi.auth.session',
  profile: (uid: string) => `parchi.profile.${uid}`,
};

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

export const defaultLocalAuthDeps: LocalAuthDeps = {
  storage: AsyncStorage,
  hash: text =>
    Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text),
  newId: () => Crypto.randomUUID(),
  newSalt: () => toHex(Crypto.getRandomBytes(16)),
};

const userOf = (account: StoredAccount): AuthUser => ({
  uid: account.uid,
  email: account.email,
  displayName: null,
  provider: 'password',
});

export function createLocalAuthService(
  deps: LocalAuthDeps = defaultLocalAuthDeps,
): AuthService {
  const { storage } = deps;
  const listeners = new Set<(user: AuthUser | null) => void>();

  async function readAccounts(): Promise<Record<string, StoredAccount>> {
    const raw = await storage.getItem(KEY.accounts);
    return raw ? (JSON.parse(raw) as Record<string, StoredAccount>) : {};
  }

  async function currentUser(): Promise<AuthUser | null> {
    const uid = await storage.getItem(KEY.session);
    if (!uid) return null;
    const account = Object.values(await readAccounts()).find(
      a => a.uid === uid,
    );
    return account ? userOf(account) : null;
  }

  function notify(user: AuthUser | null) {
    listeners.forEach(cb => cb(user));
  }

  async function startSession(account: StoredAccount): Promise<AuthResult> {
    await storage.setItem(KEY.session, account.uid);
    const user = userOf(account);
    notify(user);
    return { ok: true, user };
  }

  /** Storage or crypto failures become the generic message, never a crash. */
  async function guarded(run: () => Promise<AuthResult>): Promise<AuthResult> {
    try {
      return await run();
    } catch {
      return { ok: false, messageKey: 'auth.error.generic' };
    }
  }

  return {
    onAuthChanged(cb) {
      listeners.add(cb);
      let active = true;
      currentUser()
        .catch(() => null)
        .then(user => {
          if (active) cb(user);
        });
      return () => {
        active = false;
        listeners.delete(cb);
      };
    },

    signUp: (email, password) =>
      guarded(async () => {
        const key = email.trim().toLowerCase();
        const accounts = await readAccounts();
        if (accounts[key]) {
          return { ok: false, messageKey: 'auth.error.emailInUse' };
        }
        const salt = deps.newSalt();
        const account: StoredAccount = {
          uid: deps.newId(),
          email: key,
          salt,
          hash: await deps.hash(salt + password),
        };
        await storage.setItem(
          KEY.accounts,
          JSON.stringify({ ...accounts, [key]: account }),
        );
        return startSession(account);
      }),

    signIn: (email, password) =>
      guarded(async () => {
        const account = (await readAccounts())[email.trim().toLowerCase()];
        // Same message whether the email or the password is wrong (SPEC A6).
        if (
          !account ||
          (await deps.hash(account.salt + password)) !== account.hash
        ) {
          return { ok: false, messageKey: 'auth.error.wrongCredentials' };
        }
        return startSession(account);
      }),

    // Google needs Firebase; the local demo hides the button.
    signInWithGoogle: async () => ({
      ok: false,
      messageKey: 'auth.error.generic',
    }),

    async signOut() {
      await storage.removeItem(KEY.session);
      notify(null);
    },

    async getProfile(uid) {
      const raw = await storage.getItem(KEY.profile(uid));
      return raw ? (JSON.parse(raw) as ShopProfile) : null;
    },

    async saveProfile(uid, profile) {
      await storage.setItem(KEY.profile(uid), JSON.stringify(profile));
    },
  };
}
