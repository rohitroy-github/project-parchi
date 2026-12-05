/**
 * Field rules for Sign up, Complete profile and Login (SPEC §5.0, A7).
 * Each check returns an i18n key, or null when the value is fine.
 * Valid input comes back normalised (trimmed, phone as 10 digits, GSTIN uppercased).
 */
import type { AppLanguage } from '../i18n/languages';
import type { ValidationKey } from './types';

const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INDIAN_MOBILE = /^[6-9]\d{9}$/;
const PHONE_CHARS = /^[\d\s()+-]*$/;

/** Counts letters, not UTF-16 units, so Devanagari/Bengali names measure fairly. */
const length = (s: string) => [...s].length;

/** "+91 98765 43210", "09876543210", "98765-43210" → "9876543210"; anything else → null. */
export function normalisePhone(raw: string): string | null {
  if (!PHONE_CHARS.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (raw.includes('+') && !raw.trim().startsWith('+91')) return null;
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0'))
    digits = digits.slice(1);
  return INDIAN_MOBILE.test(digits) ? digits : null;
}

/** Empty → no GST number. Otherwise uppercase and check the GSTIN pattern. */
export function normaliseGst(
  raw: string,
): { ok: true; value: string | null } | { ok: false } {
  const value = raw.replace(/\s/g, '').toUpperCase();
  if (value === '') return { ok: true, value: null };
  return GSTIN.test(value) ? { ok: true, value } : { ok: false };
}

const lengthRule =
  (min: number, max: number, key: ValidationKey) =>
  (raw: string): ValidationKey | null => {
    const n = length(raw.trim());
    if (n === 0) return 'validation.required';
    return n < min || n > max ? key : null;
  };

const RULES = {
  shopkeeper_name: lengthRule(2, 60, 'validation.nameLength'),
  shop_name: lengthRule(2, 80, 'validation.shopNameLength'),
  phone: (raw: string): ValidationKey | null =>
    raw.trim() === ''
      ? 'validation.required'
      : normalisePhone(raw)
      ? null
      : 'validation.phone',
  email: (raw: string): ValidationKey | null =>
    raw.trim() === ''
      ? 'validation.required'
      : EMAIL.test(raw.trim())
      ? null
      : 'validation.email',
  password: (raw: string): ValidationKey | null =>
    raw === ''
      ? 'validation.required'
      : length(raw) < 6
      ? 'validation.password'
      : null,
  gst_no: (raw: string): ValidationKey | null =>
    normaliseGst(raw).ok ? null : 'validation.gst',
  city: lengthRule(2, 60, 'validation.city'),
} as const;

export type TextField = keyof typeof RULES;

/** Sign-up fields in on-screen order (SPEC §5.0 table); decides which field gets focus. */
export const SIGN_UP_FIELDS = [
  'shopkeeper_name',
  'shop_name',
  'phone',
  'email',
  'password',
  'gst_no',
  'city',
] as const satisfies readonly TextField[];

export const PROFILE_FIELDS = [
  'shopkeeper_name',
  'shop_name',
  'phone',
  'gst_no',
  'city',
] as const satisfies readonly TextField[];

export const LOGIN_FIELDS = ['email', 'password'] as const;

type ProfileField = (typeof PROFILE_FIELDS)[number];

/** What the Complete profile form holds (all text as typed, plus the language). */
export type ProfileInput = Record<ProfileField, string> & {
  preferred_language: AppLanguage;
};
export type SignUpInput = ProfileInput & { email: string; password: string };
export type LoginInput = { email: string; password: string };

export type ProfileValues = Omit<ProfileInput, 'gst_no'> & {
  gst_no: string | null;
};
export type SignUpValues = ProfileValues & { email: string; password: string };

export type Validation<F extends string, V> =
  | { ok: true; value: V }
  | {
      ok: false;
      /** Only the bad fields, in on-screen order. */
      errors: Partial<Record<F, ValidationKey>>;
      firstInvalid: F;
    };

/** Re-check one field as the user edits it (A7 "live on each field"). */
export function validateField(
  field: TextField,
  value: string,
): ValidationKey | null {
  return RULES[field](value);
}

function collect<F extends TextField>(
  fields: readonly F[],
  input: Record<F, string>,
  rule: (field: F, value: string) => ValidationKey | null = validateField,
) {
  const errors: Partial<Record<F, ValidationKey>> = {};
  let firstInvalid: F | undefined;
  for (const field of fields) {
    const key = rule(field, input[field]);
    if (key) {
      errors[field] = key;
      firstInvalid ??= field;
    }
  }
  return { errors, firstInvalid };
}

const normaliseProfile = (input: ProfileInput): ProfileValues => ({
  shopkeeper_name: input.shopkeeper_name.trim(),
  shop_name: input.shop_name.trim(),
  phone: normalisePhone(input.phone)!,
  gst_no: (normaliseGst(input.gst_no) as { value: string | null }).value,
  city: input.city.trim(),
  preferred_language: input.preferred_language,
});

const normaliseEmail = (email: string) => email.trim().toLowerCase();

export function validateProfile(
  input: ProfileInput,
): Validation<ProfileField, ProfileValues> {
  const { errors, firstInvalid } = collect(PROFILE_FIELDS, input);
  if (firstInvalid) return { ok: false, errors, firstInvalid };
  return { ok: true, value: normaliseProfile(input) };
}

export function validateSignUp(
  input: SignUpInput,
): Validation<(typeof SIGN_UP_FIELDS)[number], SignUpValues> {
  const { errors, firstInvalid } = collect(SIGN_UP_FIELDS, input);
  if (firstInvalid) return { ok: false, errors, firstInvalid };
  const { email, password, ...profile } = input;
  return {
    ok: true,
    value: {
      ...normaliseProfile(profile),
      email: normaliseEmail(email),
      // Never trimmed: spaces may be part of the password.
      password,
    },
  };
}

/** Login only checks presence and email shape; password length is Firebase's call. */
export function validateLogin(
  input: LoginInput,
): Validation<(typeof LOGIN_FIELDS)[number], LoginInput> {
  const { errors, firstInvalid } = collect(
    LOGIN_FIELDS,
    input,
    (field, value) =>
      field === 'password'
        ? value === ''
          ? 'validation.required'
          : null
        : validateField(field, value),
  );
  if (firstInvalid) return { ok: false, errors, firstInvalid };
  return {
    ok: true,
    value: { email: normaliseEmail(input.email), password: input.password },
  };
}
