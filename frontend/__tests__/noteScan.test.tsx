/**
 * Photo of a handwritten list (parchi) through the real UI, with the mock
 * backend and a fake camera: camera → list matched to stock → "Best price pe
 * order" asks the agent; "Stock mein jodo" adds it through the backend once;
 * a denied camera shows a hint; noteList formatting.
 */
import React from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react-native';
import App from '../App';
import { createMockBackend } from '../src/api/mock/mockBackend';
import type { NoteItem } from '../src/api/protocol';
import {
  createLocalAuthService,
  type KeyValueStore,
} from '../src/auth/localAuthService';
import type { PhotoPicker } from '../src/camera/notePhoto';
import { noteList } from '../src/components/NoteCard';
import { setLanguage } from '../src/i18n';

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

async function signedInApp(pickPhoto: PhotoPicker) {
  const backend = createMockBackend({ stepMs: 10 });
  const sent: string[] = [];
  const sendText = backend.transport.sendText;
  backend.transport.sendText = text => {
    sent.push(text);
    sendText(text);
  };
  await render(
    <App
      authService={memoryAuth()}
      backend={backend}
      pickPhoto={pickPhoto}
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
  return { sent, backend };
}

async function scanNote() {
  await fireEvent.press(screen.getByTestId('note-camera'));
  await fireEvent.press(screen.getByTestId('note-take-photo'));
  await flush();
}

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

test('camera → the list matched to stock → order it at the best price', async () => {
  const sources: string[] = [];
  const { sent } = await signedInApp(async source => {
    sources.push(source);
    return { uri: 'file:///note.jpg', base64: 'AAAA', mimeType: 'image/jpeg' };
  });

  await fireEvent.press(
    screen.getByRole('button', { name: 'Parchi ki photo' }),
  );
  await fireEvent.press(screen.getByTestId('note-take-photo'));
  expect(sources).toEqual(['camera']);
  expect(screen.getByTestId('note-summary')).toHaveTextContent(
    'Parchi padh raha hoon…',
  );
  await flush();

  expect(screen.getByTestId('note-summary')).toHaveTextContent('3 cheezein');
  const atta = screen.getByTestId('note-item-0');
  expect(within(atta).getByText('10 kg')).toBeTruthy();
  expect(within(atta).getByText('Aashirvaad Atta 5 kg')).toBeTruthy();
  expect(
    within(atta).getByText('= 2 packet · Stock mein: 6 packet'),
  ).toBeTruthy();
  const maida = screen.getByTestId('note-item-2');
  expect(within(maida).getByText('maida')).toBeTruthy();
  expect(within(maida).getByText('Stock mein nahi hai')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('note-order'));
  const ask =
    'Parchi ka ye saman best price wale trader se order karo: 2 packet Aashirvaad Atta 5 kg, 5 kg Sugar / Cheeni, 100 kg maida';
  expect(sent).toEqual([ask]);
  expect(screen.getByText(ask)).toBeTruthy(); // shows as the shopkeeper's message
  expect(screen.queryByTestId('note-card')).toBeNull();
});

test('"Stock mein jodo" adds the list through the backend, only once; ✕ just closes', async () => {
  const { sent } = await signedInApp(async () => ({
    uri: 'file:///note.jpg',
    base64: 'AAAA',
    mimeType: 'image/jpeg',
  }));
  await fireEvent.press(screen.getByTestId('note-camera'));
  await fireEvent.press(screen.getByTestId('note-from-gallery'));
  await flush();
  await fireEvent.press(screen.getByTestId('note-close'));
  expect(screen.queryByTestId('note-card')).toBeNull();

  await scanNote();
  await fireEvent.press(screen.getByTestId('note-restock'));
  await flush();
  expect(screen.getByTestId('note-summary')).toHaveTextContent(
    'Stock mein jud gaya ✓',
  );
  const atta = screen.getByTestId('note-added-atta_5kg');
  expect(within(atta).getByText('+2 packet')).toBeTruthy();
  expect(within(atta).getByText('Ab stock mein: 8 packet')).toBeTruthy();
  expect(screen.getByTestId('note-added-cheeni_1kg')).toBeTruthy();
  expect(screen.getByTestId('note-skipped')).toHaveTextContent(
    'Nahi joda (dukaan mein nahi rakhte): maida',
  );
  expect(screen.queryByTestId('note-restock')).toBeNull();
  expect(sent).toEqual([]); // the agent isn't asked: it could add it twice

  // The same list again: the backend refuses, nothing is added.
  await fireEvent.press(screen.getByTestId('note-close'));
  await scanNote();
  await fireEvent.press(screen.getByTestId('note-restock'));
  await flush();
  expect(screen.getByTestId('note-summary')).toHaveTextContent(
    'Ye parchi pehle hi stock mein jud chuki hai',
  );
  expect(screen.queryByTestId('note-added-atta_5kg')).toBeNull();
});

test('a failed "Stock mein jodo" says so and can be tried again', async () => {
  const { backend } = await signedInApp(async () => ({
    uri: 'file:///note.jpg',
    base64: 'AAAA',
    mimeType: 'image/jpeg',
  }));
  const stockNote = backend.rest.stockNote;
  backend.rest.stockNote = jest
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementation(stockNote);

  await scanNote();
  await fireEvent.press(screen.getByTestId('note-restock'));
  await flush();
  expect(
    screen.getByText('Stock mein jod nahi paaye. Phir se koshish kariye.'),
  ).toBeTruthy();
  expect(screen.getByTestId('note-item-0')).toBeTruthy(); // the list is still there

  await fireEvent.press(screen.getByTestId('note-restock'));
  await flush();
  expect(screen.getByTestId('note-summary')).toHaveTextContent(
    'Stock mein jud gaya ✓',
  );
  expect(backend.rest.stockNote).toHaveBeenCalledTimes(2);
  expect(backend.rest.stockNote).toHaveBeenLastCalledWith('note_demo1');
});

test('no camera permission shows a hint; backing out does nothing', async () => {
  let answer: 'denied' | null = 'denied';
  await signedInApp(async () => answer);
  await fireEvent.press(screen.getByTestId('note-camera'));
  await fireEvent.press(screen.getByTestId('note-take-photo'));
  await flush();
  expect(screen.getByText('Camera ki permission chahiye')).toBeTruthy();
  expect(screen.queryByTestId('note-card')).toBeNull();

  answer = null;
  await fireEvent.press(screen.getByTestId('note-camera'));
  await fireEvent.press(screen.getByTestId('note-take-photo'));
  await flush();
  expect(screen.queryByTestId('note-card')).toBeNull();
});

test('noteList writes each line as quantity + item, skipping missing numbers', () => {
  const item = (name: string, qty: number, unit: string): NoteItem => ({
    item: name,
    qty,
    unit,
    sku_id: null,
    sku_name: null,
    current_qty: null,
    sku_unit: null,
    sku_qty: null,
  });
  expect(
    noteList([
      item('atta', 10, 'kg'),
      item('dhaniya', 0, ''),
      item('tel', 1.5, 'litre'),
    ]),
  ).toBe('10 kg atta, dhaniya, 1.5 litre tel');
  const atta: NoteItem = {
    ...item('atta', 10, 'kg'),
    sku_id: 'atta_5kg',
    sku_name: 'Aashirvaad Atta 5 kg',
    sku_unit: 'packet',
    sku_qty: 2,
  };
  expect(noteList([atta])).toBe('2 packet Aashirvaad Atta 5 kg');
});
