import i18n from '../../src/i18n';
import { APP_LANGUAGES } from '../../src/i18n/languages';
import {
  PROFILE_FIELDS,
  SIGN_UP_FIELDS,
  normaliseGst,
  normalisePhone,
  validateField,
  validateLogin,
  validateProfile,
  validateSignUp,
  type SignUpInput,
} from '../../src/auth/validation';

const good: SignUpInput = {
  shopkeeper_name: 'Ramesh Sharma',
  shop_name: 'Sharma Kirana Store',
  phone: '98765 43210',
  email: '  Ramesh@Example.com ',
  password: 'secret12',
  gst_no: '',
  preferred_language: 'hinglish',
  city: 'Kolkata',
};

describe('normalisePhone', () => {
  test.each([
    ['9876543210', '9876543210'],
    ['+919876543210', '9876543210'],
    ['+91 98765 43210', '9876543210'],
    ['919876543210', '9876543210'],
    ['09876543210', '9876543210'],
    ['98765-43210', '9876543210'],
    ['6000000000', '6000000000'],
  ])('%s → %s', (raw, expected) => {
    expect(normalisePhone(raw)).toBe(expected);
  });

  test.each([
    ['', 'empty'],
    ['987654321', '9 digits'],
    ['98765432101', '11 digits without a leading 0'],
    ['5876543210', 'starts with 5'],
    ['0876543210', 'starts with 0 after nothing to strip'],
    ['+92 9876543210', 'another country code'],
    ['98765abcde', 'letters'],
  ])('%s is rejected (%s)', raw => {
    expect(normalisePhone(raw)).toBeNull();
  });
});

describe('normaliseGst', () => {
  test('empty or blank means no GST number', () => {
    expect(normaliseGst('')).toEqual({ ok: true, value: null });
    expect(normaliseGst('   ')).toEqual({ ok: true, value: null });
  });

  test('a valid GSTIN passes', () => {
    expect(normaliseGst('27AAPFU0939F1ZV')).toEqual({
      ok: true,
      value: '27AAPFU0939F1ZV',
    });
  });

  test('lowercase and spaces are fixed, not rejected', () => {
    expect(normaliseGst(' 27aapfu0939f1zv ')).toEqual({
      ok: true,
      value: '27AAPFU0939F1ZV',
    });
  });

  test.each([
    ['27AAPFU0939F1Z', 'too short'],
    ['27AAPFU0939F1ZVX', 'too long'],
    ['27AAPFU0939F0ZV', 'entity code 0'],
    ['27AAPFU0939F1XV', '14th character not Z'],
    ['AAAPFU0939F1ZV7', 'state code not digits'],
  ])('%s is rejected (%s)', raw => {
    expect(normaliseGst(raw)).toEqual({ ok: false });
  });
});

describe('validateSignUp', () => {
  test('valid input comes back normalised', () => {
    const r = validateSignUp(good);
    expect(r).toEqual({
      ok: true,
      value: {
        shopkeeper_name: 'Ramesh Sharma',
        shop_name: 'Sharma Kirana Store',
        phone: '9876543210',
        email: 'ramesh@example.com',
        password: 'secret12',
        gst_no: null,
        preferred_language: 'hinglish',
        city: 'Kolkata',
      },
    });
  });

  test('the password is kept exactly as typed', () => {
    const r = validateSignUp({ ...good, password: ' pass word ' });
    expect(r.ok && r.value.password).toBe(' pass word ');
  });

  test('an empty form flags every required field, GST excepted', () => {
    const r = validateSignUp({
      shopkeeper_name: '',
      shop_name: '',
      phone: '',
      email: '',
      password: '',
      gst_no: '',
      preferred_language: 'hinglish',
      city: '',
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({
      shopkeeper_name: 'validation.required',
      shop_name: 'validation.required',
      phone: 'validation.required',
      email: 'validation.required',
      password: 'validation.required',
      city: 'validation.required',
    });
    expect(r.firstInvalid).toBe('shopkeeper_name');
  });

  test('firstInvalid follows the on-screen field order', () => {
    const r = validateSignUp({ ...good, city: 'K', email: 'nope' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.firstInvalid).toBe('email');
    expect(Object.keys(r.errors)).toEqual(['email', 'city']);
  });

  test.each<[keyof SignUpInput, string, string]>([
    ['shopkeeper_name', 'R', 'validation.nameLength'],
    ['shopkeeper_name', 'R'.repeat(61), 'validation.nameLength'],
    ['shop_name', 'S', 'validation.shopNameLength'],
    ['shop_name', 'S'.repeat(81), 'validation.shopNameLength'],
    ['phone', '5876543210', 'validation.phone'],
    ['email', 'ramesh@example', 'validation.email'],
    ['email', 'ramesh example.com', 'validation.email'],
    ['password', '12345', 'validation.password'],
    ['gst_no', '27AAPFU0939F1Z', 'validation.gst'],
    ['city', 'K', 'validation.city'],
    ['city', 'K'.repeat(61), 'validation.city'],
  ])('%s = %j → %s', (field, value, key) => {
    const r = validateSignUp({ ...good, [field]: value });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({ [field]: key });
  });

  test('limits are inclusive: 2 and 60/80 characters pass', () => {
    expect(
      validateSignUp({
        ...good,
        shopkeeper_name: 'Ra',
        shop_name: 'S'.repeat(80),
        city: 'K'.repeat(60),
      }).ok,
    ).toBe(true);
  });

  test('names in Devanagari and Bengali count letters, not bytes', () => {
    expect(
      validateSignUp({ ...good, shopkeeper_name: 'रमेश', city: 'কলকাতা' }).ok,
    ).toBe(true);
  });

  test('a lowercase GSTIN is saved uppercased', () => {
    const r = validateSignUp({ ...good, gst_no: '27aapfu0939f1zv' });
    expect(r.ok && r.value.gst_no).toBe('27AAPFU0939F1ZV');
  });
});

describe('validateProfile (Complete profile: no email or password)', () => {
  test('has the sign-up fields minus email and password, in order', () => {
    expect(PROFILE_FIELDS).toEqual(
      SIGN_UP_FIELDS.filter(f => f !== 'email' && f !== 'password'),
    );
  });

  test('validates and normalises without email or password', () => {
    const profile = {
      shopkeeper_name: good.shopkeeper_name,
      shop_name: good.shop_name,
      phone: good.phone,
      gst_no: good.gst_no,
      preferred_language: good.preferred_language,
      city: good.city,
    };
    const r = validateProfile(profile);
    expect(r.ok && r.value.phone).toBe('9876543210');
    expect(r.ok && 'email' in r.value).toBe(false);
  });
});

describe('validateLogin', () => {
  test('valid login is normalised', () => {
    expect(validateLogin({ email: ' A@B.in ', password: 'x' })).toEqual({
      ok: true,
      value: { email: 'a@b.in', password: 'x' },
    });
  });

  test('empty fields are required; a short password is not judged at login', () => {
    const r = validateLogin({ email: '', password: '' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({
      email: 'validation.required',
      password: 'validation.required',
    });
    expect(r.firstInvalid).toBe('email');
    expect(validateLogin({ email: 'a@b.in', password: '123' }).ok).toBe(true);
  });

  test('a malformed email is flagged', () => {
    const r = validateLogin({ email: 'ab.in', password: 'secret' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({ email: 'validation.email' });
  });
});

describe('validateField (live re-check of one field, A7)', () => {
  test('returns the key or null', () => {
    expect(validateField('phone', '98765')).toBe('validation.phone');
    expect(validateField('phone', '+91 98765 43210')).toBeNull();
    expect(validateField('gst_no', '')).toBeNull();
    expect(validateField('password', '')).toBe('validation.required');
  });
});

test('every validation key exists in all four languages', () => {
  const keys = new Set<string>();
  const r = validateSignUp({
    shopkeeper_name: 'R',
    shop_name: 'S',
    phone: '1',
    email: 'x',
    password: '1',
    gst_no: 'x',
    preferred_language: 'hinglish',
    city: 'K',
  });
  if (!r.ok) Object.values(r.errors).forEach(k => keys.add(k!));
  keys.add('validation.required');
  expect(keys.size).toBe(8);
  for (const lng of APP_LANGUAGES) {
    for (const key of keys) {
      expect(i18n.exists(key, { lng })).toBe(true);
    }
  }
});
