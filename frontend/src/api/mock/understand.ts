/**
 * The mock's "understanding" of a sentence: a small rule-based stand-in for
 * Gemini so the demo runs with no server. Handles the demo intents only:
 *   order:  "Mishra Traders ko 10 kilo rice order kar do", "20 kilo cheeni order kar do"
 *   stock:  "Atta kitna bacha hai?"
 *   udhaar: "Ramesh ka 200 udhaar likho"
 *   yes/no while an order waits for confirmation.
 * Prices for cheeni, tel, atta and dal match the backend seed; rice is mock-only.
 */
import type { OrderDraft, PreferredChannel } from '../protocol';
import { SHOP_ID } from './fixtures';

export interface CatalogItem {
  sku_id: string;
  sku_name: string;
  /** How Parchi says it in a reply. */
  say: string;
  unit: string;
  /** Spoken unit: "kilo", "litre", "packet". */
  unitSay: string;
  /** Words that mean this item, Latin and Devanagari/Bengali (speech-to-text may give either). */
  aliases: readonly string[];
  unit_price_inr: number;
  last_price_inr: number;
  /** Cheapest supplier, used when the shopkeeper doesn't name one. */
  supplier: string;
  stockSkuId?: string;
}

export const CATALOG: CatalogItem[] = [
  {
    sku_id: 'cheeni_1kg',
    sku_name: 'Sugar / Cheeni',
    say: 'cheeni',
    unit: 'kg',
    unitSay: 'kilo',
    aliases: ['cheeni', 'chini', 'sugar', 'shakkar', 'चीनी', 'शक्कर', 'চিনি'],
    unit_price_inr: 42,
    last_price_inr: 44,
    supplier: 'Gupta Traders',
    stockSkuId: 'cheeni_1kg',
  },
  {
    sku_id: 'miniket_rice_1kg',
    sku_name: 'Chawal / Rice',
    say: 'chawal',
    unit: 'kg',
    unitSay: 'kilo',
    aliases: ['chawal', 'chaawal', 'rice', 'basmati', 'चावल', 'राइस', 'চাল'],
    unit_price_inr: 58,
    last_price_inr: 62,
    supplier: 'Gupta Traders',
  },
  {
    sku_id: 'mustard_oil_1l',
    sku_name: 'Fortune Mustard Oil 1L',
    say: 'sarson tel',
    unit: 'L',
    unitSay: 'litre',
    aliases: ['tel', 'oil', 'sarson', 'sarso', 'तेल', 'সরষে', 'তেল'],
    unit_price_inr: 141,
    last_price_inr: 148,
    supplier: 'Sharma Wholesale',
    stockSkuId: 'mustard_oil_1l',
  },
  {
    sku_id: 'atta_5kg',
    sku_name: 'Aashirvaad Atta 5 kg',
    say: 'atta',
    unit: 'packet',
    unitSay: 'packet',
    aliases: ['atta', 'aata', 'आटा', 'আটা'],
    unit_price_inr: 226,
    last_price_inr: 232,
    supplier: 'Sharma Wholesale',
    stockSkuId: 'atta_5kg',
  },
  {
    sku_id: 'chana_dal_1kg',
    sku_name: 'Chana Dal 1 kg',
    say: 'chana dal',
    unit: 'kg',
    unitSay: 'kilo',
    aliases: ['dal', 'daal', 'दाल', 'ডাল'],
    unit_price_inr: 79,
    last_price_inr: 82,
    supplier: 'Gupta Traders',
    stockSkuId: 'chana_dal_1kg',
  },
];

const KNOWN_CHANNEL: Record<string, PreferredChannel> = {
  'Gupta Traders': 'call',
  'Sharma Wholesale': 'whatsapp',
};

// "do"/"दो" (two) is left out: it is also the "give" in "kar do".
const NUMBER_WORDS: Record<string, number> = {
  ek: 1,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  das: 10,
  dus: 10,
  pandrah: 15,
  bees: 20,
  pachees: 25,
  tees: 30,
  pachaas: 50,
  एक: 1,
  तीन: 3,
  चार: 4,
  पांच: 5,
  पाँच: 5,
  दस: 10,
  पंद्रह: 15,
  बीस: 20,
  पचास: 50,
};

/** Words that make a supplier name: "<name> traders". */
const SUPPLIER_SUFFIX: Record<string, string> = {
  traders: 'Traders',
  trader: 'Traders',
  wholesale: 'Wholesale',
  store: 'Store',
  stores: 'Stores',
  bhandar: 'Bhandar',
  enterprises: 'Enterprises',
  agency: 'Agency',
  ट्रेडर्स: 'Traders',
  ट्रेडर: 'Traders',
  होलसेल: 'Wholesale',
  स्टोर: 'Store',
  भंडार: 'Bhandar',
  ট্রেডার্স: 'Traders',
  ট্রেডার: 'Traders',
};

/** Common supplier surnames as the Hindi recogniser writes them. */
const NAME_LATIN: Record<string, string> = {
  मिश्रा: 'Mishra',
  मिश्र: 'Mishra',
  गुप्ता: 'Gupta',
  शर्मा: 'Sharma',
  वर्मा: 'Verma',
  अग्रवाल: 'Agarwal',
  जैन: 'Jain',
  सिंह: 'Singh',
  মিশ্র: 'Mishra',
  গুপ্তা: 'Gupta',
};

const ORDER_WORDS = [
  'order',
  'ऑर्डर',
  'आर्डर',
  'অর্ডার',
  'chahiye',
  'चाहिए',
  'bol',
  'बोल',
  'বলো',
];
const ORDER_PREFIXES = [
  'mangwa',
  'mangao',
  'मंगवा',
  'मँगवा',
  'मंगा',
  'bhejo',
  'भेजो',
];
const YES_WORDS = [
  'haan',
  'han',
  'ha',
  'haa',
  'yes',
  'confirm',
  'हाँ',
  'हां',
  'हा',
  'হ্যাঁ',
];
const YES_PHRASES = [
  'bhej do',
  'kar do',
  'theek hai',
  'thik hai',
  'भेज दो',
  'कर दो',
  'ठीक है',
  'পাঠাও',
];
const NO_WORDS = [
  'nahi',
  'nahin',
  'mat',
  'no',
  'cancel',
  'ruko',
  'नहीं',
  'नही',
  'मत',
  'রুকো',
  'না',
];
const STOCK_WORDS = [
  'kitna',
  'kitni',
  'bacha',
  'bachi',
  'stock',
  'कितना',
  'कितनी',
  'बचा',
  'बची',
  'স্টক',
];
const UDHAAR_WORDS = [
  'udhaar',
  'udhar',
  'khata',
  'likho',
  'likh',
  'उधार',
  'खाता',
  'लिखो',
  'लिख',
  'ধার',
];

const titleCase = (s: string) => s.replace(/\b[a-z]/g, c => c.toUpperCase());

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '') || 'supplier';

export type Intent =
  | { kind: 'order'; item: CatalogItem; qty: number; supplier: string | null }
  | { kind: 'stock'; item: CatalogItem }
  | { kind: 'udhaar'; name: string; amount: number }
  | { kind: 'yes' }
  | { kind: 'no' }
  | { kind: 'unknown' };

function quantity(tokens: string[]): number | null {
  for (const t of tokens) {
    const n = /^(\d+(?:\.\d+)?)/.exec(t);
    if (n) return Number(n[1]);
  }
  const word = tokens.find(t => t in NUMBER_WORDS);
  return word ? NUMBER_WORDS[word] : null;
}

function supplierName(tokens: string[]): string | null {
  const i = tokens.findIndex((t, k) => k > 0 && t in SUPPLIER_SUFFIX);
  if (i < 1) return null;
  const name = tokens[i - 1];
  const latin =
    NAME_LATIN[name] ?? (/^[a-z]+$/.test(name) ? titleCase(name) : name);
  return `${latin} ${SUPPLIER_SUFFIX[tokens[i]]}`;
}

export function understand(
  text: string,
  awaitingConfirmation: boolean,
): Intent {
  const lower = text.toLowerCase().trim();
  const tokens = lower.split(/[\s,.?!।]+/).filter(Boolean);
  const has = (words: readonly string[]) => tokens.some(t => words.includes(t));
  const phrase = lower.replace(/[,.?!।]/g, ' ').replace(/\s+/g, ' ');

  const item = CATALOG.find(c => has(c.aliases));
  const isOrder =
    has(ORDER_WORDS) ||
    tokens.some(t => ORDER_PREFIXES.some(p => t.startsWith(p)));

  if (item && isOrder) {
    return {
      kind: 'order',
      item,
      qty: quantity(tokens) ?? 10,
      supplier: supplierName(tokens),
    };
  }
  if (awaitingConfirmation) {
    if (has(NO_WORDS)) return { kind: 'no' };
    if (has(YES_WORDS) || YES_PHRASES.some(p => phrase.includes(p)))
      return { kind: 'yes' };
  }
  if (item && has(STOCK_WORDS)) return { kind: 'stock', item };
  if (has(UDHAAR_WORDS)) {
    const k = tokens.findIndex(t =>
      ['ka', 'ki', 'ke', 'ko', 'का', 'की', 'के', 'को'].includes(t),
    );
    const name = k > 0 ? tokens[k - 1] : 'grahak';
    return {
      kind: 'udhaar',
      name:
        NAME_LATIN[name] ?? (/^[a-z]+$/.test(name) ? titleCase(name) : name),
      amount: quantity(tokens) ?? 0,
    };
  }
  return { kind: 'unknown' };
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Parchi's spoken reply for a staged order (Hinglish, like the backend's). */
export function orderReply(intent: Extract<Intent, { kind: 'order' }>): string {
  const { item, qty } = intent;
  const total = item.unit_price_inr * qty;
  const savings = (item.last_price_inr - item.unit_price_inr) * qty;
  if (intent.supplier) {
    return `${intent.supplier} ko ${qty} ${item.unitSay} ${
      item.say
    } ka order taiyaar hai, ${inr(item.unit_price_inr)} ${
      item.unitSay
    }, total ${inr(total)}. Confirm kar doon?`;
  }
  return `${item.supplier} se ${qty} ${item.unitSay} ${item.say} ${inr(
    item.unit_price_inr,
  )} ${item.unitSay}, total ${inr(total)}. Pichli baar se ${inr(
    savings,
  )} sasta. Order bhej doon?`;
}

export function buildOrderDraft(
  draftId: string,
  intent: Extract<Intent, { kind: 'order' }>,
  now: Date = new Date(),
): OrderDraft {
  const { item, qty } = intent;
  const supplier = intent.supplier ?? item.supplier;
  const total = item.unit_price_inr * qty;
  const savings = Math.max(
    0,
    (item.last_price_inr - item.unit_price_inr) * qty,
  );
  return {
    draft_id: draftId,
    shop_id: SHOP_ID,
    status: 'AWAITING_CONFIRMATION',
    orders: [
      {
        supplier_id: slug(supplier),
        supplier_name: supplier,
        channel: KNOWN_CHANNEL[supplier] ?? 'whatsapp',
        contact_target: '+91 90000 00000',
        items: [
          {
            sku_id: item.sku_id,
            sku_name: item.sku_name,
            qty,
            unit: item.unit,
            unit_price_inr: item.unit_price_inr,
            last_price_inr: item.last_price_inr,
            last_supplier_name: item.supplier,
            line_total_inr: total,
            line_savings_inr: savings,
          },
        ],
        subtotal_inr: total,
        delivery_eta_text: 'Kal tak (1 din)',
      },
    ],
    total_inr: total,
    total_savings_inr: savings,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 5 * 60 * 1000).toISOString(),
  };
}
