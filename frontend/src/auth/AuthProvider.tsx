/**
 * Who is signed in, and whether they have a shop profile yet (SPEC §4 auth gate).
 * App.tsx shows Login/Sign up for `signedOut`, Complete profile for
 * `needsProfile`, and the app for `ready`.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { config } from '../config';
import { setLanguage } from '../i18n';
import { createLocalAuthService } from './localAuthService';
import { createRemoteAuthService } from './remoteAuthService';
import type {
  AppLanguage,
  AuthProvider as Provider,
  AuthResult,
  AuthService,
  AuthUser,
  ShopProfile,
} from './types';
import type { ProfileValues, SignUpValues } from './validation';

export type AuthState =
  | { status: 'loading' }
  | { status: 'signedOut' }
  | { status: 'needsProfile'; user: AuthUser }
  | { status: 'ready'; user: AuthUser; profile: ShopProfile };

export interface AuthContextValue {
  state: AuthState;
  signUp(values: SignUpValues): Promise<AuthResult>;
  signIn(email: string, password: string): Promise<AuthResult>;
  completeProfile(values: ProfileValues): Promise<AuthResult>;
  /** Switch the app language now and save it to the signed-in profile. */
  setPreferredLanguage(lang: AppLanguage): Promise<void>;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function buildProfile(
  values: ProfileValues,
  email: string,
  provider: Provider,
  now: Date = new Date(),
): ShopProfile {
  return {
    shopkeeper_name: values.shopkeeper_name,
    shop_name: values.shop_name,
    phone: values.phone,
    email,
    gst_no: values.gst_no,
    preferred_language: values.preferred_language,
    voice_rate: 1.0,
    city: values.city,
    shop_id: config.SHOP_ID,
    auth_provider: provider,
    // The demo has no onboarding step, so a saved profile is ready to use.
    onboarded: true,
    created_at: now.toISOString(),
  };
}

interface Props {
  children: ReactNode;
  /** Tests pass a service with in-memory storage. */
  service?: AuthService;
}

export function AuthProvider({ children, service: injected }: Props) {
  // A backend URL → accounts on the backend; none → demo accounts on the phone.
  const service = useMemo(
    () =>
      injected ??
      (config.USE_MOCK
        ? createLocalAuthService()
        : createRemoteAuthService(config.API_URL)),
    [injected],
  );
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  // While sign-up writes the profile, ignore the auth listener so the screen
  // doesn't flash "needs profile" between account creation and profile save.
  const signingUp = useRef(false);
  // Drops results from an older auth change (e.g. a profile read that
  // finishes after the user already signed out).
  const generation = useRef(0);

  const goReady = useCallback((user: AuthUser, profile: ShopProfile) => {
    setState({ status: 'ready', user, profile });
    void setLanguage(profile.preferred_language);
  }, []);

  useEffect(() => {
    return service.onAuthChanged(async user => {
      if (signingUp.current) return;
      const mine = ++generation.current;
      if (!user) {
        setState({ status: 'signedOut' });
        return;
      }
      const profile = await service.getProfile(user.uid).catch(() => null);
      if (mine !== generation.current) return;
      if (profile) goReady(user, profile);
      else setState({ status: 'needsProfile', user });
    });
  }, [service, goReady]);

  const signUp = useCallback(
    async (values: SignUpValues): Promise<AuthResult> => {
      signingUp.current = true;
      try {
        if (service.signUpWithProfile) {
          const created = await service.signUpWithProfile(values);
          if (!created.ok) return created;
          generation.current++;
          goReady(created.user, created.profile);
          return { ok: true, user: created.user };
        }
        const result = await service.signUp(values.email, values.password);
        if (!result.ok) return result;
        generation.current++;
        const profile = buildProfile(values, values.email, 'password');
        try {
          await service.saveProfile(result.user.uid, profile);
          goReady(result.user, profile);
        } catch {
          // A1: stay signed in and finish on Complete profile.
          setState({ status: 'needsProfile', user: result.user });
        }
        return result;
      } finally {
        signingUp.current = false;
      }
    },
    [service, goReady],
  );

  const completeProfile = useCallback(
    async (values: ProfileValues): Promise<AuthResult> => {
      if (state.status !== 'needsProfile') {
        return { ok: false, messageKey: 'auth.error.generic' };
      }
      const { user } = state;
      const profile = buildProfile(values, user.email ?? '', user.provider);
      try {
        await service.saveProfile(user.uid, profile);
      } catch {
        return { ok: false, messageKey: 'auth.error.generic' };
      }
      goReady(user, profile);
      return { ok: true, user };
    },
    [service, state, goReady],
  );

  const setPreferredLanguage = useCallback(
    async (lang: AppLanguage) => {
      void setLanguage(lang);
      if (state.status !== 'ready') return;
      const profile = { ...state.profile, preferred_language: lang };
      setState({ ...state, profile });
      // The switch already happened on screen; a failed save only means the
      // old language comes back on the next sign-in.
      await service.saveProfile(state.user.uid, profile).catch(() => {});
    },
    [service, state],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      signUp,
      signIn: (email, password) => service.signIn(email, password),
      completeProfile,
      setPreferredLanguage,
      signOut: () => service.signOut(),
    }),
    [state, signUp, completeProfile, setPreferredLanguage, service],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
