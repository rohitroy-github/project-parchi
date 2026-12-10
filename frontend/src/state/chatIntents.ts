/**
 * Things the app answers itself in the chat, without asking the agent:
 *
 * - noteAnswer: after a list photo, "stock mein jodo" / "order karo" press the
 *   card's buttons, so the shopkeeper can answer the prompt by voice.
 * - asksForRefill: "stock refill karo", "maal mangwao" → the app picks the
 *   items running low and asks the agent for the cheapest suppliers.
 */

const clean = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

const ADD_TO_STOCK =
  /\b(stock|inventory|inventry)\b.*\b(jodo|jod do|jodna|daalo|daal do|dalo|add|badhao|chadhao)\b|\badd (it |this |them )?to (stock|inventory)\b|\b(jod do|jodo|add karo|add kar do)\b|स्टॉक में (जोड़ो|जोड़ दो|डालो)|जोड़ दो|স্টকে যোগ/;

const ORDER =
  /\b(order|mangwao|mangwa do|mangao|manga do|bhejo|kharido|buy)\b|ऑर्डर|मंगवाओ|मंगाओ|অর্ডার/;

/** The answer to "Stock mein jodun ya order karun?", or null if it's something else. */
export function noteAnswer(text: string): 'stock' | 'order' | null {
  const said = clean(text);
  // A long message, or one with an amount ("10 kilo cheeni order karo"), is a new request.
  if (!said || said.length > 60 || /[0-9०-९০-৯]/.test(said)) return null;
  if (ADD_TO_STOCK.test(said)) return 'stock';
  if (ORDER.test(said)) return 'order';
  return null;
}

const REFILL =
  /\b(refill|re-fill|restock|re-stock)\b|\bstock (add[- ]?up|bharo|bhar do|bharna|mangwao|mangao|mangwa do)\b|\badd[- ]?up\b.*\b(stock|inventory)\b|\b(stock|inventory)\b.*\badd[- ]?up\b|\b(maal|saman|samaan) (mangwao|mangao|mangwa do|bharo|bhar do)\b|\bkam (wala|wali|wale) (maal|saman|samaan|stock|cheezein|cheeze) (mangwao|mangao|order karo|bharo)\b|रीफिल|स्टॉक भरो|माल मंगवाओ|রিফিল/;

/** "Stock refill karo", "maal mangwao", "restock": order what's running low. */
export function asksForRefill(text: string): boolean {
  return REFILL.test(clean(text));
}
