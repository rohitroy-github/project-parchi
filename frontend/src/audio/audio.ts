/**
 * Microphone + speaker interface.
 *
 * The real version (react-native-live-audio-stream for 16 kHz mic chunks,
 * react-native-audio-api for 24 kHz playback) comes once the Android build
 * works. Until then the no-op version keeps the rest of the app honest.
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
