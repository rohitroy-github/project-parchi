/**
 * "Inventory mei kya kya hai?" → a "Poori inventory dekho" button in the chat
 * that opens the Inventory page. Orders and one item's stock get no button.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import App from '../App';
import { createMockBackend } from '../src/api/mock/mockBackend';
import {
  createLocalAuthService,
  type KeyValueStore,
} from '../src/auth/localAuthService';
import { inventoryTurnEnds } from '../src/screens/VoiceHomeScreen';
import { asksForInventory } from '../src/state/inventoryQuestion';
import type { Bubble } from '../src/state/session';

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
    hash: async t => `x${t}`,
    newId: () => `uid_${++n}`,
    newSalt: () => 'salt',
  });
}

const flush = () =>
  act(async () => {
    jest.runAllTimers();
  });

async function signedInApp() {
  await render(
    <App
      authService={memoryAuth()}
      backend={createMockBackend({ stepMs: 10 })}
      recognizer={undefined}
      speaker={{ speak: () => {}, stop: () => {} }}
    />,
  );
  await flush();
  const hinglish = screen.queryByTestId('language-hinglish');
  if (hinglish) await fireEvent.press(hinglish);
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
}

async function say(text: string) {
  await fireEvent.changeText(screen.getByTestId('type-input'), text);
  await fireEvent.press(screen.getByTestId('type-send'));
  await flush();
}

test.each([
  'Inventory mei kya kya hai?',
  'inventory dikhao',
  'Stock mein kya kya hai',
  'pura stock batao',
  'kya khatam ho raha hai?',
  'dukaan mein kya kya bacha hai',
  'show my stock',
  "what's running low",
  'इन्वेंटरी में क्या क्या है',
  'स्टॉक दिखाओ',
  'স্টকে কী কী আছে',
])('asks for the whole stock: %s', text => {
  expect(asksForInventory(text)).toBe(true);
});

test.each([
  '10 kilo cheeni order kar do',
  'inventory mei 10 kg atta add karo',
  'Cheeni kitni bachi hai?',
  'atta ka stock kitna hai',
  'stock add karo',
  'Udhaar kitna hai Sharma ji ka?',
  '',
])('not a question about the whole stock: %s', text => {
  expect(asksForInventory(text)).toBe(false);
});

test('the button follows the last reply of an inventory question', () => {
  const b = (id: number, role: Bubble['role'], text: string): Bubble => ({
    id,
    role,
    text,
    final: true,
  });
  // While the reply is on its way: under the question.
  expect([...inventoryTurnEnds([b(1, 'user', 'inventory dikhao')])]).toEqual([
    [1, 1],
  ]);
  expect([
    ...inventoryTurnEnds([
      b(1, 'user', 'inventory dikhao'),
      b(2, 'assistant', 'Aapke paas 28 cheezein hain'),
      b(3, 'assistant', 'Cheeni kam hai'),
      b(4, 'user', '10 kilo cheeni order kar do'),
      b(5, 'assistant', 'Gupta Traders se ₹840'),
      b(6, 'user', 'kya khatam ho raha hai'),
    ]),
  ]).toEqual([
    [3, 1],
    [6, 6],
  ]);
});

test('"Inventory mei kya kya hai?" → button in the chat → the Inventory page', async () => {
  await signedInApp();

  await say('10 kilo cheeni order kar do');
  expect(screen.queryByTestId('chat-open-inventory')).toBeNull();

  await say('Inventory mei kya kya hai?');
  const button = screen.getByRole('button', { name: 'Poori inventory dekho' });
  expect(screen.queryByRole('header', { name: 'Inventory' })).toBeNull();

  await fireEvent.press(button);
  await flush();
  expect(screen.getByRole('header', { name: 'Inventory' })).toBeTruthy();

  // ☰ → Bolo: the chat and its button are still there.
  await fireEvent.press(screen.getByRole('button', { name: 'Menu kholo' }));
  await fireEvent.press(screen.getByTestId('menu-home'));
  await flush();
  expect(screen.queryByRole('header', { name: 'Inventory' })).toBeNull();
  expect(screen.getAllByTestId('chat-open-inventory')).toHaveLength(1);
});
