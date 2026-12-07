/**
 * The 6 Dec demo flow through the real UI, with fakes only at the edges
 * (in-memory accounts, mock backend, fake mic and voice):
 * Login → Sign up → voice home → "20 kilo cheeni order kar do" → reply spoken →
 * confirm card ₹840 → Haan → sent to Gupta Traders.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import App from '../App';
import { createMockBackend } from '../src/api/mock/mockBackend';
import {
  createLocalAuthService,
  type KeyValueStore,
} from '../src/auth/localAuthService';
import { setLanguage } from '../src/i18n';
import type { Recognizer, RecognizerError } from '../src/voice/recognizer';
import type { Speaker } from '../src/voice/speaker';

jest.useFakeTimers();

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
  let n = 0;
  return createLocalAuthService({
    storage,
    hash: async t => `x${t.split('').reverse().join('')}`,
    newId: () => `uid_${++n}`,
    newSalt: () => 'salt',
  });
}

function fakeRecognizer() {
  const sets = {
    partial: new Set<(t: string) => void>(),
    final: new Set<(t: string) => void>(),
    error: new Set<(e: RecognizerError) => void>(),
    end: new Set<() => void>(),
  };
  const on =
    <T,>(s: Set<T>) =>
    (cb: T) => {
      s.add(cb);
      return () => {
        s.delete(cb);
      };
    };
  const rec: Recognizer & {
    hear(partial: string, final: string): void;
    started: string[];
  } = {
    available: true,
    started: [],
    start: async locale => {
      rec.started.push(locale);
      return true;
    },
    stop: () => {},
    abort: () => {},
    onPartial: on(sets.partial),
    onFinal: on(sets.final),
    onError: on(sets.error),
    onEnd: on(sets.end),
    hear(partial, final) {
      sets.partial.forEach(cb => cb(partial));
      sets.final.forEach(cb => cb(final));
      sets.end.forEach(cb => cb());
    },
  };
  return rec;
}

const flush = () =>
  act(async () => {
    jest.runAllTimers();
  });

/** A fresh open asks for the language first; tests that start later skip it. */
async function pickLanguageIfAsked() {
  const hinglish = screen.queryByTestId('language-hinglish');
  if (hinglish) await fireEvent.press(hinglish);
}

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

test('sign up, speak an order, hear the reply, confirm it', async () => {
  const recognizer = fakeRecognizer();
  const spoken: string[] = [];
  const speaker: Speaker = {
    speak: text => void spoken.push(text),
    stop: () => {},
  };

  await render(
    <App
      authService={memoryAuth()}
      backend={createMockBackend({ stepMs: 10 })}
      recognizer={recognizer}
      speaker={speaker}
    />,
  );
  await flush();

  // Language comes first, with nothing preselected.
  expect(
    screen.getByRole('header', { name: 'Bhasha · भाषा · Language · ভাষা' }),
  ).toBeTruthy();
  await fireEvent.press(screen.getByTestId('language-hinglish'));

  // Then Login; the typed email carries over to Sign up.
  expect(screen.getByRole('header', { name: 'Login karein' })).toBeTruthy();
  await fireEvent.changeText(
    screen.getByTestId('login-email'),
    'ramesh@example.com',
  );
  await fireEvent.press(screen.getByRole('link', { name: 'Sign up karein' }));
  expect(screen.getByTestId('signup-email').props.value).toBe(
    'ramesh@example.com',
  );

  await fireEvent.changeText(
    screen.getByTestId('signup-shopkeeper_name'),
    'Ramesh Sharma',
  );
  await fireEvent.changeText(
    screen.getByTestId('signup-shop_name'),
    'Sharma Kirana Store',
  );
  await fireEvent.changeText(
    screen.getByTestId('signup-phone'),
    '+91 98765 43210',
  );
  await fireEvent.changeText(screen.getByTestId('signup-password'), 'secret12');
  await fireEvent.changeText(screen.getByTestId('signup-city'), 'Kolkata');
  await fireEvent.press(screen.getByRole('button', { name: 'Account banao' }));
  await flush();

  // Voice home.
  expect(screen.getByText('Namaste, Ramesh ji')).toBeTruthy();
  expect(screen.getByText('Sharma Kirana Store')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('mic-button'));
  expect(recognizer.started).toEqual(['hi-IN']); // Hinglish listens in hi-IN
  await act(async () => {
    recognizer.hear('20 kilo', '20 kilo cheeni order kar do');
  });
  expect(screen.getByText('20 kilo cheeni order kar do')).toBeTruthy();
  await flush();

  const reply =
    'Gupta Traders se 20 kilo cheeni ₹42 kilo, total ₹840. Pichli baar se ₹40 sasta. Order bhej doon?';
  expect(screen.getByText(reply)).toBeTruthy();
  expect(spoken).toContain(reply);
  expect(screen.getByTestId('confirm-card')).toBeTruthy();
  expect(screen.getByTestId('confirm-total')).toHaveTextContent('₹840');
  expect(screen.getByText('Pichli baar se ₹40 sasta')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Haan, bhej do' }));
  await flush();

  expect(screen.queryByTestId('confirm-card')).toBeNull();
  expect(screen.getByTestId('sent-card')).toBeTruthy();
  expect(
    screen.getByText('Gupta Traders ko Phone call se bhej diya'),
  ).toBeTruthy();
});

test('typing works the same as speaking, and "nahi" cancels', async () => {
  await render(
    <App
      authService={memoryAuth()}
      backend={createMockBackend({ stepMs: 10 })}
      recognizer={fakeRecognizer()}
      speaker={{ speak: () => {}, stop: () => {} }}
    />,
  );
  await flush();
  await pickLanguageIfAsked();
  await fireEvent.press(screen.getByRole('link', { name: 'Sign up karein' }));
  for (const [id, v] of [
    ['shopkeeper_name', 'Ramesh Sharma'],
    ['shop_name', 'Sharma Kirana'],
    ['phone', '9876543210'],
    ['email', 'r@example.com'],
    ['password', 'secret12'],
    ['city', 'Kolkata'],
  ]) {
    await fireEvent.changeText(screen.getByTestId(`signup-${id}`), v);
  }
  await fireEvent.press(screen.getByRole('button', { name: 'Account banao' }));
  await flush();

  await fireEvent.changeText(
    screen.getByTestId('type-input'),
    '10 kilo cheeni order kar do',
  );
  await fireEvent.press(screen.getByTestId('type-send'));
  await flush();
  expect(screen.getByTestId('confirm-total')).toHaveTextContent('₹420');

  await fireEvent.press(
    screen.getByRole('button', { name: 'Nahi, mat bhejo' }),
  );
  await flush();
  expect(screen.queryByTestId('confirm-card')).toBeNull();
  expect(
    screen.getByText('Theek hai, order cancel kar diya. Kuch nahi bheja.'),
  ).toBeTruthy();
});

test('an empty sign-up shows field errors and creates no account', async () => {
  await render(
    <App
      authService={memoryAuth()}
      backend={createMockBackend({ stepMs: 10 })}
    />,
  );
  await flush();
  await pickLanguageIfAsked();
  await fireEvent.press(screen.getByRole('link', { name: 'Sign up karein' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Account banao' }));
  await flush();
  expect(screen.getAllByText('Ye bharna zaroori hai').length).toBe(6);
  expect(screen.queryByText(/Namaste/)).toBeNull();
});

test('with no backend URL, login and sign-up say the app is in Demo mode', async () => {
  await render(
    <App
      authService={memoryAuth()}
      backend={createMockBackend({ stepMs: 10 })}
    />,
  );
  await flush();
  await pickLanguageIfAsked();
  expect(screen.getByTestId('auth-demo-notice')).toBeTruthy();
  expect(screen.getByText(/server se connected nahi hai/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('link', { name: 'Sign up karein' }));
  expect(screen.getByTestId('auth-demo-notice')).toBeTruthy();
});

test('☰ menu: Orders shows the order just confirmed, Inventory opens, back to Bolo', async () => {
  await render(
    <App
      authService={memoryAuth()}
      backend={createMockBackend({ stepMs: 10 })}
      recognizer={fakeRecognizer()}
      speaker={{ speak: () => {}, stop: () => {} }}
    />,
  );
  await flush();
  await pickLanguageIfAsked();
  await fireEvent.press(screen.getByRole('link', { name: 'Sign up karein' }));
  for (const [id, v] of [
    ['shopkeeper_name', 'Ramesh Sharma'],
    ['shop_name', 'Sharma Kirana'],
    ['phone', '9876543210'],
    ['email', 'r@example.com'],
    ['password', 'secret12'],
    ['city', 'Kolkata'],
  ]) {
    await fireEvent.changeText(screen.getByTestId(`signup-${id}`), v);
  }
  await fireEvent.press(screen.getByRole('button', { name: 'Account banao' }));
  await flush();

  await fireEvent.changeText(
    screen.getByTestId('type-input'),
    '10 kilo cheeni order kar do',
  );
  await fireEvent.press(screen.getByTestId('type-send'));
  await flush();
  await fireEvent.press(screen.getByRole('button', { name: 'Haan, bhej do' }));
  await flush();

  // ☰ → Orders: the voice order is on top, above the sample orders.
  await fireEvent.press(screen.getByRole('button', { name: 'Menu kholo' }));
  expect(screen.getByTestId('menu-drawer')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('menu-orders'));
  await flush();
  expect(screen.queryByTestId('menu-drawer')).toBeNull();
  expect(screen.getByRole('header', { name: 'Orders' })).toBeTruthy();
  expect(screen.getByTestId('order-row-PO-1046')).toHaveTextContent(
    /Gupta Traders/,
  );
  expect(screen.getByTestId('order-row-PO-1045')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('order-row-PO-1046'));
  expect(screen.getByRole('header', { name: 'Order PO-1046' })).toBeTruthy();
  expect(screen.getByTestId('order-total')).toHaveTextContent('₹420');
  await fireEvent.press(screen.getByRole('button', { name: 'Wapas' }));
  expect(screen.getByRole('header', { name: 'Orders' })).toBeTruthy();

  // ☰ → Inventory → ☰ → Bolo: the conversation is still there.
  await fireEvent.press(screen.getByRole('button', { name: 'Menu kholo' }));
  await fireEvent.press(screen.getByTestId('menu-inventory'));
  await flush();
  expect(screen.getByRole('header', { name: 'Inventory' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Menu kholo' }));
  await fireEvent.press(screen.getByTestId('menu-home'));
  await flush();
  expect(screen.queryByRole('header', { name: 'Inventory' })).toBeNull();
  expect(screen.getByTestId('sent-card')).toBeTruthy();

  // ☰ → Bhasha → English: the app switches at once.
  await fireEvent.press(screen.getByRole('button', { name: 'Menu kholo' }));
  await fireEvent.press(
    screen.getByRole('button', { name: 'Bhasha: Hinglish' }),
  );
  await fireEvent.press(screen.getByRole('radio', { name: 'English' }));
  await flush();
  expect(
    screen.getByRole('button', { name: 'Language: English' }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: /Speak/ })).toBeTruthy();
});
