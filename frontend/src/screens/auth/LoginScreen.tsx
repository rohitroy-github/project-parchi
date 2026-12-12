/**
 * Login (SPEC §5.0): email + password, language switch, link to Sign up that
 * keeps the typed email. Errors show under fields (A7) or as one friendly box (A6).
 */
import React, { useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { getLanguage, setLanguage, type AppLanguage } from '../../i18n';
import { space } from '../../theme';
import { BigButton } from '../../components/BigButton';
import { LanguageDropdown } from '../../components/LanguageDropdown';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../auth/AuthProvider';
import type { AuthErrorKey, ValidationKey } from '../../auth/types';
import { validateField, validateLogin } from '../../auth/validation';
import { AuthLayout } from './AuthLayout';
import { SwitchLink } from './SwitchLink';

type Field = 'email' | 'password';
type InputRef = React.ComponentRef<typeof TextInput>;

type Props = {
  email: string;
  onEmailChange: (email: string) => void;
  onSwitchToSignUp: () => void;
};

export function LoginScreen({ email, onEmailChange, onSwitchToSignUp }: Props) {
  const { t } = useTranslation();
  const { signIn } = useAuth();
  const [lang, setLang] = useState<AppLanguage>(getLanguage());
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, ValidationKey>>>(
    {},
  );
  const [formError, setFormError] = useState<AuthErrorKey | null>(null);
  const [busy, setBusy] = useState(false);
  const submitted = useRef(false);
  const inFlight = useRef(false);
  const emailRef = useRef<InputRef>(null);
  const passwordRef = useRef<InputRef>(null);

  const recheck = (field: Field, value: string) => {
    if (!submitted.current) return;
    const key =
      field === 'password'
        ? value === ''
          ? 'validation.required'
          : null
        : validateField(field, value);
    setErrors(e => ({ ...e, [field]: key ?? undefined }));
  };

  const submit = async () => {
    if (inFlight.current) return; // A8: a double tap signs in once
    submitted.current = true;
    setFormError(null);
    const v = validateLogin({ email, password });
    if (!v.ok) {
      setErrors(v.errors);
      (v.firstInvalid === 'email' ? emailRef : passwordRef).current?.focus();
      return;
    }
    setErrors({});
    inFlight.current = true;
    setBusy(true);
    try {
      const r = await signIn(v.value.email, v.value.password);
      if (!r.ok) setFormError(r.messageKey);
      // On success the AuthGate swaps this screen out.
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title={t('auth.login.title')}
      error={formError ? t(formError) : null}
    >
      <LanguageDropdown
        value={lang}
        onChange={next => {
          setLang(next);
          void setLanguage(next);
        }}
      />
      <View style={styles.fields}>
        <TextField
          ref={emailRef}
          label={t('field.email')}
          value={email}
          onChangeText={v => {
            onEmailChange(v);
            recheck('email', v);
          }}
          error={errors.email ? t(errors.email) : undefined}
          valid={email.trim() !== '' && validateField('email', email) === null}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
          testID="login-email"
        />
        <TextField
          ref={passwordRef}
          label={t('field.password')}
          value={password}
          onChangeText={v => {
            setPassword(v);
            recheck('password', v);
          }}
          error={errors.password ? t(errors.password) : undefined}
          secure
          autoComplete="current-password"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={submit}
          testID="login-password"
        />
      </View>
      <BigButton
        label={t('auth.login.submit')}
        onPress={submit}
        loading={busy}
      />
      <SwitchLink
        prompt={t('auth.login.noAccount')}
        action={t('auth.login.toSignUp')}
        onPress={onSwitchToSignUp}
        disabled={busy}
      />
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  fields: { gap: space.md },
});
