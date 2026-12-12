/**
 * Choose language (DESIGN §5, onboarding step 1): the first screen on a fresh
 * open. Nothing is preselected; the title is shown in all four languages and
 * each choice in its own script. Tapping one switches the app and goes to Login.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import i18n, { setLanguage } from '../../i18n';
import {
  APP_LANGUAGES,
  LANGUAGE_NAMES,
  type AppLanguage,
} from '../../i18n/languages';
import { space } from '../../theme';
import { BigButton } from '../../components/BigButton';
import { AuthLayout } from './AuthLayout';

const TITLE = APP_LANGUAGES.map(lang =>
  i18n.getFixedT(lang)('language.label'),
).join(' · ');

export function LanguageScreen({ onChosen }: { onChosen: () => void }) {
  const choose = (lang: AppLanguage) => {
    void setLanguage(lang);
    onChosen();
  };

  return (
    <AuthLayout title={TITLE}>
      <View style={styles.choices} accessibilityRole="radiogroup">
        {APP_LANGUAGES.map(lang => (
          <BigButton
            key={lang}
            label={LANGUAGE_NAMES[lang]}
            variant="outline"
            onPress={() => choose(lang)}
            testID={`language-${lang}`}
          />
        ))}
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  choices: { gap: space.md },
});
