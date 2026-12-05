/**
 * Login ⇄ Sign up without a navigation stack: switching is instant, keeps the
 * typed email (A4), and Android Back simply leaves the app (never a blank screen).
 */
import React, { useState } from 'react';
import { LoginScreen } from './LoginScreen';
import { SignUpScreen } from './SignUpScreen';

export function AuthFlow({
  initial = 'login',
}: {
  initial?: 'login' | 'signUp';
}) {
  const [screen, setScreen] = useState(initial);
  const [email, setEmail] = useState('');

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
