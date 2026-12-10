/**
 * Does this message ask about the whole stock ("inventory mei kya kya hai",
 * "kya khatam ho raha hai", "show my stock")? Then the chat shows a button
 * that opens the Inventory page, which lists everything better than a spoken
 * reply can.
 *
 * Changes to stock ("inventory mei 10 kg atta add karo") carry a number and
 * are left out, and so is one item's stock ("cheeni kitni bachi hai"): the
 * agent answers that itself.
 */

/** The word for the stock list, in the scripts the app speaks. */
const INVENTORY =
  /\b(inventory|inventry|invetory)\b|इन्वेंटरी|इनवेंटरी|ইনভেন্টরি/;

/** "stock"/"maal" plus a word that asks to see it. */
const STOCK = /\b(stock|stok|maal)\b|स्टॉक|स्टाक|माल|স্টক|মাল/;
const ASKS =
  /\b(kya|dikhao|dikha|batao|bata|show|list|what|check|sab|saara|sara|pura|poora|puri|poori|whole|full|all|low|kam)\b|क्या|दिखाओ|बताओ|सब|पूरा|पूरी|কী|কি|দেখাও|বলো|সব|পুরো/;

/** "kya kya hai / bacha hai", "what's running low": the whole stock without naming it. */
const WHOLE =
  /\bkya kya (hai|he|h|bacha|bachi|pada|padi|rakha)\b|\b(kya|kaun sa|kaunsa) (khatam|kam) ho\b|\brunning (low|out)\b|\blow stock\b|क्या क्या (है|बचा)|क्या (खत्म|ख़त्म|कम) हो|কী কী আছে|কি কি আছে/;

/** A change, not a question: "add 10 kg", "do packet bhejo". */
const NUMBER = /[0-9०-९০-৯]/;

export function asksForInventory(text: string): boolean {
  const said = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!said || NUMBER.test(said)) return false;
  if (INVENTORY.test(said)) return true;
  if (WHOLE.test(said)) return true;
  return STOCK.test(said) && ASKS.test(said);
}
