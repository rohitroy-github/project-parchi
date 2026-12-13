/**
 * The spec's chat flows through the real UI (mock backend, Hinglish):
 * - after a list photo is read the app asks "Stock mein jodun ya order karun?"
 *   in the chat (and out loud), and a spoken/typed answer does it;
 * - "stock refill karo" lists what's running low and asks the agent for the
 *   cheapest suppliers; nothing low → says so;
 * - quotes are made on the Quotes page only: in the chat "atta extra hai"
 *   goes to the agent like any other message;
 * - the Quotes page: dictate (typed fallback) → check → offer; mark sold;
 *   change; delete; Nearby: samples are labelled and can't be called, real
 *   offers open Call / WhatsApp to the seller.
 */
import React from 'react';
import { Linking } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import App from '../App';
import { createMockBackend } from '../src/api/mock/mockBackend';
import {
  createLocalAuthService,
  type KeyValueStore,
} from '../src/auth/localAuthService';
import type { PhotoPicker } from '../src/camera/notePhoto';
import { setLanguage } from '../src/i18n';
import {
  QuoteInventoryError,
  type NearbyQuote,
  type QuoteDraft,
  type QuotesApi,
  type ResaleQuote,
} from '../src/state/quotes';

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

async function signedInApp(
  options: { samples?: boolean; quotesApi?: QuotesApi } = {},
) {
  const backend = createMockBackend({ stepMs: 10 });
  const sent: string[] = [];
  const spoken: string[] = [];
  const sendText = backend.transport.sendText;
  backend.transport.sendText = text => {
    sent.push(text);
    sendText(text);
  };
  await render(
    <App
      authService={memoryAuth()}
      backend={backend}
      pickPhoto={photo}
      recognizer={undefined}
      speaker={{ speak: text => spoken.push(text), stop: () => {} }}
      sampleQuotes={options.samples ?? false}
      quotesApi={options.quotesApi}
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
  return { sent, spoken, backend };
}

async function type(text: string) {
  await fireEvent.changeText(screen.getByTestId('type-input'), text);
  await fireEvent.press(screen.getByTestId('type-send'));
  await flush();
}

async function scanNote() {
  await fireEvent.press(screen.getByTestId('note-camera'));
  await fireEvent.press(screen.getByTestId('note-take-photo'));
  await flush();
}

async function openQuotes() {
  await fireEvent.press(screen.getByRole('button', { name: 'Menu kholo' }));
  await fireEvent.press(screen.getByTestId('menu-quotes'));
  await flush();
}

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

test('a read list asks "jodun ya order karun?" in the chat and out loud; "stock mein jod do" does it', async () => {
  const { sent, spoken } = await signedInApp();
  await scanNote();
  const ask = screen.getByText(/^Parchi mein 3 cheezein mili\./);
  expect(ask).toHaveTextContent(/1 dukaan mein nahi rakhte\./);
  expect(ask).toHaveTextContent(/Stock mein jodun ya order karun\?/);
  expect(spoken.some(s => s.startsWith('Parchi mein 3 cheezein mili.'))).toBe(
    true,
  );

  await type('stock mein jod do');
  expect(screen.getByText('stock mein jod do')).toBeTruthy(); // my message
  expect(screen.queryByTestId('note-card')).toBeNull();
  expect(screen.getByText(/^Stock mein jud gaya ✓/)).toBeTruthy();
  expect(sent).toEqual([]); // answered by the app, not sent to the agent
});

test('"order kar do" after a read list orders it; a request with an amount still goes to the agent', async () => {
  const { sent } = await signedInApp();
  await scanNote();
  await type('20 kilo cheeni order kar do');
  expect(sent).toEqual(['20 kilo cheeni order kar do']);
  expect(screen.getByTestId('note-card')).toBeTruthy();

  sent.length = 0;
  await type('order kar do');
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toBe('order kar do'); // the list, as the order request
  expect(screen.getByText('order kar do')).toBeTruthy();
});

test('"stock refill karo" lists what is low and asks the agent for the cheapest suppliers', async () => {
  const { sent } = await signedInApp();
  await type('stock refill karo');
  const reply = screen.getByText(/^Kam stock \(3\):/);
  expect(reply).toHaveTextContent(
    /• Aashirvaad Atta 5 kg: 6 packet bacha → 10 packet mangwana hai/,
  );
  expect(reply).toHaveTextContent(
    /Amul Taaza Toned Milk 1L: 12 L bacha → 30 L/,
  );
  expect(reply).toHaveTextContent(/Fortune Mustard Oil 1L: 7 L bacha → 13 L/);
  expect(reply).toHaveTextContent(/Sabse sasta supplier dhoond raha hoon…/);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/sabse sasta total chuno/);
  expect(sent[0]).toMatch(
    /10 packet Aashirvaad Atta 5 kg, 30 L Amul Taaza Toned Milk 1L, 13 L Fortune Mustard Oil 1L$/,
  );
});

test('refill with nothing low says the stock is fine and asks nobody', async () => {
  const { sent, backend } = await signedInApp();
  backend.rest.getInventory = async () => ({
    shop_id: 'x',
    total_count: 1,
    items: [
      {
        sku_id: 'a',
        name: 'Atta',
        unit: 'kg',
        current_qty: 50,
        reorder_threshold: 10,
        avg_daily_burn: 1,
      } as never,
    ],
  });
  await type('refill');
  expect(screen.getByText(/^Abhi koi cheez kam nahi hai/)).toBeTruthy();
  expect(sent).toEqual([]);
});

test('pending balance reads Khata and shows the payable total and account breakdown', async () => {
  const { sent, spoken, backend } = await signedInApp();
  await backend.rest.upsertKhataUser({
    user_name: 'Metro Traders',
    balance_due_inr: 750.5,
  });
  await backend.rest.upsertKhataUser({
    user_name: 'Sharma Store',
    party_type: 'shopkeeper',
    balance_due_inr: 1000,
  });
  const listKhata = jest.spyOn(backend.rest, 'listKhataUsers');
  await type('what is my pending balance?');

  const reply = screen.getByText(/^Aapka recorded pending balance/);
  expect(reply.props.children).toBe(
    'Aapka recorded pending balance ₹1,750.50 hai (supplier aur doosri dukaanon ko dena hai).\n' +
      '• Sharma Store: ₹1,000\n• Metro Traders: ₹750.50',
  );
  expect(listKhata).toHaveBeenCalledTimes(1);
  expect(sent).toEqual([]);
  expect(spoken.some(text => text.includes('₹1,750.50'))).toBe(true);
});

test('pending balance with an empty Khata reports zero', async () => {
  const { backend, sent } = await signedInApp();
  const listKhata = jest.spyOn(backend.rest, 'listKhataUsers');
  await type('pending balance');
  expect(
    screen.getByText(/^Aapka recorded pending balance ₹0 hai/),
  ).toBeTruthy();
  expect(listKhata).toHaveBeenCalledTimes(1);
  expect(sent).toEqual([]);
});

test('a failed balance lookup reports failure and a fresh question retries it', async () => {
  const { backend } = await signedInApp();
  const listKhata = jest.spyOn(backend.rest, 'listKhataUsers');
  listKhata.mockRejectedValueOnce(new Error('Network request failed'));
  await type('pending balance');
  expect(screen.getByText(/^Pending balance check nahi ho paaya/)).toBeTruthy();
  expect(screen.queryByText(/^Aapka recorded pending balance/)).toBeNull();

  await type('pending balance');
  expect(listKhata).toHaveBeenCalledTimes(2);
  expect(
    screen.getByText(/^Aapka recorded pending balance ₹0 hai/),
  ).toBeTruthy();
});

test('My offers: dictate (typed) → offer; a price above the supplier warns; sold; relist; change; delete', async () => {
  await signedInApp();
  await openQuotes();
  expect(screen.getByText(/Abhi koi offer nahi/)).toBeTruthy();

  await fireEvent.changeText(
    screen.getByTestId('quotes-type'),
    '20 litre sarson tel 150 rupaye litre, supplier 148',
  );
  await fireEvent.press(screen.getByTestId('quotes-type-send'));
  await flush();
  expect(screen.getByTestId('quote-not-cheaper')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('quote-price'), '141');
  expect(screen.getByTestId('quote-saving')).toHaveTextContent(/₹7\/L/);
  await fireEvent.press(screen.getByTestId('quote-save'));
  await flush();

  const id = screen
    .getAllByTestId(/^quote-card-/)[0]
    .props.testID.replace('quote-card-', '');
  expect(screen.getByTestId(`quote-compare-${id}`)).toHaveTextContent(
    'Supplier ₹148 — ₹7/L sasta',
  );
  await fireEvent.press(screen.getByTestId(`quote-status-${id}`));
  await flush();
  expect(screen.getByText('Mere offer (0)')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('quotes-sold-toggle'));
  await fireEvent.press(screen.getByTestId(`quote-status-${id}`));
  await flush();
  expect(screen.getByText('Mere offer (1)')).toBeTruthy();

  await fireEvent.press(screen.getByTestId(`quote-card-${id}`));
  await fireEvent.changeText(screen.getByTestId('quote-qty'), '10');
  await fireEvent.press(screen.getByTestId('quote-save'));
  await flush();
  expect(screen.getByText(/10 L uplabdh/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId(`quote-card-${id}`));
  await fireEvent.press(screen.getByTestId('quote-delete'));
  await flush();
  expect(screen.queryByTestId(`quote-card-${id}`)).toBeNull();
});

test('Nearby with no server support: labelled sample shops that can not be called', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await signedInApp({ samples: true });
  await openQuotes();
  await fireEvent.press(screen.getByTestId('quotes-tab-buy'));
  expect(screen.getByTestId('quotes-sample-banner')).toHaveTextContent(
    /sample dukaanein/,
  );
  expect(screen.getByText('Gupta Kirana')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('nearby-call-sample_gupta_atta'));
  expect(open).not.toHaveBeenCalled();
  open.mockRestore();
});

test('Nearby from the server: cheaper than the supplier; Call and WhatsApp open with the seller', async () => {
  const offer: NearbyQuote = {
    id: 'rq_9',
    shop_id: 'shop_gupta',
    item: 'Aashirvaad Atta',
    qty: 50,
    unit: 'kg',
    price: 430,
    supplier_price: 440,
    note: 'Shaam tak le jaayein',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    seller: {
      shop_id: 'shop_gupta',
      shop_name: 'Gupta Kirana',
      shopkeeper_name: 'Mohan Gupta',
      phone: '9876501234',
      city: 'Kolkata',
    },
  };
  const api: QuotesApi = {
    listMine: async () => [],
    save: async () => {
      throw new Error('not in this test');
    },
    remove: async () => {},
    listNearby: async () => ({ quotes: [offer], sample: false }),
  };
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await signedInApp({ quotesApi: api });
  await openQuotes();
  await fireEvent.press(screen.getByTestId('quotes-tab-buy'));
  expect(screen.queryByTestId('quotes-sample-banner')).toBeNull();
  expect(screen.getByTestId('nearby-compare-rq_9')).toHaveTextContent(
    'Supplier ₹440 — ₹10/kg sasta',
  );
  expect(screen.getByText('“Shaam tak le jaayein”')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('nearby-call-rq_9'));
  expect(open).toHaveBeenLastCalledWith('tel:+919876501234');
  await fireEvent.press(screen.getByTestId('nearby-whatsapp-rq_9'));
  const url = open.mock.calls[1][0];
  expect(url).toMatch(/^https:\/\/wa\.me\/919876501234\?text=/);
  expect(decodeURIComponent(url.split('text=')[1])).toBe(
    'Namaste Mohan Gupta ji, Parchi par aapka offer dekha: 50 kg Aashirvaad Atta ₹430 mein. Mujhe lena hai. — Sharma Kirana',
  );
  open.mockRestore();
});

const offlineApi = (calls: string[]): QuotesApi => ({
  listMine: async () => {
    calls.push('listMine');
    throw new Error('no network');
  },
  save: async () => {
    calls.push('save');
    throw new Error('no network');
  },
  remove: async () => {},
  listNearby: async () => {
    calls.push('listNearby');
    throw new Error('no network');
  },
});

test('offers are not fetched at app start, only when Quotes opens; unreachable → message and Try again', async () => {
  const calls: string[] = [];
  await signedInApp({ quotesApi: offlineApi(calls) });
  expect(calls).toEqual([]); // nothing on the startup path
  await openQuotes();
  expect(calls.sort()).toEqual(['listMine', 'listNearby']);
  expect(screen.getByTestId('quotes-load-failed')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('quotes-retry'));
  await flush();
  expect(calls).toHaveLength(4);
});

test('the chat does not make quotes: "atta extra hai, 430 rupaye kilo" goes to the agent, no offer card', async () => {
  const { sent } = await signedInApp();
  await type('Mere paas 50 kilo atta extra hai, 430 rupaye kilo');
  expect(sent).toEqual(['Mere paas 50 kilo atta extra hai, 430 rupaye kilo']);
  expect(screen.queryByTestId('quote-draft-card')).toBeNull();
});

test('Quotes page: a save that fails says so and keeps the form with what was typed', async () => {
  const calls: string[] = [];
  await signedInApp({ quotesApi: offlineApi(calls) });
  await openQuotes();
  await fireEvent.changeText(
    screen.getByTestId('quotes-type'),
    '50 kilo atta 430 rupaye kilo',
  );
  await fireEvent.press(screen.getByTestId('quotes-type-send'));
  await flush();
  await fireEvent.press(screen.getByTestId('quote-save'));
  await flush();
  expect(calls).toContain('save');
  expect(screen.getByTestId('quote-editor')).toBeTruthy(); // still open
  expect(screen.getByText(/kuch save nahi hua/)).toBeTruthy();
  expect(screen.getByTestId('quote-item').props.value).toBe('atta');
});

test.each([
  ['notFound', /Inventory mein ye item nahi mila/],
  ['ambiguous', /Inventory mein ek se zyada item mile/],
] as const)(
  'Quotes page: %s inventory match keeps the editor open with guidance',
  async (reason, message) => {
    const api: QuotesApi = {
      listMine: async () => [],
      listNearby: async () => ({ quotes: [], sample: false }),
      remove: async () => {},
      save: async draft => {
        throw new QuoteInventoryError(reason, draft.item);
      },
    };
    await signedInApp({ quotesApi: api });
    await openQuotes();
    await fireEvent.changeText(
      screen.getByTestId('quotes-type'),
      '2 packet atta 250 rupaye',
    );
    await fireEvent.press(screen.getByTestId('quotes-type-send'));
    await flush();
    await fireEvent.press(screen.getByTestId('quote-save'));
    await flush();
    expect(screen.getByTestId('quote-editor')).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByTestId('quote-item').props.value).toBe('atta');
  },
);

test('Quotes editor keeps the saved SKU for quantity edits but clears it when the item changes', async () => {
  const offer: ResaleQuote = {
    id: 'rq_1',
    sku_id: 'atta_5kg',
    shop_id: 'shop_a',
    item: 'Atta',
    qty: 2,
    unit: 'packet',
    price: 250,
    supplier_price: null,
    note: '',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const save = jest.fn(
    async (draft: QuoteDraft): Promise<ResaleQuote> => ({
      ...offer,
      ...draft,
      id: offer.id,
    }),
  );
  await signedInApp({
    quotesApi: {
      listMine: async () => [offer],
      listNearby: async () => ({ quotes: [], sample: false }),
      remove: async () => {},
      save,
    },
  });
  await openQuotes();
  await fireEvent.press(screen.getByTestId('quote-card-rq_1'));
  await fireEvent.changeText(screen.getByTestId('quote-qty'), '3');
  await fireEvent.press(screen.getByTestId('quote-save'));
  await flush();
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sku_id: 'atta_5kg',
      qty: 3,
    }),
  );

  await fireEvent.press(screen.getByTestId('quote-card-rq_1'));
  await fireEvent.changeText(screen.getByTestId('quote-item'), 'Oil');
  await fireEvent.press(screen.getByTestId('quote-save'));
  await flush();
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sku_id: undefined,
      item: 'Oil',
    }),
  );
});
