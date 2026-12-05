import { formatInr, formatQty, relativeDay, sinceDays } from '../../src/format';

describe('formatInr (Indian lakh grouping)', () => {
  test.each([
    [0, '₹0'],
    [840, '₹840'],
    [2955, '₹2,955'],
    [12800, '₹12,800'],
    [125000, '₹1,25,000'],
    [10000000, '₹1,00,00,000'],
    [141.5, '₹141.50'],
    [2115.456, '₹2,115.46'],
    [-450, '-₹450'],
  ])('%p → %s', (amount, expected) => {
    expect(formatInr(amount)).toBe(expected);
  });
});

describe('formatQty', () => {
  test.each([
    [6, 'packet', '6 packet'],
    [15, 'kg', '15 kg'],
    [15, 'L', '15 L'],
    [1.5, 'kg', '1.5 kg'],
    [2, 'peti', '2 peti'],
    [1000, 'piece', '1,000 piece'],
  ])('%p %s → %s', (qty, unit, expected) => {
    expect(formatQty(qty, unit)).toBe(expected);
  });
});

describe('relative dates', () => {
  // 5 Dec 2026, 10:00 local time
  const now = new Date(2026, 11, 5, 10, 0);
  const daysAgo = (n: number, hour = 18) => new Date(2026, 11, 5 - n, hour, 0);

  test('uses calendar days, not 24-hour blocks', () => {
    // 23:30 yesterday is less than 24 h ago but is still "kal".
    expect(relativeDay(new Date(2026, 11, 4, 23, 30), 'hinglish', now)).toBe(
      'kal',
    );
    expect(relativeDay(new Date(2026, 11, 5, 0, 5), 'hinglish', now)).toBe(
      'aaj',
    );
  });

  test('future dates count as today', () => {
    expect(relativeDay(new Date(2026, 11, 7), 'hinglish', now)).toBe('aaj');
  });

  test.each([
    ['hinglish', 'aaj', 'kal', '3 din pehle'],
    ['hi', 'आज', 'कल', '3 दिन पहले'],
    ['en', 'today', 'yesterday', '3 days ago'],
    ['bn', 'আজ', 'গতকাল', '3 দিন আগে'],
  ] as const)('relativeDay in %s', (lang, today, yesterday, threeAgo) => {
    expect(relativeDay(daysAgo(0, 8), lang, now)).toBe(today);
    expect(relativeDay(daysAgo(1), lang, now)).toBe(yesterday);
    expect(relativeDay(daysAgo(3), lang, now)).toBe(threeAgo);
  });

  test.each([
    ['hinglish', 'aaj se', 'kal se', '5 din se'],
    ['hi', 'आज से', 'कल से', '5 दिन से'],
    ['en', 'since today', 'since yesterday', 'for 5 days'],
    ['bn', 'আজ থেকে', 'গতকাল থেকে', '5 দিন ধরে'],
  ] as const)(
    'sinceDays in %s (Khata "kab se")',
    (lang, today, yesterday, fiveDays) => {
      expect(sinceDays(daysAgo(0, 8), lang, now)).toBe(today);
      expect(sinceDays(daysAgo(1), lang, now)).toBe(yesterday);
      expect(sinceDays(daysAgo(5), lang, now)).toBe(fiveDays);
    },
  );

  test('accepts ISO strings from the backend', () => {
    expect(relativeDay(daysAgo(3).toISOString(), 'hinglish', now)).toBe(
      '3 din pehle',
    );
  });
});
