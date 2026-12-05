/**
 * Number and date formatting (SPEC §7, DESIGN §7).
 * Hand-written lakh grouping so results don't depend on the phone's Intl data.
 */
import type { AppLanguage } from './i18n/languages';

/** "1234567" → "12,34,567": last three digits, then groups of two. */
function groupIndian(digits: string): string {
  if (digits.length <= 3) {
    return digits;
  }
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

function formatIndianNumber(value: number): string {
  const paise = Math.round(Math.abs(value) * 100);
  const whole = Math.floor(paise / 100);
  const fraction = paise % 100;
  const grouped = groupIndian(String(whole));
  return fraction === 0
    ? grouped
    : `${grouped}.${String(fraction).padStart(2, '0')}`;
}

/** ₹ with lakh grouping: 125000 → "₹1,25,000"; 141.5 → "₹141.50"; -450 → "-₹450". */
export function formatInr(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}₹${formatIndianNumber(amount)}`;
}

/** Quantity with its unit, always shown: (15, 'kg') → "15 kg"; (1.5, 'kg') → "1.5 kg". */
export function formatQty(qty: number, unit: string): string {
  const whole = Math.trunc(qty);
  const decimals =
    Math.abs(qty - whole) > 1e-9 ? String(qty).split('.')[1] ?? '' : '';
  const number = groupIndian(String(Math.abs(whole)));
  return `${qty < 0 ? '-' : ''}${number}${
    decimals ? `.${decimals}` : ''
  } ${unit}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole calendar days between `date` and `now` (local time). Future dates give 0. */
function daysBefore(date: Date | string, now: Date): number {
  const d = typeof date === 'string' ? new Date(date) : date;
  const startOf = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return Math.max(0, Math.round((startOf(now) - startOf(d)) / DAY_MS));
}

type DayWords = {
  today: string;
  yesterday: string;
  daysAgo: (n: number) => string;
};

// Kept here (not in i18n files) because they take a number; native readers to check hi/bn (SPEC §20).
const AGO: Record<AppLanguage, DayWords> = {
  hinglish: { today: 'aaj', yesterday: 'kal', daysAgo: n => `${n} din pehle` },
  hi: { today: 'आज', yesterday: 'कल', daysAgo: n => `${n} दिन पहले` },
  en: { today: 'today', yesterday: 'yesterday', daysAgo: n => `${n} days ago` },
  bn: { today: 'আজ', yesterday: 'গতকাল', daysAgo: n => `${n} দিন আগে` },
};

const SINCE: Record<AppLanguage, DayWords> = {
  hinglish: {
    today: 'aaj se',
    yesterday: 'kal se',
    daysAgo: n => `${n} din se`,
  },
  hi: { today: 'आज से', yesterday: 'कल से', daysAgo: n => `${n} दिन से` },
  en: {
    today: 'since today',
    yesterday: 'since yesterday',
    daysAgo: n => `for ${n} days`,
  },
  bn: {
    today: 'আজ থেকে',
    yesterday: 'গতকাল থেকে',
    daysAgo: n => `${n} দিন ধরে`,
  },
};

function pick(words: DayWords, days: number): string {
  if (days === 0) {
    return words.today;
  }
  return days === 1 ? words.yesterday : words.daysAgo(days);
}

/** "aaj" / "kal" / "3 din pehle" — when something happened. */
export function relativeDay(
  date: Date | string,
  lang: AppLanguage,
  now: Date = new Date(),
): string {
  return pick(AGO[lang], daysBefore(date, now));
}

/** "aaj se" / "kal se" / "5 din se" — how long something has been open (Khata "kab se"). */
export function sinceDays(
  date: Date | string,
  lang: AppLanguage,
  now: Date = new Date(),
): string {
  return pick(SINCE[lang], daysBefore(date, now));
}

// Month names by hand, like the day words above, so dates don't depend on the phone's Intl data.
const MONTHS: Record<AppLanguage, string[]> = {
  hinglish: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  hi: ['जन॰', 'फ़र॰', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुल॰', 'अग॰', 'सित॰', 'अक्टू॰', 'नव॰', 'दिस॰'],
  bn: ['জানু', 'ফেব্রু', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টে', 'অক্টো', 'নভে', 'ডিসে'],
};

/** "4 Dec 2026" (local time). */
export function formatDate(date: Date | string, lang: AppLanguage): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return `${d.getDate()} ${MONTHS[lang][d.getMonth()]} ${d.getFullYear()}`;
}

/** "10:15 am" (local time, 12-hour). */
export function formatTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'am' : 'pm'}`;
}
