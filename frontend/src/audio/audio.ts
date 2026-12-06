/**
 * Microphone + speaker interface.
 *
 * Real versions: liveAudio.ts (phone, react-native-audio-api, needs a
 * development build) and liveAudio.web.ts (browser). The no-op version is
 * used with the mock backend and in Expo Go, where the app falls back to
 * phone speech-to-text and text-to-speech.
 */
export interface AudioIO {
  readonly available: boolean;
  /** Start streaming base64 PCM16 16 kHz mono chunks. Resolves false if unavailable. */
  startMic(onChunk: (base64Pcm16k: string) => void): Promise<boolean>;
  stopMic(): void;
  /** Queue one base64 PCM16 24 kHz chunk of Parchi's reply. */
  play(base64Pcm24k: string): void;
  /** Stop playback now and drop anything queued (barge-in). */
  flush(): void;
}

export function createNoopAudio(): AudioIO {
  return {
    available: false,
    startMic: async () => false,
    stopMic: () => {},
    play: () => {},
    flush: () => {},
  };
}
