/**
 * Choose language (first open) → Login ⇄ Sign up, without a navigation stack:
 * switching is instant, keeps the typed email (A4), and Android Back simply
 * leaves the app (never a blank screen).
 */
import React, { useState } from 'react';
import { hasChosenLanguage } from '../../i18n';
import { LanguageScreen } from './LanguageScreen';
import { LoginScreen } from './LoginScreen';
import { SignUpScreen } from './SignUpScreen';

type Screen = 'language' | 'login' | 'signUp';

export function AuthFlow({ initial }: { initial?: Screen }) {
  const [screen, setScreen] = useState<Screen>(
    () => initial ?? (hasChosenLanguage() ? 'login' : 'language'),
  );
  const [email, setEmail] = useState('');

  if (screen === 'language') {
    return <LanguageScreen onChosen={() => setScreen('login')} />;
  }
  return screen === 'login' ? (
    <LoginScreen
      email={email}
      onEmailChange={setEmail}
      onSwitchToSignUp={() => setScreen('signUp')}
    />
  ) : (
    <SignUpScreen
      mode="signUp"
      email={email}
      onEmailChange={setEmail}
      onSwitchToLogin={() => setScreen('login')}
    />
  );
}
