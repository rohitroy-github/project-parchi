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
import type { NoteItem, NoteStockedItem } from '../src/api/protocol';
import {
  createLocalAuthService,
  type KeyValueStore,
} from '../src/auth/localAuthService';
import type { PhotoPicker } from '../src/camera/notePhoto';
import { noteList, stockedMessage } from '../src/components/NoteCard';
import i18n, { setLanguage } from '../src/i18n';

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
  // The card closes; what was added is a reply in the conversation.
  expect(screen.queryByTestId('note-card')).toBeNull();
  const reply = screen.getByText(/^Stock mein jud gaya ✓/);
  expect(reply).toHaveTextContent(
    /• Aashirvaad Atta 5 kg: \+2 packet \(ab 8 packet\)/,
  );
  expect(reply).toHaveTextContent(/cheeni/i);
  expect(reply).toHaveTextContent(
    /Nahi joda \(dukaan mein nahi rakhte\): maida/,
  );
  expect(sent).toEqual([]); // the agent isn't asked: it could add it twice

  // The same list again: the backend refuses, nothing is added.
  await scanNote();
  await fireEvent.press(screen.getByTestId('note-restock'));
  await flush();
  expect(screen.queryByTestId('note-card')).toBeNull();
  expect(
    screen.getByText('Ye parchi pehle hi stock mein jud chuki hai'),
  ).toBeTruthy();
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
  expect(screen.queryByTestId('note-card')).toBeNull();
  expect(screen.getByText(/^Stock mein jud gaya ✓/)).toBeTruthy();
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

test('stockedMessage: one line per item (repeats added up), then what was skipped', () => {
  const line = (qty_delta: number, current_qty: number): NoteStockedItem => ({
    sku_id: 'haldi_powder_100g',
    name: 'Haldi Powder 100 g',
    qty_delta,
    current_qty,
    unit: 'packet',
    days_left: 20,
  });
  const result = {
    note_id: 'note_1',
    already_added: false,
    items: [line(6, 21), line(10, 31)],
    skipped: ['kaju'],
  };
  expect(stockedMessage(result, i18n.t)).toBe(
    [
      'Stock mein jud gaya ✓',
      '• Haldi Powder 100 g: +16 packet (ab 31 packet)',
      'Nahi joda (dukaan mein nahi rakhte): kaju',
    ].join('\n'),
  );
  expect(
    stockedMessage({ ...result, already_added: true, items: [] }, i18n.t),
  ).toBe('Ye parchi pehle hi stock mein jud chuki hai');
});

const photo = async () => ({
  uri: 'file:///note.jpg',
  base64: 'AAAA',
  mimeType: 'image/jpeg',
});

test('✏️ fixes a misread line: maida → chana dal 2 kg, then it goes into stock as corrected', async () => {
  const { sent, backend } = await signedInApp(photo);
  const stockNote = jest.spyOn(backend.rest, 'stockNote');
  await scanNote();
  // What the shop doesn't keep is spelled out above the buttons.
  expect(screen.getByTestId('note-missing')).toHaveTextContent(
    /^Dukaan mein nahi: maida\. /,
  );

  await fireEvent.press(screen.getByTestId('note-edit-2'));
  expect(screen.queryByTestId('note-restock')).toBeNull(); // no acting on a half-edit
  await fireEvent.changeText(screen.getByTestId('note-edit-name'), 'chana dal');
  await fireEvent.changeText(screen.getByTestId('note-edit-qty'), '2');
  await fireEvent.press(screen.getByTestId('note-edit-save'));

  const dal = screen.getByTestId('note-item-2');
  expect(within(dal).getByText('Chana Dal 1 kg')).toBeTruthy();
  expect(within(dal).getByText('Stock mein: 14 kg')).toBeTruthy();
  expect(screen.queryByTestId('note-missing')).toBeNull();

  await fireEvent.press(screen.getByTestId('note-restock'));
  await flush();
  expect(stockNote).not.toHaveBeenCalled(); // the backend only has the list as read
  expect(screen.queryByTestId('note-card')).toBeNull();
  const reply = screen.getByText(/^Stock mein jud gaya ✓/);
  expect(reply).toHaveTextContent(
    /Aashirvaad Atta 5 kg: \+2 packet \(ab 8 packet\)/,
  );
  expect(reply).toHaveTextContent(/Sugar \/ Cheeni: \+5 kg \(ab 23 kg\)/);
  expect(reply).toHaveTextContent(/Chana Dal 1 kg: \+2 kg \(ab 16 kg\)/);
  expect(reply).not.toHaveTextContent(/Nahi joda/);
  expect(sent).toEqual([]);
  const inventory = await backend.rest.getInventory();
  expect(
    inventory.items.find(s => s.sku_id === 'chana_dal_1kg')?.current_qty,
  ).toBe(16);
});

test('a corrected amount, a removed line and an added one are what gets ordered', async () => {
  const { sent } = await signedInApp(photo);
  await scanNote();

  // atta: 10 kg → 15 kg = 3 packets of 5 kg
  await fireEvent.press(screen.getByTestId('note-edit-0'));
  await fireEvent.changeText(screen.getByTestId('note-edit-qty'), '15');
  await fireEvent.press(screen.getByTestId('note-edit-save'));
  expect(
    within(screen.getByTestId('note-item-0')).getByText(
      '= 3 packet · Stock mein: 6 packet',
    ),
  ).toBeTruthy();

  // cheeni wasn't on the list: remove it
  await fireEvent.press(screen.getByTestId('note-edit-1'));
  await fireEvent.press(screen.getByTestId('note-edit-remove'));
  expect(screen.getByTestId('note-summary')).toHaveTextContent('2 cheezein');

  // the reader missed "kaju 1 kg", which the shop doesn't keep
  await fireEvent.press(screen.getByTestId('note-add-line'));
  await fireEvent.changeText(screen.getByTestId('note-edit-name'), 'kaju');
  await fireEvent.changeText(screen.getByTestId('note-edit-qty'), '1');
  await fireEvent.press(screen.getByTestId('note-edit-save'));
  expect(screen.getByTestId('note-missing')).toHaveTextContent(
    /^Dukaan mein nahi: maida, kaju\. /,
  );

  await fireEvent.press(screen.getByTestId('note-order'));
  expect(sent).toEqual([
    'Parchi ka ye saman best price wale trader se order karo: 3 packet Aashirvaad Atta 5 kg, 100 kg maida, 1 kg kaju',
  ]);
});

test('a line can be linked to another shop item, or marked as not kept; Rehne do changes nothing', async () => {
  await signedInApp(photo);
  await scanNote();

  await fireEvent.press(screen.getByTestId('note-edit-1'));
  await fireEvent.press(screen.getByTestId('note-link-none'));
  await fireEvent.press(screen.getByTestId('note-edit-save'));
  expect(
    within(screen.getByTestId('note-item-1')).getByText('Stock mein nahi hai'),
  ).toBeTruthy();
  expect(screen.getByTestId('note-missing')).toHaveTextContent(
    /^Dukaan mein nahi: cheeni, maida\. /,
  );

  await fireEvent.press(screen.getByTestId('note-edit-0'));
  await fireEvent.changeText(screen.getByTestId('note-edit-qty'), '99');
  await fireEvent.press(screen.getByTestId('note-edit-cancel'));
  expect(
    within(screen.getByTestId('note-item-0')).getByText('10 kg'),
  ).toBeTruthy();
});
