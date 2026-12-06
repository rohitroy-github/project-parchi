/**
 * Auth and profile types (SPEC §11.1, §11.2). Screens only ever see these —
 * never Firebase objects or raw Firebase error codes.
 */
import type hinglish from '../i18n/hinglish.json';
import type { AppLanguage } from '../i18n/languages';
import type { SignUpValues } from './validation';

export type { AppLanguage };

type KeysOf<T> = Extract<keyof T, string>;
type AuthErrorName = KeysOf<(typeof hinglish)['auth']['error']>;
type ValidationName = KeysOf<(typeof hinglish)['validation']>;

/** i18n key for a friendly auth error (SPEC A6). */
export type AuthErrorKey = `auth.error.${AuthErrorName}`;

/** i18n key for a field error (SPEC §5.0 rules). */
export type ValidationKey = `validation.${ValidationName}`;

export type AuthProvider = 'password' | 'google';

export interface AuthUser {
  uid: string;
  email: string | null;
  /** From Google; used to prefill Complete profile. */
  displayName: string | null;
  provider: AuthProvider;
}

export type AuthResult =
  | { ok: true; user: AuthUser }
  | { ok: false; messageKey: AuthErrorKey };

/** Sign-up that also creates the shop profile in the same step. */
export type SignUpResult =
  | { ok: true; user: AuthUser; profile: ShopProfile }
  | { ok: false; messageKey: AuthErrorKey };

export type VoiceRate = 0.8 | 1.0 | 1.2;

/** Firestore `users/{uid}`. */
export interface ShopProfile {
  shopkeeper_name: string;
  shop_name: string;
  /** Normalised to 10 digits. */
  phone: string;
  email: string;
  gst_no: string | null;
  preferred_language: AppLanguage;
  voice_rate: VoiceRate;
  city: string;
  /** Backend shop key; 'shop_demo_01' for the prototype (SPEC §20). */
  shop_id: string;
  auth_provider: AuthProvider;
  onboarded: boolean;
  /** ISO timestamp. */
  created_at: string;
}

export interface AuthService {
  /** Calls back now with the current user, then on every change. Returns unsubscribe. */
  onAuthChanged(cb: (user: AuthUser | null) => void): () => void;
  signUp(email: string, password: string): Promise<AuthResult>;
  /**
   * Backend accounts: create the account and the shop profile in one request
   * (the backend gives the shop its shop_id). When present, used instead of
   * signUp + saveProfile.
   */
  signUpWithProfile?(values: SignUpValues): Promise<SignUpResult>;
  signIn(email: string, password: string): Promise<AuthResult>;
  signInWithGoogle(): Promise<AuthResult>;
  signOut(): Promise<void>;
  getProfile(uid: string): Promise<ShopProfile | null>;
  saveProfile(uid: string, profile: ShopProfile): Promise<void>;
}
