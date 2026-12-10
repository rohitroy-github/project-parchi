/**
 * App strings in four languages (SPEC §9, DESIGN §9). Screens use `useTranslation()`
 * and never hard-code text. `hinglish.json` holds every key; a test keeps the other
 * three files in step with it.
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import bn from './bn.json';
import en from './en.json';
import hi from './hi.json';
import hinglish from './hinglish.json';
import {
  APP_LANGUAGES,
  DEFAULT_LANGUAGE,
  isAppLanguage,
  type AppLanguage,
} from './languages';

export const resources = {
  hinglish: { translation: hinglish },
  hi: { translation: hi },
  en: { translation: en },
  bn: { translation: bn },
} as const;

if (!i18n.isInitialized) {
  // Resources are bundled, so with initAsync: false this finishes synchronously.
  i18n.use(initReactI18next).init({
    resources,
    lng: DEFAULT_LANGUAGE,
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: [...APP_LANGUAGES],
    load: 'currentOnly',
    initAsync: false,
    interpolation: { escapeValue: false }, // React already escapes
    react: { useSuspense: false },
  });
} else {
  // Hot reload after a JSON edit: i18next keeps its first copy of the strings,
  // so new keys would show as raw "quotes.title" until a full restart.
  for (const [lang, bundle] of Object.entries(resources)) {
    i18n.addResourceBundle(lang, 'translation', bundle.translation, true, true);
  }
}

let chosen = false;

/** Switch the whole UI; every mounted `useTranslation()` re-renders. */
export function setLanguage(lang: AppLanguage): Promise<unknown> {
  chosen = true;
  return i18n.changeLanguage(lang);
}

/**
 * false until someone picks a language (or a signed-in profile applies one), so
 * the first screen can ask instead of assuming the Hinglish default.
 */
export function hasChosenLanguage(): boolean {
  return chosen;
}

export function getLanguage(): AppLanguage {
  return isAppLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE;
}

export {
  localeFor,
  LANGUAGE_NAMES,
  type AppLanguage,
  type SpeechLocale,
} from './languages';
export default i18n;
