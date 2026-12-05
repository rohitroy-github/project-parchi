import i18n from '../../src/i18n';
import { APP_LANGUAGES } from '../../src/i18n/languages';
import { AUTH_ERROR_KEYS, authErrorKey } from '../../src/auth/errors';

describe('authErrorKey (SPEC A6)', () => {
  test.each([
    ['auth/email-already-in-use', 'auth.error.emailInUse'],
    ['auth/invalid-credential', 'auth.error.wrongCredentials'],
    ['auth/wrong-password', 'auth.error.wrongCredentials'],
    ['auth/user-not-found', 'auth.error.wrongCredentials'],
    ['auth/network-request-failed', 'auth.error.network'],
    ['auth/too-many-requests', 'auth.error.tooManyRequests'],
  ])('%s → %s', (code, key) => {
    expect(authErrorKey(code)).toBe(key);
  });

  test('accepts a Firebase error object, not only the code string', () => {
    const err = Object.assign(new Error('[auth/wrong-password] boom'), {
      code: 'auth/wrong-password',
    });
    expect(authErrorKey(err)).toBe('auth.error.wrongCredentials');
  });

  test.each([
    'auth/internal-error',
    'auth/weak-password',
    '',
    undefined,
    null,
    42,
    new Error('no code'),
    { code: 7 },
  ])('anything else (%p) → generic', input => {
    expect(authErrorKey(input)).toBe('auth.error.generic');
  });

  test('never returns a raw Firebase code', () => {
    expect(authErrorKey('auth/something-new')).not.toMatch(/^auth\//);
  });
});

test('every error key exists in all four languages', () => {
  expect(AUTH_ERROR_KEYS).toHaveLength(5);
  for (const lng of APP_LANGUAGES) {
    for (const key of AUTH_ERROR_KEYS) {
      expect(i18n.exists(key, { lng })).toBe(true);
    }
  }
});
