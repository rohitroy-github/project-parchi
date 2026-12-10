/**
 * Parchi — Kagaz chhodo, Parchi ko bolo.
 *
 * Auth gate (SPEC §4): Login/Sign up → (Complete profile) → voice home,
 * with Inventory and Orders in the ☰ menu.
 * The backend connection opens only once someone is signed in.
 */
import './src/i18n'; // load strings before any screen renders
import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { Backend } from './src/api';
import type { AudioIO } from './src/audio/audio';
import type { PhotoPicker } from './src/camera/notePhoto';
import { AuthProvider, useAuth } from './src/auth/AuthProvider';
import type { AuthService } from './src/auth/types';
import { AuthFlow } from './src/screens/auth/AuthFlow';
import { SignUpScreen } from './src/screens/auth/SignUpScreen';
import { MainScreen } from './src/screens/MainScreen';
import { SessionProvider } from './src/state/SessionProvider';
import { QuotesProvider } from './src/state/QuotesProvider';
import type { QuotesApi } from './src/state/quotes';
import { ShopProvider } from './src/state/ShopProvider';
import { colors } from './src/theme';
import type { Recognizer } from './src/voice/recognizer';
import type { Speaker } from './src/voice/speaker';

type Props = {
  /** Tests inject fakes; the app builds the real ones. */
  backend?: Backend;
  authService?: AuthService;
  recognizer?: Recognizer;
  speaker?: Speaker;
  audio?: AudioIO;
  pickPhoto?: PhotoPicker;
  /** Sample nearby offers while the server can't share real ones; tests can turn it off. */
  sampleQuotes?: boolean;
  /** Tests inject a fake resale-quotes server. */
  quotesApi?: QuotesApi;
};

function Gate({
  backend,
  recognizer,
  speaker,
  audio,
  pickPhoto,
  sampleQuotes = true,
  quotesApi,
}: Omit<Props, 'authService'>) {
  const { state } = useAuth();
  switch (state.status) {
    case 'loading':
      return (
        <View style={styles.center}>
          <ActivityIndicator color={colors.ink} size="large" />
        </View>
      );
    case 'signedOut':
      return <AuthFlow />;
    case 'needsProfile':
      return (
        <SignUpScreen
          mode="profile"
          initialName={state.user.displayName ?? ''}
        />
      );
    case 'ready':
      return (
        <SessionProvider
          backend={backend}
          audio={audio}
          shopId={state.profile.shop_id}
        >
          <ShopProvider ownerId={state.user.uid}>
            <QuotesProvider
              seller={{
                shop_id: state.profile.shop_id,
                shop_name: state.profile.shop_name,
                shopkeeper_name: state.profile.shopkeeper_name,
                phone: state.profile.phone,
                city: state.profile.city,
              }}
              samples={sampleQuotes}
              api={quotesApi}
            >
              <MainScreen
                recognizer={recognizer}
                speaker={speaker}
                pickPhoto={pickPhoto}
              />
            </QuotesProvider>
          </ShopProvider>
        </SessionProvider>
      );
  }
}

export default function App({ authService, ...rest }: Props = {}) {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <StatusBar style="dark" />
        <AuthProvider service={authService}>
          <Gate {...rest} />
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.paper,
  },
});
