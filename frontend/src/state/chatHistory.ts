/**
 * The conversation is kept on the phone, per shop, so closing the app or
 * reloading the page doesn't wipe it. The last MAX_SAVED finished bubbles are
 * kept. Photos are not saved (a web photo is a large data: URI and would fill
 * storage); a restored photo bubble shows its text only.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { log } from '../log';
import { asksForQuote } from './quotes';
import type { Bubble } from './session';

export const MAX_SAVED = 60;

const keyFor = (shopId: string) => `parchi.chat.v1.${shopId}`;

/**
 * A reply that is just a text key ("quotes.chatReady"): written while the app
 * didn't have that text yet. Not worth showing again, so it isn't kept.
 */
const RAW_KEY = /^[a-z][a-zA-Z]*(\.[a-zA-Z0-9_]+)+$/;
const keep = (b: Pick<Bubble, 'role' | 'text'>) =>
  Boolean(b.text) && !(b.role === 'assistant' && RAW_KEY.test(b.text.trim()));

/** The chat's own old replies to a quote ("Offer 50 kg atta…", "quote ready"). */
const QUOTE_REPLY = new RegExp(
  [
    'nearby shops',
    'aas-paas ki dukaan',
    'आस-पास की दुकान',
    'কাছাকাছি দোকান',
    '\\bquotes?\\b',
    'कोटेशन',
    'কোটেশন',
    // earlier wording: "The rate or quantity is missing for: atta"
    'rate or quantity',
    'price or quantity',
    'quantity and rate',
    'rate ya matra',
    'matra aur rate',
    'रेट या मात्रा',
    'मात्रा और रेट',
    'দাম বা পরিমাণ',
    'পরিমাণ আর দাম',
  ].join('|'),
  'i',
);

/**
 * Quotes used to be made in the chat; now they're only on the Quotes page.
 * Drops those old exchanges from a saved conversation: a quote request with
 * the chat's own reply, or with no reply at all. A request the agent answered
 * is a normal conversation and stays. Only on load, so nothing new is lost.
 */
function withoutChatQuotes<T extends Pick<Bubble, 'role' | 'text'>>(
  bubbles: T[],
): T[] {
  const drop = new Set<number>();
  bubbles.forEach((b, i) => {
    if (b.role !== 'user' || !asksForQuote(b.text)) return;
    const next = bubbles[i + 1];
    if (!next || next.role === 'user') drop.add(i);
    else if (QUOTE_REPLY.test(next.text)) drop.add(i).add(i + 1);
  });
  return bubbles.filter((_, i) => !drop.has(i));
}

export async function loadChat(shopId: string): Promise<Bubble[]> {
  try {
    const raw = await AsyncStorage.getItem(keyFor(shopId));
    if (!raw) return [];
    const saved = JSON.parse(raw) as Pick<Bubble, 'role' | 'text'>[];
    if (!Array.isArray(saved)) return [];
    return withoutChatQuotes(
      saved.filter(
        b => (b.role === 'user' || b.role === 'assistant') && keep(b),
      ),
    ).map((b, i) => ({
      id: i + 1,
      role: b.role,
      text: b.text,
      final: true,
      restored: true,
    }));
  } catch (error) {
    log.warn('chat', 'could not load the saved conversation', error);
    return [];
  }
}

/** What gets saved: the last MAX_SAVED finished messages, text only. */
export function chatToSave(bubbles: Bubble[]): string {
  return JSON.stringify(
    bubbles
      .filter(b => b.final && keep(b))
      .slice(-MAX_SAVED)
      .map(b => ({ role: b.role, text: b.text })),
  );
}

export async function saveChat(shopId: string, saved: string) {
  try {
    await AsyncStorage.setItem(keyFor(shopId), saved);
  } catch (error) {
    log.warn('chat', 'could not save the conversation', error);
  }
}
