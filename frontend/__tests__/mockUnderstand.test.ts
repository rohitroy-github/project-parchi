import {
  buildOrderDraft,
  orderReply,
  understand,
} from '../src/api/mock/understand';
import bn from '../src/i18n/bn.json';
import en from '../src/i18n/en.json';
import hi from '../src/i18n/hi.json';
import hinglish from '../src/i18n/hinglish.json';
import { asksForInventory } from '../src/state/inventoryQuestion';

describe('mock understanding of demo sentences', () => {
  test('the original demo sentence: named supplier, rice, 10 kg', () => {
    const intent = understand(
      'mishra traders ko bol de 10 kg rice order kar de',
      false,
    );
    expect(intent).toMatchObject({
      kind: 'order',
      qty: 10,
      supplier: 'Mishra Traders',
    });
    if (intent.kind !== 'order') throw new Error();
    expect(intent.item.say).toBe('chawal');
    expect(orderReply(intent)).toBe(
      'Mishra Traders ko 10 kilo chawal ka order taiyaar hai, ₹58 kilo, total ₹580. Confirm kar doon?',
    );
    const draft = buildOrderDraft('d1', intent);
    expect(draft.orders[0]).toMatchObject({
      supplier_name: 'Mishra Traders',
      supplier_id: 'mishra_traders',
      channel: 'whatsapp',
    });
    expect(draft.total_inr).toBe(580);
  });

  test('no supplier named → cheapest one, with the saving', () => {
    const intent = understand('20 kilo cheeni order kar do', false);
    if (intent.kind !== 'order') throw new Error();
    expect(orderReply(intent)).toBe(
      'Gupta Traders se 20 kilo cheeni ₹42 kilo, total ₹840. Pichli baar se ₹40 sasta. Order bhej doon?',
    );
    expect(buildOrderDraft('d2', intent).orders[0].channel).toBe('call');
  });

  test('number words and singular "trader"', () => {
    expect(
      understand('verma trader se das kilo chawal mangwa do', false),
    ).toMatchObject({
      kind: 'order',
      qty: 10,
      supplier: 'Verma Traders',
    });
  });

  test('a new order while one is waiting is a new order, not a "kar do" yes', () => {
    expect(understand('5 kilo dal order kar do', true).kind).toBe('order');
    expect(understand('haan bhej do', true).kind).toBe('yes');
    expect(understand('nahi, mat bhejo', true).kind).toBe('no');
    expect(understand('haan bhej do', false).kind).toBe('unknown');
  });

  test('stock and udhaar questions', () => {
    expect(understand('Atta kitna bacha hai?', false)).toMatchObject({
      kind: 'stock',
    });
    expect(understand('Ramesh ka 200 udhaar likho', false)).toEqual({
      kind: 'udhaar',
      name: 'Ramesh',
      amount: 200,
    });
    expect(understand('aaj mausam kaisa hai', false).kind).toBe('unknown');
  });

  test('Devanagari from the Hindi recogniser works the same', () => {
    const intent = understand(
      'मिश्रा ट्रेडर्स को 10 किलो चावल ऑर्डर कर दो',
      false,
    );
    expect(intent).toMatchObject({
      kind: 'order',
      qty: 10,
      supplier: 'Mishra Traders',
    });
    if (intent.kind !== 'order') throw new Error();
    expect(intent.item.say).toBe('chawal');
    expect(understand('बीस किलो चीनी मंगवा दो', false)).toMatchObject({
      kind: 'order',
      qty: 20,
    });
    expect(understand('हाँ भेज दो', true).kind).toBe('yes');
    expect(understand('नहीं मत भेजो', true).kind).toBe('no');
  });

  test('"kar do" is not read as the number two', () => {
    expect(understand('chawal order kar do', false)).toMatchObject({ qty: 10 });
  });
});

test('the inventory chip opens the inventory in every language', () => {
  for (const chip of [hinglish, hi, en, bn].map(j => j.chips.inventory)) {
    expect(asksForInventory(chip)).toBe(true);
  }
});
