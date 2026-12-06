/**
 * Phone mic streaming + reply playback for the live backend (react-native-audio-api).
 *
 * Mic: 16 kHz mono PCM16 chunks (~100 ms) with the platform echo canceller on,
 * so Parchi's voice from the loudspeaker doesn't count as the shopkeeper
 * talking and trigger a false barge-in.
 * Speaker: 24 kHz PCM16 chunks from Gemini, played back to back in a queue;
 * flush() drops everything at once when the server says `interrupted`.
 *
 * The native module isn't in Expo Go. Then createLiveAudio() returns null and
 * the app falls back to phone speech-to-text + text-to-speech.
 * Web uses liveAudio.web.ts instead (Metro picks it by extension).
 */
import { TurboModuleRegistry } from 'react-native';
import type { AudioIO } from './audio';
import {
  MIC_SAMPLE_RATE,
  REPLY_SAMPLE_RATE,
  floatToPcm16Base64,
  pcm16Base64ToFloat,
  resample,
} from './pcm';

type AudioApi = typeof import('react-native-audio-api');
type Ctx = InstanceType<AudioApi['AudioContext']>;
type Queue = ReturnType<Ctx['createBufferQueueSource']>;
type Recorder = InstanceType<AudioApi['AudioRecorder']>;

function loadAudioApi(): AudioApi | null {
  // Check before require: the package installs its native bindings on import
  // and throws without them (Expo Go), and Metro shows a lazy require that
  // throws on the red error screen even inside try/catch.
  if (!TurboModuleRegistry.get('AudioAPIModule')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const api = require('react-native-audio-api') as AudioApi;
    return typeof api.AudioContext === 'function' ? api : null;
  } catch {
    return null;
  }
}

export function createLiveAudio(api: AudioApi | null = loadAudioApi()): AudioIO | null {
  if (!api) return null;
  const { AudioContext, AudioRecorder, AudioManager } = api;

  let ctx: Ctx | null = null;
  let queue: Queue | null = null;
  let recorder: Recorder | null = null;
  let sessionReady = false;

  const prepareSession = async () => {
    if (sessionReady) return;
    AudioManager.setSystemOptions({
      // Record and play at once, loudspeaker by default, voice processing on.
      ios: {
        category: 'playAndRecord',
        mode: 'voiceChat',
        options: ['defaultToSpeaker', 'allowBluetoothHFP'],
      },
      android: { mode: 'inCommunication', communicationDevice: 'speaker' },
    });
    await AudioManager.setAudioSessionActivity(true);
    sessionReady = true;
  };

  const context = (): Ctx => {
    if (!ctx) ctx = new AudioContext({ sampleRate: REPLY_SAMPLE_RATE });
    return ctx;
  };

  const ensureQueue = (): Queue => {
    if (queue) return queue;
    const c = context();
    const q = c.createBufferQueueSource();
    q.connect(c.destination);
    q.start();
    queue = q;
    return q;
  };

  return {
    available: true,

    async startMic(onChunk) {
      try {
        const permission = await AudioManager.requestRecordingPermissions();
        if (permission !== 'Granted') return false;
        await prepareSession();
        recorder?.clearOnAudioReady();
        await recorder?.stop();
        const rec = new AudioRecorder({
          androidInputPreset: 'voiceCommunication',
          iosVoiceProcessing: true,
        });
        rec.onAudioReady(
          { sampleRate: MIC_SAMPLE_RATE, bufferLength: 1600, channelCount: 1 },
          ({ buffer }) => {
            const samples = resample(
              buffer.getChannelData(0),
              buffer.sampleRate,
              MIC_SAMPLE_RATE,
            );
            onChunk(floatToPcm16Base64(samples));
          },
        );
        const result = await rec.start();
        if (result.status !== 'success') {
          rec.clearOnAudioReady();
          return false;
        }
        recorder = rec;
        return true;
      } catch {
        return false;
      }
    },

    stopMic() {
      const rec = recorder;
      recorder = null;
      if (!rec) return;
      rec.clearOnAudioReady();
      rec.stop().catch(() => {});
    },

    play(base64Pcm24k) {
      try {
        const samples = pcm16Base64ToFloat(base64Pcm24k);
        if (samples.length === 0) return;
        const c = context();
        const buffer = c.createBuffer(1, samples.length, REPLY_SAMPLE_RATE);
        buffer.copyToChannel(samples, 0);
        ensureQueue().enqueueBuffer(buffer);
      } catch {
        // A bad chunk must not break the conversation.
      }
    },

    flush() {
      const q = queue;
      queue = null; // next play() starts a fresh queue
      if (!q) return;
      try {
        q.clearBuffers();
        q.stop();
        q.disconnect();
      } catch {
        // already stopped
      }
    },
  };
}
