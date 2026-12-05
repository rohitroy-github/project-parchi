import React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { useTranslation } from 'react-i18next';
import i18n, {
  getLanguage,
  localeFor,
  resources,
  setLanguage,
} from '../../src/i18n';
import { APP_LANGUAGES, LANGUAGE_NAMES } from '../../src/i18n/languages';

type Tree = { [key: string]: string | Tree };

/** { a: { b: 'x' } } → { 'a.b': 'x' } */
function flatten(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree).reduce<Record<string, string>>(
    (out, [key, value]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return typeof value === 'string'
        ? { ...out, [path]: value }
        : { ...out, ...flatten(value, path) };
    },
    {},
  );
}

const placeholders = (s: string) =>
  (s.match(/{{\s*\w+\s*}}/g) ?? []).map(p => p.replace(/\s/g, '')).sort();

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

describe('string files', () => {
  const base = flatten(resources.hinglish.translation as Tree);

  test.each(APP_LANGUAGES.filter(l => l !== 'hinglish'))(
    '%s has exactly the Hinglish keys',
    lang => {
      const other = flatten(resources[lang].translation as Tree);
      expect(Object.keys(other).sort()).toEqual(Object.keys(base).sort());
    },
  );

  test.each(APP_LANGUAGES)(
    '%s has no empty strings and keeps every {{placeholder}}',
    lang => {
      const strings = flatten(resources[lang].translation as Tree);
      for (const [key, value] of Object.entries(strings)) {
        expect({ key, empty: value.trim() === '' }).toEqual({
          key,
          empty: false,
        });
        expect({ key, ph: placeholders(value) }).toEqual({
          key,
          ph: placeholders(base[key]),
        });
      }
    },
  );

  test('DESIGN §9 wording table is used in Hinglish', () => {
    expect(i18n.t('confirm.yes')).toBe('Haan, bhej do');
    expect(i18n.t('confirm.no')).toBe('Nahi, mat bhejo');
    expect(i18n.t('tabs.maal')).toBe('Maal');
    expect(i18n.t('tabs.khata')).toBe('Khata');
    expect(i18n.t('status.low')).toBe('Kam hai');
    expect(i18n.t('status.runningOut')).toBe('Khatam hone wala');
    expect(i18n.t('confirm.sent')).toBe('Order bhej diya ✓');
    expect(i18n.t('error.networkShort')).toBe(
      'Internet nahi hai, baad mein bhej denge',
    );
  });
});

describe('language switching', () => {
  function Probe() {
    const { t } = useTranslation();
    return <Text>{t('tabs.maal')}</Text>;
  }

  test('defaults to Hinglish', () => {
    expect(getLanguage()).toBe('hinglish');
    expect(i18n.t('home.mic')).toBe('Dabao aur bolo');
  });

  test('setLanguage re-renders screens in the new language', async () => {
    await render(<Probe />);
    expect(screen.getByText('Maal')).toBeTruthy();

    await act(async () => {
      await setLanguage('bn');
    });
    expect(screen.getByText('মাল')).toBeTruthy();
    expect(getLanguage()).toBe('bn');

    await act(async () => {
      await setLanguage('hi');
    });
    expect(screen.getByText('माल')).toBeTruthy();
  });

  test('interpolates values', () => {
    expect(i18n.t('home.greeting', { name: 'Sharma' })).toBe(
      'Namaste, Sharma ji',
    );
    expect(i18n.t('home.moreAlerts', { n: 2 })).toBe('2 aur');
  });
});

describe('localeFor (speech language)', () => {
  test.each([
    ['hinglish', 'hi-IN'],
    ['hi', 'hi-IN'],
    ['en', 'en-IN'],
    ['bn', 'bn-IN'],
  ] as const)('%s → %s', (lang, locale) => {
    expect(localeFor(lang)).toBe(locale);
  });
});

test('language names are shown in their own script', () => {
  expect(LANGUAGE_NAMES).toEqual({
    hinglish: 'Hinglish',
    hi: 'हिंदी',
    en: 'English',
    bn: 'বাংলা',
  });
});
