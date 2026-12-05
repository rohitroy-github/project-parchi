/**
 * Sign up (SPEC §5.0) and, with mode="profile", Complete profile (same fields
 * minus email and password). Choosing a language switches the screen at once.
 * "Email already in use" offers Login with the email filled in (A6).
 */
import React, { useRef, useState } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { useTranslation } from 'react-i18next';
import { getLanguage, setLanguage, type AppLanguage } from '../../i18n';
import { space } from '../../theme';
import { BigButton } from '../../components/BigButton';
import { LanguageDropdown } from '../../components/LanguageDropdown';
import { TextField } from '../../components/TextField';
import { useAuth } from '../../auth/AuthProvider';
import type { AuthErrorKey, ValidationKey } from '../../auth/types';
import type hinglish from '../../i18n/hinglish.json';
import {
  PROFILE_FIELDS,
  SIGN_UP_FIELDS,
  validateField,
  validateProfile,
  validateSignUp,
  type TextField as FieldName,
} from '../../auth/validation';
import { AuthLayout } from './AuthLayout';
import { SwitchLink } from './SwitchLink';

type InputRef = React.ComponentRef<typeof TextInput>;

type FieldSpec = {
  label: `field.${Extract<keyof (typeof hinglish)['field'], string>}`;
  input: Partial<TextInputProps> & { secure?: boolean };
};

const FIELD: Record<FieldName, FieldSpec> = {
  shopkeeper_name: {
    label: 'field.shopkeeperName',
    input: {
      autoCapitalize: 'words',
      autoComplete: 'name',
      textContentType: 'name',
    },
  },
  shop_name: {
    label: 'field.shopName',
    input: { autoCapitalize: 'words', textContentType: 'organizationName' },
  },
  phone: {
    label: 'field.phone',
    input: {
      keyboardType: 'phone-pad',
      autoComplete: 'tel',
      textContentType: 'telephoneNumber',
    },
  },
  email: {
    label: 'field.email',
    input: {
      keyboardType: 'email-address',
      autoCapitalize: 'none',
      autoCorrect: false,
      autoComplete: 'email',
      textContentType: 'emailAddress',
    },
  },
  password: {
    label: 'field.password',
    input: {
      secure: true,
      autoComplete: 'new-password',
      textContentType: 'newPassword',
    },
  },
  gst_no: {
    label: 'field.gst',
    input: { autoCapitalize: 'characters', autoCorrect: false },
  },
  city: {
    label: 'field.city',
    input: { autoCapitalize: 'words', textContentType: 'addressCity' },
  },
};

type Props =
  | {
      mode: 'signUp';
      email: string;
      onEmailChange: (email: string) => void;
      onSwitchToLogin: () => void;
      initialName?: undefined;
    }
  | {
      mode: 'profile';
      /** Prefill, e.g. the Google name. */
      initialName?: string;
      email?: undefined;
      onEmailChange?: undefined;
      onSwitchToLogin?: undefined;
    };

export function SignUpScreen(props: Props) {
  const { t } = useTranslation();
  const { signUp, completeProfile } = useAuth();
  const isSignUp = props.mode === 'signUp';
  const fields = isSignUp ? SIGN_UP_FIELDS : PROFILE_FIELDS;

  const [lang, setLang] = useState<AppLanguage>(getLanguage());
  const [form, setForm] = useState<Record<FieldName, string>>({
    shopkeeper_name: props.initialName ?? '',
    shop_name: '',
    phone: '',
    email: '',
    password: '',
    gst_no: '',
    city: '',
  });
  const [errors, setErrors] = useState<
    Partial<Record<FieldName, ValidationKey>>
  >({});
  const [formError, setFormError] = useState<AuthErrorKey | null>(null);
  const [busy, setBusy] = useState(false);
  const submitted = useRef(false);
  const inFlight = useRef(false);
  const refs = useRef<Partial<Record<FieldName, InputRef | null>>>({});

  const valueOf = (field: FieldName) =>
    field === 'email' && isSignUp ? props.email : form[field];

  const change = (field: FieldName, raw: string) => {
    const value = field === 'gst_no' ? raw.toUpperCase() : raw;
    if (field === 'email' && isSignUp) props.onEmailChange(value);
    else setForm(f => ({ ...f, [field]: value }));
    if (submitted.current) {
      setErrors(e => ({
        ...e,
        [field]: validateField(field, value) ?? undefined,
      }));
    }
  };

  const submit = async () => {
    if (inFlight.current) return; // A8: a double tap creates one account
    submitted.current = true;
    setFormError(null);
    const input = {
      ...form,
      email: valueOf('email'),
      preferred_language: lang,
    };
    const v = isSignUp ? validateSignUp(input) : validateProfile(input);
    if (!v.ok) {
      setErrors(v.errors);
      refs.current[v.firstInvalid]?.focus();
      return;
    }
    setErrors({});
    inFlight.current = true;
    setBusy(true);
    try {
      const r = isSignUp
        ? await signUp(v.value as Parameters<typeof signUp>[0])
        : await completeProfile(v.value);
      if (!r.ok) setFormError(r.messageKey);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const emailInUse = formError === 'auth.error.emailInUse' && isSignUp;

  return (
    <AuthLayout
      title={t(isSignUp ? 'auth.signUp.title' : 'auth.completeProfile.title')}
      error={formError ? t(formError) : null}
      errorAction={
        emailInUse ? (
          <BigButton
            label={t('auth.signUp.toLogin')}
            variant="outline"
            onPress={props.onSwitchToLogin}
          />
        ) : null
      }
    >
      <View style={styles.fields}>
        {fields.map((field, i) => {
          const { label, input } = FIELD[field];
          const { secure, ...rest } = input;
          const isLast = i === fields.length - 1;
          return (
            <TextField
              key={field}
              ref={el => {
                refs.current[field] = el;
              }}
              label={t(label)}
              value={valueOf(field)}
              onChangeText={v => change(field, v)}
              error={errors[field] ? t(errors[field]!) : undefined}
              valid={
                valueOf(field).trim() !== '' &&
                !secure &&
                validateField(field, valueOf(field)) === null
              }
              secure={secure}
              returnKeyType={isLast ? 'done' : 'next'}
              onSubmitEditing={() =>
                isLast ? undefined : refs.current[fields[i + 1]]?.focus()
              }
              testID={`signup-${field}`}
              {...rest}
            />
          );
        })}
        <LanguageDropdown
          value={lang}
          onChange={next => {
            setLang(next);
            void setLanguage(next);
          }}
        />
      </View>
      <BigButton
        label={t(
          isSignUp ? 'auth.signUp.submit' : 'auth.completeProfile.submit',
        )}
        onPress={submit}
        loading={busy}
      />
      {isSignUp ? (
        <SwitchLink
          prompt={t('auth.signUp.haveAccount')}
          action={t('auth.signUp.toLogin')}
          onPress={props.onSwitchToLogin}
          disabled={busy}
        />
      ) : null}
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  fields: { gap: space.md },
});
