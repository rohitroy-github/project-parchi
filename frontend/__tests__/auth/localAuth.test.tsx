import React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { getLanguage, setLanguage } from '../../src/i18n';
import {
  createLocalAuthService,
  type KeyValueStore,
  type LocalAuthDeps,
} from '../../src/auth/localAuthService';
import { AuthProvider, useAuth } from '../../src/auth/AuthProvider';
import type { SignUpValues } from '../../src/auth/validation';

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

function deps(storage = memoryStore()): LocalAuthDeps & {
  storage: ReturnType<typeof memoryStore>;
} {
  let n = 0;
  return {
    storage,
    // Test-only stand-in for SHA-256: one-way enough to check the plumbing.
    hash: async t => `h${t.length}:${[...t].reverse().join('')}`.slice(0, 40),
    newId: () => `uid_${++n}`,
    newSalt: () => `salt${n}`,
  };
}

const values: SignUpValues = {
  shopkeeper_name: 'Ramesh Sharma',
  shop_name: 'Sharma Kirana Store',
  phone: '9876543210',
  email: 'ramesh@example.com',
  password: 'secret12',
  gst_no: null,
  preferred_language: 'hi',
  city: 'Kolkata',
};

describe('localAuthService', () => {
  test('sign up, sign out, sign in again', async () => {
    const d = deps();
    const auth = createLocalAuthService(d);
    const r = await auth.signUp('Ramesh@Example.com', 'secret12');
    expect(r).toEqual({
      ok: true,
      user: {
        uid: 'uid_1',
        email: 'ramesh@example.com',
        displayName: null,
        provider: 'password',
      },
    });
    await auth.signOut();
    expect((await auth.signIn('ramesh@example.com', 'secret12')).ok).toBe(true);
  });

  test('the password itself is never stored', async () => {
    const d = deps();
    await createLocalAuthService(d).signUp('a@b.in', 'my-secret-pw');
    const everything = [...d.storage.data.values()].join('\n');
    expect(everything).not.toContain('my-secret-pw');
  });

  test('wrong password and unknown email give the same message', async () => {
    const auth = createLocalAuthService(deps());
    await auth.signUp('a@b.in', 'secret12');
    await auth.signOut();
    expect(await auth.signIn('a@b.in', 'wrong')).toEqual({
      ok: false,
      messageKey: 'auth.error.wrongCredentials',
    });
    expect(await auth.signIn('nobody@b.in', 'secret12')).toEqual({
      ok: false,
      messageKey: 'auth.error.wrongCredentials',
    });
  });

  test('an email can only sign up once', async () => {
    const auth = createLocalAuthService(deps());
    await auth.signUp('a@b.in', 'secret12');
    expect(await auth.signUp('A@B.in', 'other123')).toEqual({
      ok: false,
      messageKey: 'auth.error.emailInUse',
    });
  });

  test('stays signed in across app restarts (same storage, new service)', async () => {
    const d = deps();
    await createLocalAuthService(d).signUp('a@b.in', 'secret12');
    const restarted = createLocalAuthService(d);
    const seen = await new Promise(resolve => restarted.onAuthChanged(resolve));
    expect(seen).toMatchObject({ uid: 'uid_1', email: 'a@b.in' });
  });

  test('a storage failure becomes the generic message', async () => {
    const d = deps();
    d.storage.getItem = async () => {
      throw new Error('disk full');
    };
    expect(await createLocalAuthService(d).signIn('a@b.in', 'x')).toEqual({
      ok: false,
      messageKey: 'auth.error.generic',
    });
  });
});

describe('AuthProvider gate', () => {
  let api: ReturnType<typeof useAuth>;
  function Probe() {
    api = useAuth();
    const s = api.state;
    return (
      <Text testID="state">
        {s.status === 'ready' ? `ready:${s.profile.shop_name}` : s.status}
      </Text>
    );
  }
  const state = () => screen.getByTestId('state').props.children;

  afterEach(async () => {
    await act(async () => {
      await setLanguage('hinglish');
    });
  });

  test('signedOut → sign up → ready (in the profile language) → sign out', async () => {
    await render(
      <AuthProvider service={createLocalAuthService(deps())}>
        <Probe />
      </AuthProvider>,
    );
    expect(state()).toBe('signedOut');

    await act(async () => {
      await api.signUp(values);
    });
    expect(state()).toBe('ready:Sharma Kirana Store');
    expect(getLanguage()).toBe('hi');

    await act(async () => {
      await api.signOut();
    });
    expect(state()).toBe('signedOut');
  });

  test('restart with a saved session and profile goes straight to ready', async () => {
    const d = deps();
    const first = createLocalAuthService(d);
    const r = await first.signUp(values.email, values.password);
    if (!r.ok) throw new Error('setup');
    await first.saveProfile(r.user.uid, {
      ...values,
      voice_rate: 1.0,
      shop_id: 'shop_demo_01',
      auth_provider: 'password',
      onboarded: true,
      created_at: '2026-12-05T00:00:00.000Z',
    });

    await render(
      <AuthProvider service={createLocalAuthService(d)}>
        <Probe />
      </AuthProvider>,
    );
    expect(state()).toBe('ready:Sharma Kirana Store');
  });

  test('a failed profile save after sign-up lands on needsProfile (A1), then completes', async () => {
    const service = createLocalAuthService(deps());
    const save = service.saveProfile;
    service.saveProfile = async () => {
      throw new Error('write failed');
    };
    await render(
      <AuthProvider service={service}>
        <Probe />
      </AuthProvider>,
    );
    await act(async () => {
      await api.signUp(values);
    });
    expect(state()).toBe('needsProfile');

    service.saveProfile = save;
    await act(async () => {
      await api.completeProfile(values);
    });
    expect(state()).toBe('ready:Sharma Kirana Store');
  });

  test('a duplicate sign-up stays signedOut and returns the friendly key', async () => {
    const service = createLocalAuthService(deps());
    await service.signUp(values.email, 'other123');
    await service.signOut();
    await render(
      <AuthProvider service={service}>
        <Probe />
      </AuthProvider>,
    );
    let result;
    await act(async () => {
      result = await api.signUp(values);
    });
    expect(result).toEqual({ ok: false, messageKey: 'auth.error.emailInUse' });
    expect(state()).toBe('signedOut');
  });
});
