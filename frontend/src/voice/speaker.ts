/**
 * Reads Parchi's replies aloud with the phone's text-to-speech (SPEC §11.1 Speaker).
 * Works in Expo Go. Gemini's own reply audio (audio_chunk) can replace this later
 * (plan T24b); until then every final reply is spoken here.
 */
import * as Speech from 'expo-speech';
import type { SpeechLocale } from '../i18n';

export interface Speaker {
  speak(
    text: string,
    opts: { locale: SpeechLocale; rate: number; onDone?: () => void },
  ): void;
  stop(): void;
}

export function createSpeaker(): Speaker {
  return {
    speak(text, { locale, rate, onDone }) {
      void Speech.stop();
      Speech.speak(text, {
        language: locale,
        rate,
        onDone,
        onStopped: onDone,
        onError: onDone,
      });
    },
    stop() {
      void Speech.stop();
    },
  };
}

export function createSilentSpeaker(): Speaker {
  return { speak: (_t, { onDone }) => onDone?.(), stop: () => {} };
}
