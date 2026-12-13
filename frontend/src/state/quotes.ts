/**
 * Resale quotes: a kirana shop offers its surplus to other kirana shops nearby
 * ("Mere paas 50 kilo atta extra hai, 430 rupaye kilo — supplier 440 de raha
 * hai"). Shops in the same city see each other's offers and call or WhatsApp
 * the seller.
 *
 * Offers live on the server (resale_quotes) so other shops can see them.
 * Older backends without these routes fall back to phone storage and labelled
 * nearby samples.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { InventoryResponse, SKU } from '../api/protocol';
import { log } from '../log';
import { matchSku } from './noteEdit';

/** Who is selling: shown on an offer so a buyer can reach them. */
export interface Seller {
  shop_id: string;
  shop_name: string;
  shopkeeper_name: string;
  phone: string;
  city: string;
}

export interface ResaleQuote {
  id: string;
  sku_id?: string;
  shop_id: string;
  item: string;
  /** How much is on offer. */
  qty: number;
  unit: string;
  /** The seller's price per unit, in rupees. */
  price: number;
  /** What suppliers charge per unit, for comparison (optional). */
  supplier_price: number | null;
  note: string;
  status: 'active' | 'sold';
  created_at: string;
  updated_at: string;
}

/** Another shop's offer, with who to call. */
export interface NearbyQuote extends ResaleQuote {
  seller: Seller;
}

/** An offer before it's saved (from voice or the form). */
export interface QuoteDraft {
  id?: string;
  sku_id?: string;
  item: string;
  qty: number;
  unit: string;
  price: number;
  supplier_price: number | null;
  note: string;
}

export const emptyDraft = (): QuoteDraft => ({
  item: '',
  qty: 0,
  unit: 'kg',
  price: 0,
  supplier_price: null,
  note: '',
});

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The whole offer's worth at the seller's price. */
export const quoteValue = (q: Pick<QuoteDraft, 'qty' | 'price'>) =>
  round2(q.qty * q.price);

/** Rupees per unit below the comparison price (0 or less: not cheaper). */
export const savingPerUnit = (price: number, compareWith: number | null) =>
  compareWith && compareWith > 0 ? round2(compareWith - price) : 0;

/**
 * What this shop pays its supplier for one unit of an offer, from its stock
 * item: ₹235 for a 5 kg packet → ₹47 per kg. null when the units don't
 * convert (then no comparison is shown rather than a wrong one).
 */
export function costPerUnit(
  sku: { unit: string; pack_size: number; last_cost_price: number },
  unit: string,
): number | null {
  const cost = sku.last_cost_price;
  if (!(cost > 0)) return null;
  const want = unit.trim().toLowerCase();
  const have = sku.unit.trim().toLowerCase();
  const pack = sku.pack_size > 0 ? sku.pack_size : 1;
  if (want === have) return cost;
  const weightOrVolume: Record<string, [string, number]> = {
    kg: ['kg', 1],
    g: ['kg', 0.001],
    l: ['l', 1],
    ml: ['l', 0.001],
  };
  const w = weightOrVolume[want];
  const h = weightOrVolume[have];
  if (w && h) return w[0] === h[0] ? round2((cost * w[1]) / h[1]) : null;
  // Sold by the packet: a 5 kg packet's price → price per kg.
  if (w && (have === 'packet' || have === 'piece') && pack > 1) {
    return round2((cost * w[1]) / pack);
  }
  return null;
}

/** What's still needed before an offer can be saved. */
export function missingFields(
  d: Pick<QuoteDraft, 'item' | 'qty' | 'price'>,
): ('item' | 'qty' | 'price')[] {
  const out: ('item' | 'qty' | 'price')[] = [];
  if (!d.item.trim()) out.push('item');
  if (!(d.qty > 0)) out.push('qty');
  if (!(d.price > 0)) out.push('price');
  return out;
}

export interface NearbyResult {
  quotes: NearbyQuote[];
  /** Examples, not real shops (the server can't share offers yet). */
  sample: boolean;
}

export interface QuotesApi {
  listMine(): Promise<ResaleQuote[]>;
  /** Create (no id) or update (id); returns it as saved. */
  save(
    draft: QuoteDraft & { status?: ResaleQuote['status'] },
  ): Promise<ResaleQuote>;
  remove(id: string): Promise<void>;
  /** Active offers from other shops in the same city. */
  listNearby(): Promise<NearbyResult>;
}

type KeyValue = Pick<typeof AsyncStorage, 'getItem' | 'setItem'>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Example offers from made-up shops in the user's city, labelled "Sample". */
export function sampleNearby(city: string, now: Date): NearbyQuote[] {
  const at = (hoursAgo: number) =>
    new Date(now.getTime() - (hoursAgo * DAY_MS) / 24).toISOString();
  const offer = (
    id: string,
    seller: [string, string, string],
    hoursAgo: number,
    item: string,
    qty: number,
    unit: string,
    price: number,
    supplier_price: number,
    note = '',
  ): NearbyQuote => ({
    id: `sample_${id}`,
    shop_id: `sample_shop_${id}`,
    item,
    qty,
    unit,
    price,
    supplier_price,
    note,
    status: 'active',
    created_at: at(hoursAgo),
    updated_at: at(hoursAgo),
    seller: {
      shop_id: `sample_shop_${id}`,
      shop_name: seller[0],
      shopkeeper_name: seller[1],
      phone: seller[2],
      city,
    },
  });
  return [
    offer(
      'gupta_atta',
      ['Gupta Kirana', 'Mohan Gupta', '9000000001'],
      2,
      'Aashirvaad Atta',
      50,
      'kg',
      43,
      44,
      'Pickup by evening',
    ),
    offer(
      'durga_tel',
      ['Maa Durga Stores', 'Sunita Devi', '9000000002'],
      5,
      'Fortune Mustard Oil',
      20,
      'L',
      141,
      148,
    ),
    offer(
      'balaji_cheeni',
      ['Balaji Traders', 'Ravi Agarwal', '9000000003'],
      9,
      'Cheeni',
      30,
      'kg',
      41,
      43,
    ),
    offer(
      'sharma_tea',
      ['Sharma General Store', 'Anil Sharma', '9000000004'],
      26,
      'Tata Tea Gold 250g',
      24,
      'packet',
      118,
      125,
    ),
  ];
}

/**
 * The shop's own offers on the phone (key per shop), and sample nearby
 * offers when `samples` (the server can't share real ones yet).
 */
export function createLocalQuotesApi(
  shopId: string,
  city: string,
  options: { storage?: KeyValue; now?: () => Date; samples?: boolean } = {},
): QuotesApi {
  const storage = options.storage ?? AsyncStorage;
  const now = options.now ?? (() => new Date());
  const key = `parchi.resale.v1.${shopId}`;
  const read = async (): Promise<ResaleQuote[]> => {
    const raw = await storage.getItem(key);
    return raw ? (JSON.parse(raw) as ResaleQuote[]) : [];
  };
  const write = (quotes: ResaleQuote[]) =>
    storage.setItem(key, JSON.stringify(quotes));
  let n = 0;
  return {
    listMine: read,
    async save(draft) {
      const quotes = await read();
      const stamp = now().toISOString();
      const existing = draft.id
        ? quotes.find(q => q.id === draft.id)
        : undefined;
      const fields = {
        item: draft.item.trim(),
        qty: draft.qty,
        unit: draft.unit.trim(),
        price: draft.price,
        supplier_price: draft.supplier_price,
        note: draft.note.trim(),
      };
      const saved: ResaleQuote = existing
        ? {
            ...existing,
            ...fields,
            status: draft.status ?? existing.status,
            updated_at: stamp,
          }
        : {
            id: `rq_${now().getTime().toString(36)}_${++n}`,
            shop_id: shopId,
            ...fields,
            status: draft.status ?? 'active',
            created_at: stamp,
            updated_at: stamp,
          };
      await write(
        existing
          ? quotes.map(q => (q.id === saved.id ? saved : q))
          : [saved, ...quotes],
      );
      return saved;
    },
    async remove(id) {
      await write((await read()).filter(q => q.id !== id));
    },
    listNearby: async () => ({
      quotes: options.samples ? sampleNearby(city, now()) : [],
      sample: true,
    }),
  };
}

/** The server said the endpoint is unavailable. */
class NotOnServer extends Error {}

export class QuoteInventoryError extends Error {
  constructor(readonly reason: 'notFound' | 'ambiguous', item: string) {
    super(
      reason === 'ambiguous'
        ? `Multiple inventory items match '${item}'; use the exact inventory name`
        : `No matching inventory SKU found for '${item}'`,
    );
  }
}

function quoteSku(draft: QuoteDraft, inventory: SKU[]): SKU {
  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const query = normalize(draft.item);
  const exact = inventory.filter(sku =>
    [sku.sku_id, sku.name, ...sku.aliases].some(
      name => normalize(name) === query,
    ),
  );
  // Unlike note matching, a quote must not discard pack sizes such as "5kg".
  const numbers: string[] = draft.item.match(/\d+(?:\.\d+)?/g) ?? [];
  const candidates = draft.sku_id
    ? inventory.filter(sku => sku.sku_id === draft.sku_id)
    : exact.length > 0
    ? exact
    : inventory.filter(
        sku =>
          matchSku(draft.item, [sku]) !== null &&
          [sku.name, ...sku.aliases].some(name => {
            const sizes: string[] = name.match(/\d+(?:\.\d+)?/g) ?? [];
            return numbers.every(number => sizes.includes(number));
          }),
      );
  if (candidates.length === 1) return candidates[0];
  const error = new QuoteInventoryError(
    candidates.length > 1 ? 'ambiguous' : 'notFound',
    draft.item,
  );
  log.warn('quotes', error.message);
  throw error;
}

/** The server didn't answer in time, or there's no network. */
export class QuotesUnreachable extends Error {}

/** A quotes call gives up after this long rather than leave the screen waiting. */
export const QUOTES_TIMEOUT_MS = 8000;

/**
 * Fetch inventory before each save and attach its SKU ID. Only a missing
 * collection GET on an unproven backend may enable the legacy local fallback;
 * a rejected write must never look like a locally successful save.
 */
export function createRestQuotesApi(
  apiUrl: string,
  shopId: string,
  fallback: QuotesApi,
  fetchFn: typeof fetch = (...args) => fetch(...args),
  timeoutMs = QUOTES_TIMEOUT_MS,
): QuotesApi {
  const base = `${apiUrl.replace(/\/+$/, '')}/api/v1/shops/${encodeURIComponent(
    shopId,
  )}`;
  let onServer: boolean | null = null; // unknown until the first call
  let warned = false;

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const method = init?.method ?? 'GET';
    const abort = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let response: Response;
    try {
      response = await Promise.race([
        fetchFn(`${base}${path}`, {
          ...init,
          signal: abort.signal,
          headers: { 'Content-Type': 'application/json', ...init?.headers },
        }),
        // Also settle ourselves: some fetch implementations ignore the signal.
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            abort.abort();
            reject(new Error('timeout'));
          }, timeoutMs);
        }),
      ]);
    } catch (error) {
      const why = timedOut
        ? `no answer in ${timeoutMs / 1000} s`
        : error instanceof Error
        ? error.message
        : String(error);
      log.warn('quotes', `${method} ${path} → ${why}`);
      throw new QuotesUnreachable(`${method} ${path}: ${why}`);
    } finally {
      clearTimeout(timer);
    }
    if (
      method === 'GET' &&
      path === '/resale-quotes' &&
      onServer !== true &&
      (response.status === 404 || response.status === 405)
    ) {
      throw new NotOnServer(`${method} ${path} → ${response.status}`);
    }
    if (!response.ok) {
      const reason = (await response.text().catch(() => '')).slice(0, 200);
      log.error(
        'quotes',
        `${method} ${path} → ${response.status}${reason ? `: ${reason}` : ''}`,
      );
      throw new Error(
        `${method} ${path} failed: ${response.status}${
          reason ? `: ${reason}` : ''
        }`,
      );
    }
    return response.status === 204
      ? (undefined as T)
      : ((await response.json()) as T);
  }

  /** Server first; on "no such endpoint", phone storage (once known, stays there). */
  async function either<T>(
    server: () => Promise<T>,
    local: () => Promise<T>,
  ): Promise<T> {
    if (onServer === false) return local();
    try {
      const result = await server();
      onServer = true;
      return result;
    } catch (error) {
      if (!(error instanceof NotOnServer)) throw error;
      if (!warned) {
        warned = true;
        log.warn(
          'quotes',
          `resale quotes are unavailable on this backend (${error.message}): ` +
            'using phone storage and nearby samples',
        );
      }
      onServer = false;
      return local();
    }
  }

  return {
    listMine: () =>
      either(
        async () =>
          (await call<{ quotes: ResaleQuote[] }>('/resale-quotes')).quotes,
        () => fallback.listMine(),
      ),
    save: draft =>
      either(
        async () => {
          const inventory = await call<InventoryResponse>('/inventory');
          const sku = quoteSku(draft, inventory.items);
          return call<ResaleQuote>(
            draft.id
              ? `/resale-quotes/${encodeURIComponent(draft.id)}`
              : '/resale-quotes',
            {
              method: draft.id ? 'PUT' : 'POST',
              body: JSON.stringify({ ...draft, sku_id: sku.sku_id }),
            },
          );
        },
        () => fallback.save(draft),
      ),
    remove: id =>
      either(
        () =>
          call<void>(`/resale-quotes/${encodeURIComponent(id)}`, {
            method: 'DELETE',
          }),
        () => fallback.remove(id),
      ),
    listNearby: () =>
      either(
        async () => ({
          quotes: (
            await call<{ quotes: NearbyQuote[] }>('/resale-quotes/nearby')
          ).quotes,
          sample: false,
        }),
        () => fallback.listNearby(),
      ),
  };
}

// ---- voice: "50 kilo atta extra hai, 430 rupaye kilo, supplier 440 de raha hai" ----

const QUOTE_WORDS =
  /\b(quote|quotes|quotation|kotation|surplus|extra maal|bechna|bechni|bechna hai|sell|offer)\b|कोटेशन|बेचना|सरप्लस|কোটেশন/;

const EXTRA =
  /\b(extra|zyada|jyada|faltu|bacha hua|surplus)\b|ज़्यादा|ज्यादा|फालतू|বাড়তি/;
const PRICED = /\d|rupa|rupe|\brs\b|₹|\bper\b|रुपये|টাকা/;
const ORDERING = /\b(order|mangwa|mangwao|mangao|manga do|bhejo|kharid)/;

/**
 * "Atta surplus bechna hai …", "quote banao …", or something extra with a
 * price ("50 kilo atta extra hai, 430 rupaye kilo"): a new resale offer. Not
 * an order ("extra cheeni order karo").
 */
export function asksForQuote(text: string): boolean {
  const said = text.toLowerCase();
  if (ORDERING.test(said)) return false;
  return QUOTE_WORDS.test(said) || (EXTRA.test(said) && PRICED.test(said));
}

interface QuoteLine {
  name: string;
  qty: number;
  unit: string;
  rate: number;
}

const UNITS: Record<string, string> = {
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  किलो: 'kg',
  কেজি: 'kg',
  g: 'g',
  gm: 'g',
  gram: 'g',
  grams: 'g',
  ग्राम: 'g',
  গ্রাম: 'g',
  l: 'L',
  ltr: 'L',
  litre: 'L',
  liter: 'L',
  litres: 'L',
  लीटर: 'L',
  লিটার: 'L',
  ml: 'ml',
  packet: 'packet',
  packets: 'packet',
  pkt: 'packet',
  pack: 'packet',
  पैकेट: 'packet',
  প্যাকেট: 'packet',
  piece: 'piece',
  pieces: 'piece',
  pc: 'piece',
  pcs: 'piece',
  नग: 'piece',
  পিস: 'piece',
  dozen: 'dozen',
  darjan: 'dozen',
  दर्जन: 'dozen',
  bori: 'bori',
  bag: 'bori',
  बोरी: 'bori',
};

/** Words around the numbers that aren't part of the item's name. */
const FILLER = new Set(
  (
    'rupaye rupaiye rupay rupees rupee rs inr ₹ per prati ka ki ke ko rate bhav bhaav ' +
    'daam at @ each har wala wali quote quotation banao bana do de dena dijiye likho ' +
    'likh make create new naya for liye lie a an the of me mein hai hain i want wants ' +
    'need to give please pls mujhe hume humein chahiye chaiye lena lo send bhejo ' +
    'mere mera meri paas pass hamare extra surplus bachi bacha zyada jyada sell bechna ' +
    'bechni bechunga bech raha rahi rahe de dete deta have got available ' +
    'रुपये रुपए का की के में चाहिए मुझे मेरे पास है दे रहा रही बेचना टाका টাকা করে চাই'
  ).split(' '),
);

/** Number words a speech recogniser may write out ("das kilo", "dhai sau"). */
const NUMBER_WORDS: Record<string, number> = {
  ek: 1,
  one: 1,
  do: 2,
  two: 2,
  teen: 3,
  three: 3,
  char: 4,
  chaar: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  five: 5,
  chhe: 6,
  che: 6,
  six: 6,
  saat: 7,
  seven: 7,
  aath: 8,
  eight: 8,
  nau: 9,
  nine: 9,
  das: 10,
  ten: 10,
  gyarah: 11,
  barah: 12,
  twelve: 12,
  pandrah: 15,
  fifteen: 15,
  bees: 20,
  twenty: 20,
  pachchis: 25,
  pachis: 25,
  tees: 30,
  thirty: 30,
  chalis: 40,
  forty: 40,
  pachas: 50,
  fifty: 50,
  sau: 100,
  hundred: 100,
  dedh: 1.5,
  dhai: 2.5,
  sava: 1.25,
  adha: 0.5,
  aadha: 0.5,
  एक: 1,
  दो: 2,
  तीन: 3,
  चार: 4,
  पांच: 5,
  पाँच: 5,
  दस: 10,
  बीस: 20,
  पचास: 50,
  सौ: 100,
};
const MULTIPLIERS: Record<string, number> = {
  sau: 100,
  hundred: 100,
  सौ: 100,
  hazaar: 1000,
  hazar: 1000,
  thousand: 1000,
  हज़ार: 1000,
};

const NUMBER = /^\d+(?:[.,]\d+)?$/;
const toNumber = (t: string) => Number(t.replace(',', '.'));

/** Words that mark the number next to them as a price. */
const RATE_BEFORE = new Set([
  '₹',
  '@',
  'at',
  'rate',
  'bhav',
  'bhaav',
  'daam',
  'rs',
]);
const RATE_AFTER =
  /^(rupa|rupe|rs|₹|inr|ka|ki|ke|per|prati|each|रुप|का|की|के|টাকা|টাকায়)/;

/** "10kg" → "10 kg", "₹45" → "₹ 45", "45/-" → "45", "१०" → "10". */
function tokens(segment: string): string[] {
  const raw = segment
    .toLowerCase()
    .replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966))
    .replace(/[০-৯]/g, d => String(d.charCodeAt(0) - 0x9e6))
    .replace(/₹\s*/g, ' ₹ ')
    .replace(/@/g, ' @ ')
    .replace(/(\d)\s*\/-/g, '$1')
    .replace(/(\d)([a-zऀ-ॿঀ-৿]+)/g, '$1 $2')
    .split(/[\s:]+/)
    .filter(Boolean);
  // Spoken numbers → digits: "dhai sau" → 250, "das" → 10. ("do" is also "give":
  // only a number when a unit follows.)
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i];
    const word = NUMBER_WORDS[w];
    const isNum = NUMBER.test(w);
    if (word === undefined && !isNum) {
      out.push(w);
      continue;
    }
    if (w === 'do' && !UNITS[raw[i + 1] ?? '']) {
      out.push(w);
      continue;
    }
    let n = isNum ? toNumber(w) : word;
    if (MULTIPLIERS[w]) n = MULTIPLIERS[w];
    while (MULTIPLIERS[raw[i + 1] ?? ''] && !MULTIPLIERS[w]) {
      n *= MULTIPLIERS[raw[++i]];
    }
    out.push(String(n));
  }
  return out;
}

function parseLine(segment: string): QuoteLine | null {
  const words = tokens(segment);
  const at = words.map((w, i) => i).filter(i => NUMBER.test(words[i]));
  if (at.length === 0) return null;

  /** A unit for the quantity ("10 kg"), not the price ("per kg"). */
  const isQtyUnit = (i: number) =>
    Boolean(UNITS[words[i]]) &&
    !/^(per|prati|har|each|ka|ki)$/.test(words[i - 1] ?? '');
  const isRate = (i: number) =>
    RATE_BEFORE.has(words[i - 1] ?? '') || RATE_AFTER.test(words[i + 1] ?? '');
  const isQty = (i: number) => isQtyUnit(i + 1);

  const unitAt = words.findIndex((w, i) => isQtyUnit(i));
  let qtyAt = -1;
  let rateAt = -1;
  if (at.length === 1) {
    if (isRate(at[0]) && !isQty(at[0])) rateAt = at[0];
    else qtyAt = at[0];
  } else {
    // No "10 kg" right together: the number closest to the unit word.
    const nearUnit = [...at]
      .filter(i => !isRate(i))
      .sort((a, b) =>
        unitAt < 0 ? a - b : Math.abs(a - unitAt) - Math.abs(b - unitAt),
      )[0];
    qtyAt = at.find(isQty) ?? nearUnit ?? at[0];
    rateAt =
      at.find(i => i !== qtyAt && isRate(i)) ?? at.find(i => i !== qtyAt) ?? -1;
  }
  const name = words
    .filter((w, i) => {
      if (i === qtyAt || i === rateAt || NUMBER.test(w)) return false;
      if (UNITS[w]) return false; // "10 kg", "per kilo"
      return !FILLER.has(w);
    })
    .join(' ')
    .trim();
  if (!name) return null;
  return {
    name,
    qty: qtyAt >= 0 ? toNumber(words[qtyAt]) : 0,
    // "250 per kg" with no quantity: the price's unit is still the item's unit.
    unit:
      UNITS[words[unitAt >= 0 ? unitAt : words.findIndex(w => UNITS[w])]] ?? '',
    rate: rateAt >= 0 ? toNumber(words[rateAt]) : 0,
  };
}

/** "supplier 440 de raha hai", "supplier ka rate ₹440": what suppliers charge. */
const SUPPLIER =
  /(?:^|\s)(?:supplier|suppliers|wholesaler|wholesale|distributor|company|mandi|सप्लायर|থোক)(?=\s|$)[^\d₹०-९]*₹?\s*([\d०-९]+(?:[.,]\d+)?)/i;

const digits = (t: string) =>
  t.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966));

/**
 * A dictated offer → one draft per item said (the form opens with the first to
 * check). A supplier price said on its own applies to the item before it.
 */
export function parseQuoteSpeech(text: string): QuoteDraft[] {
  const body = text
    .replace(QUOTE_WORDS, ' ')
    .replace(/\b(banao|bana do|likho)\b/gi, ' ');
  const drafts: QuoteDraft[] = [];
  for (const raw of body.split(/,|;|\n|\baur\b|\band\b|\bphir\b|और|এবং|।/i)) {
    let segment = raw;
    let supplier: number | null = null;
    const m = SUPPLIER.exec(segment);
    if (m) {
      supplier = Number(digits(m[1]).replace(',', '.'));
      segment = segment.replace(m[0], ' ');
    }
    const line = parseLine(segment);
    if (line) {
      drafts.push({
        item: line.name,
        qty: line.qty,
        unit: line.unit,
        price: line.rate,
        supplier_price: supplier,
        note: '',
      });
    } else if (drafts.length > 0) {
      // Said on its own ("…, 430 rupaye kilo, supplier 440"): the item before.
      const last = drafts[drafts.length - 1];
      if (supplier !== null) last.supplier_price = supplier;
      const n = tokens(segment).find(w => NUMBER.test(w));
      if (n !== undefined) {
        if (!(last.price > 0)) last.price = toNumber(n);
        else if (!(last.qty > 0)) last.qty = toNumber(n);
      }
    }
  }
  return drafts;
}
