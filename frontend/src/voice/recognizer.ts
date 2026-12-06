/**
 * Phone speech-to-text (SPEC §11.1 SpeechRecognizer, Phase A).
 *
 * Uses expo-speech-recognition: Android/iOS recognizer in a development build,
 * the browser's SpeechRecognition on web. Expo Go doesn't include the native
 * module, so it's loaded lazily: when missing, `available` is false and the
 * screen offers typing instead of crashing.
 */
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import type { SpeechLocale } from '../i18n';

export type RecognizerError =
  | 'no-speech'
  | 'permission'
  | 'unavailable'
  | 'other';

export interface Recognizer {
  readonly available: boolean;
  /** Asks for mic permission the first time. Resolves once listening starts (or fails). */
  start(locale: SpeechLocale): Promise<boolean>;
  /** Stop and deliver what was heard as a final result. */
  stop(): void;
  /** Stop and throw away what was heard. */
  abort(): void;
  onPartial(cb: (text: string) => void): () => void;
  onFinal(cb: (text: string) => void): () => void;
  onError(cb: (error: RecognizerError) => void): () => void;
  /** Always the last event of a session, after final or error. */
  onEnd(cb: () => void): () => void;
}

type Module =
  typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule;

function loadModule(): Module | null {
  // Check before require: a lazy require that throws is reported to the red
  // error screen by Metro even inside try/catch. Web needs no native module.
  if (
    Platform.OS !== 'web' &&
    !requireOptionalNativeModule('ExpoSpeechRecognition')
  ) {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-speech-recognition')
      .ExpoSpeechRecognitionModule as Module;
  } catch {
    return null; // Expo Go, or a build without the module
  }
}

const ERROR_KIND: Record<string, RecognizerError> = {
  'no-speech': 'no-speech',
  'speech-timeout': 'no-speech',
  nomatch: 'no-speech',
  'not-allowed': 'permission',
  'service-not-allowed': 'unavailable',
  'language-not-supported': 'unavailable',
};

export function createRecognizer(
  mod: Module | null = loadModule(),
): Recognizer {
  const available = (() => {
    try {
      return Boolean(mod?.isRecognitionAvailable());
    } catch {
      return false;
    }
  })();

  const listeners = {
    partial: new Set<(t: string) => void>(),
    final: new Set<(t: string) => void>(),
    error: new Set<(e: RecognizerError) => void>(),
    end: new Set<() => void>(),
  };
  const on =
    <T>(set: Set<T>) =>
    (cb: T) => {
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    };

  if (mod && available) {
    mod.addListener('result', event => {
      const text = event.results[0]?.transcript?.trim() ?? '';
      if (!text) return;
      (event.isFinal ? listeners.final : listeners.partial).forEach(cb =>
        cb(text),
      );
    });
    mod.addListener('nomatch', () =>
      listeners.error.forEach(cb => cb('no-speech')),
    );
    mod.addListener('error', event => {
      if (event.error === 'aborted') return; // we asked for it
      const kind = ERROR_KIND[event.error] ?? 'other';
      listeners.error.forEach(cb => cb(kind));
    });
    mod.addListener('end', () => listeners.end.forEach(cb => cb()));
  }

  return {
    available,
    async start(locale) {
      if (!mod || !available) {
        listeners.error.forEach(cb => cb('unavailable'));
        return false;
      }
      const permission = await mod.requestPermissionsAsync();
      if (!permission.granted) {
        listeners.error.forEach(cb => cb('permission'));
        return false;
      }
      mod.start({
        lang: locale,
        interimResults: true,
        maxAlternatives: 1,
        continuous: false,
        // The words the demo depends on, so they're recognised reliably.
        contextualStrings: [
          'Parchi',
          'cheeni',
          'atta',
          'Gupta Traders',
          'Sharma Wholesale',
          'order',
          'bhej do',
        ],
      });
      return true;
    },
    stop: () => mod?.stop(),
    abort: () => mod?.abort(),
    onPartial: on(listeners.partial),
    onFinal: on(listeners.final),
    onError: on(listeners.error),
    onEnd: on(listeners.end),
  };
}
