// Typed keys: t('tabs.maal') is checked against hinglish.json, so a typo fails typecheck.
import 'i18next';
import type hinglish from './hinglish.json';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof hinglish };
  }
}
