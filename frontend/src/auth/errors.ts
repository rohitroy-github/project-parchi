/**
 * Firebase error → friendly message key (SPEC A6). Anything not listed maps to
 * the generic message, so a raw `auth/...` code never reaches the screen.
 */
import type { AuthErrorKey } from './types';

const BY_CODE: Record<string, AuthErrorKey> = {
  'auth/email-already-in-use': 'auth.error.emailInUse',
  'auth/invalid-credential': 'auth.error.wrongCredentials',
  'auth/wrong-password': 'auth.error.wrongCredentials',
  'auth/user-not-found': 'auth.error.wrongCredentials',
  'auth/network-request-failed': 'auth.error.network',
  'auth/too-many-requests': 'auth.error.tooManyRequests',
};

export const GENERIC_AUTH_ERROR: AuthErrorKey = 'auth.error.generic';

export const AUTH_ERROR_KEYS: readonly AuthErrorKey[] = [
  ...new Set([...Object.values(BY_CODE), GENERIC_AUTH_ERROR]),
];

/** Accepts a code string or anything with a string `code` (a Firebase error). */
export function authErrorKey(error: unknown): AuthErrorKey {
  const code =
    typeof error === 'string'
      ? error
      : typeof error === 'object' &&
        error !== null &&
        typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  return (code && BY_CODE[code]) || GENERIC_AUTH_ERROR;
}
