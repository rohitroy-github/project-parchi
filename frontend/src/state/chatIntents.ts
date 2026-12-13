/**
 * Things the app answers itself in the chat, without asking the agent:
 *
 * - noteAnswer: after a list photo, "stock mein jodo" / "order karo" press the
 *   card's buttons, so the shopkeeper can answer the prompt by voice.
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
