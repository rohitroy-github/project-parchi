/** The four app languages (SPEC §9). Hinglish is the default. */
export type AppLanguage = 'hinglish' | 'hi' | 'en' | 'bn';

export const APP_LANGUAGES: readonly AppLanguage[] = [
  'hinglish',
  'hi',
  'en',
  'bn',
];
export const DEFAULT_LANGUAGE: AppLanguage = 'hinglish';

/** Each language is always shown in its own script, whatever the UI language is. */
export const LANGUAGE_NAMES: Record<AppLanguage, string> = {
  hinglish: 'Hinglish',
  hi: 'हिंदी',
  en: 'English',
  bn: 'বাংলা',
};

/** Phone speech-to-text / text-to-speech locale (SPEC §9). Hinglish uses Hindi. */
export type SpeechLocale = 'hi-IN' | 'en-IN' | 'bn-IN';

const SPEECH_LOCALE: Record<AppLanguage, SpeechLocale> = {
  hinglish: 'hi-IN',
  hi: 'hi-IN',
  en: 'en-IN',
  bn: 'bn-IN',
};

export const localeFor = (lang: AppLanguage): SpeechLocale =>
  SPEECH_LOCALE[lang];

export const isAppLanguage = (value: unknown): value is AppLanguage =>
  typeof value === 'string' &&
  (APP_LANGUAGES as readonly string[]).includes(value);
