/**
 * The conversation stays: a list photo shows in the chat as the shopkeeper's
 * message, with the card and then what was added below it; earlier messages
 * stay above; and the chat comes back after the app is closed and reopened
 * (without reading the old reply out loud again).
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import App from '../App';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMockBackend } from '../src/api/mock/mockBackend';
import {
  createLocalAuthService,
  type KeyValueStore,
} from '../src/auth/localAuthService';
import type { PhotoPicker } from '../src/camera/notePhoto';
import {
  chatToSave,
  loadChat,
  MAX_SAVED,
  saveChat,
} from '../src/state/chatHistory';
import {
  initialSessionState,
  sessionReducer,
  type Bubble,
} from '../src/state/session';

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

const photo: PhotoPicker = async () => ({
  uri: 'file:///note.jpg',
  base64: 'AAAA',
  mimeType: 'image/jpeg',
});

function app(auth: ReturnType<typeof memoryAuth>, spoken: string[] = []) {
  return (
    <App
      authService={auth}
      backend={createMockBackend({ stepMs: 10 })}
      pickPhoto={photo}
      recognizer={undefined}
      speaker={{ speak: text => spoken.push(text), stop: () => {} }}
    />
  );
}

async function signUp() {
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

test('the photo sheet only asks camera or gallery (no list/bill choice)', async () => {
  await render(app(memoryAuth()));
  await flush();
  await signUp();
  await fireEvent.press(
    screen.getByRole('button', { name: 'Parchi ki photo' }),
  );
  expect(screen.getByText('Likhi hui parchi dikhao')).toBeTruthy();
  expect(screen.getByTestId('note-take-photo')).toBeTruthy();
  expect(screen.getByTestId('note-from-gallery')).toBeTruthy();
  expect(screen.queryByTestId('photo-kind-bill')).toBeNull();
  expect(screen.queryByText('Trader ka bill')).toBeNull();
});

test('a list photo is a message in the chat; earlier chat stays; the result follows', async () => {
  await render(app(memoryAuth()));
  await flush();
  await signUp();
  await say('Cheeni kitni bachi hai?');
  const earlierReply = screen.getByText(/^Sugar \/ Cheeni: 18 kg bache hain/);

  await fireEvent.press(screen.getByTestId('note-camera'));
  await fireEvent.press(screen.getByTestId('note-from-gallery'));
  // The photo shows straight away as the shopkeeper's message, with no "thinking" dots.
  expect(screen.getByText('📷 Meri parchi ki photo')).toBeTruthy();
  expect(screen.getByTestId(/^bubble-photo-/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Soch raha/ })).toBeNull();
  await flush();

  await fireEvent.press(screen.getByTestId('note-restock'));
  await flush();
  expect(screen.queryByTestId('note-card')).toBeNull();
  // Question, answer, photo, what was added: all in the conversation, in order.
  expect(earlierReply).toBeTruthy();
  const texts = screen
    .getAllByText(/Cheeni kitni|bache hain|Meri parchi|Stock mein jud gaya/)
    .map(n => (n.props.children as string).split('\n')[0]);
  expect(texts).toEqual([
    'Cheeni kitni bachi hai?',
    expect.stringMatching(/^Sugar \/ Cheeni: 18 kg bache hain/),
    '📷 Meri parchi ki photo',
    'Stock mein jud gaya ✓',
  ]);
});

test('the chat comes back after closing and reopening the app, without being read out again', async () => {
  // Real clock: reopening restores the login and the chat asynchronously.
  jest.useRealTimers();
  const wait = (ms: number) =>
    act(() => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const auth = memoryAuth();
  const spoken: string[] = [];
  const first = await render(app(auth, spoken));
  await wait(50);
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
  await wait(100);
  await fireEvent.changeText(
    screen.getByTestId('type-input'),
    'Cheeni kitni bachi hai?',
  );
  await fireEvent.press(screen.getByTestId('type-send'));
  await wait(1500); // the reply
  expect(spoken).toHaveLength(1);
  await first.unmount();

  const spokenAgain: string[] = [];
  await render(app(auth, spokenAgain));
  await wait(300);
  expect(screen.getByText('Cheeni kitni bachi hai?')).toBeTruthy();
  expect(screen.getByText(/^Sugar \/ Cheeni: 18 kg bache hain/)).toBeTruthy();
  expect(spokenAgain).toEqual([]);

  // New messages carry on below the old ones, and are spoken as usual.
  await fireEvent.changeText(
    screen.getByTestId('type-input'),
    'Atta kitna bacha hai?',
  );
  await fireEvent.press(screen.getByTestId('type-send'));
  await wait(1500);
  const texts = screen
    .getAllByText(/kitn[ia] bach[ia] hai\?|bache hain/)
    .map(n => n.props.children as string);
  expect(texts).toEqual([
    'Cheeni kitni bachi hai?',
    expect.stringMatching(/^Sugar \/ Cheeni/),
    'Atta kitna bacha hai?',
    expect.stringMatching(/Atta/),
  ]);
  expect(spokenAgain).toHaveLength(1);
  jest.useFakeTimers();
});

test('restored chat goes above anything said since opening; ids stay unique', () => {
  let state = sessionReducer(initialSessionState, {
    type: 'user_text',
    text: 'naya sawaal',
  });
  const old: Bubble[] = [
    { id: 1, role: 'user', text: 'purana', final: true, restored: true },
    { id: 2, role: 'assistant', text: 'jawab', final: true, restored: true },
  ];
  state = sessionReducer(state, { type: 'restore', bubbles: old });
  expect(state.bubbles.map(b => [b.id, b.text])).toEqual([
    [1, 'purana'],
    [2, 'jawab'],
    [3, 'naya sawaal'],
  ]);
  state = sessionReducer(state, { type: 'app_reply', text: 'agla' });
  expect(state.bubbles[3].id).toBe(4);
});

test('saves the last finished messages, without photos', async () => {
  const bubbles: Bubble[] = Array.from({ length: MAX_SAVED + 5 }, (_, i) => ({
    id: i + 1,
    role: i % 2 ? 'assistant' : 'user',
    text: `m${i}`,
    final: true,
  }));
  bubbles.push(
    { id: 900, role: 'user', text: '📷 photo', final: true, image: 'data:x' },
    { id: 901, role: 'assistant', text: 'still typing', final: false },
  );
  await saveChat('shop_1', chatToSave(bubbles));
  const loaded = await loadChat('shop_1');
  expect(loaded).toHaveLength(MAX_SAVED);
  expect(loaded[loaded.length - 1]).toEqual({
    id: MAX_SAVED,
    role: 'user',
    text: '📷 photo',
    final: true,
    restored: true,
  });
  expect(await loadChat('another_shop')).toEqual([]);
});

test('a reply saved as a bare text key ("quotes.chatReady") is dropped; real messages stay', async () => {
  // Saved by an older copy of the app that didn't have the text yet.
  await AsyncStorage.setItem(
    'parchi.chat.v1.shop_k',
    JSON.stringify([
      { role: 'user', text: 'want to quote atta for 250 per kg' },
      { role: 'assistant', text: 'quotes.chatReady' },
      { role: 'assistant', text: 'Atta 11 packet bacha hai.' },
      { role: 'user', text: 'e.g' },
    ]),
  );
  expect((await loadChat('shop_k')).map(b => b.text)).toEqual([
    'want to quote atta for 250 per kg',
    'Atta 11 packet bacha hai.',
    'e.g', // the shopkeeper's own words are never dropped
  ]);
  const saved = JSON.parse(
    chatToSave([
      { id: 1, role: 'assistant', text: 'note.readAsk', final: true },
      { id: 2, role: 'assistant', text: 'Theek hai.', final: true },
    ]),
  );
  expect(saved).toEqual([{ role: 'assistant', text: 'Theek hai.' }]);
});

test('old quote exchanges from when the chat made quotes are not shown again', async () => {
  await AsyncStorage.setItem(
    'parchi.chat.v1.shop_q',
    JSON.stringify([
      { role: 'user', text: 'want to quote atta for 250 per kg' },
      { role: 'user', text: 'want to quote atta for 250 per kg' },
      { role: 'user', text: '5 kilo Atta extra hai' },
      {
        role: 'assistant',
        text: 'atta: the price or quantity is missing. Fill it in, then offer it to nearby shops.',
      },
      { role: 'user', text: 'want to quote atta for 250 per kg' },
      {
        role: 'assistant',
        text: 'The rate or quantity is missing for: atta. Fill it in before saving.',
      },
      { role: 'user', text: 'cheeni kitni bachi hai?' },
      { role: 'assistant', text: 'Cheeni 12 kg bachi hai.' },
      { role: 'user', text: 'atta surplus bechna hai 430 rupaye' },
      { role: 'assistant', text: 'Theek hai, kitna atta hai?' },
    ]),
  );
  expect((await loadChat('shop_q')).map(b => b.text)).toEqual([
    'cheeni kitni bachi hai?',
    'Cheeni 12 kg bachi hai.',
    // answered by the agent: a normal conversation, kept
    'atta surplus bechna hai 430 rupaye',
    'Theek hai, kitna atta hai?',
  ]);
});
