/**
 * Browser mic streaming + reply playback for the live backend (Web Audio API).
 * Same contract as liveAudio.ts; Metro picks this file for `expo start --web`.
 *
 * Mic: getUserMedia with the browser's echo cancellation, downsampled to
 * 16 kHz PCM16 and sent in ~100 ms chunks.
 * Speaker: 24 kHz PCM16 chunks scheduled back to back; flush() stops them all.
 * Browsers only allow the mic on https or localhost.
 */
import type { AudioIO } from './audio';
import {
  MIC_SAMPLE_RATE,
  REPLY_SAMPLE_RATE,
  floatToPcm16Base64,
  pcm16Base64ToFloat,
  resample,
} from './pcm';

const CHUNK_SAMPLES = MIC_SAMPLE_RATE / 10; // 100 ms

export function createLiveAudio(): AudioIO | null {
  const AudioCtx: typeof AudioContext | undefined =
    typeof window !== 'undefined'
      ? window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext
      : undefined;
  if (!AudioCtx || typeof navigator === 'undefined' || !navigator.mediaDevices) {
    return null;
  }

  let playCtx: AudioContext | null = null;
  let playHead = 0;
  const playing = new Set<AudioBufferSourceNode>();

  let micCtx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let processor: ScriptProcessorNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;

  const playbackContext = () => {
    if (!playCtx) playCtx = new AudioCtx({ sampleRate: REPLY_SAMPLE_RATE });
    if (playCtx.state === 'suspended') void playCtx.resume();
    return playCtx;
  };

  const stopMic = () => {
    processor?.disconnect();
    source?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    void micCtx?.close().catch(() => {});
    processor = null;
    source = null;
    stream = null;
    micCtx = null;
  };

  return {
    available: true,

    async startMic(onChunk) {
      stopMic();
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch {
        return false;
      }
      // Created inside the tap handler, so autoplay rules allow both contexts.
      playbackContext();
      micCtx = new AudioCtx();
      const rate = micCtx.sampleRate;
      source = micCtx.createMediaStreamSource(stream);
      // ScriptProcessor is deprecated but needs no separate worklet file.
      processor = micCtx.createScriptProcessor(4096, 1, 1);
      let pending = new Float32Array(0);
      processor.onaudioprocess = event => {
        const input = resample(
          event.inputBuffer.getChannelData(0),
          rate,
          MIC_SAMPLE_RATE,
        );
        const joined = new Float32Array(pending.length + input.length);
        joined.set(pending);
        joined.set(input, pending.length);
        let offset = 0;
        while (joined.length - offset >= CHUNK_SAMPLES) {
          onChunk(floatToPcm16Base64(joined.subarray(offset, offset + CHUNK_SAMPLES)));
          offset += CHUNK_SAMPLES;
        }
        pending = joined.slice(offset);
      };
      source.connect(processor);
      // Must reach a destination to run; outputs silence.
      processor.connect(micCtx.destination);
      return true;
    },

    stopMic,

    play(base64Pcm24k) {
      const samples = pcm16Base64ToFloat(base64Pcm24k);
      if (samples.length === 0) return;
      const ctx = playbackContext();
      const buffer = ctx.createBuffer(1, samples.length, REPLY_SAMPLE_RATE);
      buffer.copyToChannel(samples, 0);
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      const startAt = Math.max(ctx.currentTime + 0.02, playHead);
      node.start(startAt);
      playHead = startAt + buffer.duration;
      playing.add(node);
      node.onended = () => playing.delete(node);
    },

    flush() {
      playing.forEach(node => {
        try {
          node.stop();
        } catch {
          // not started yet
        }
      });
      playing.clear();
      playHead = 0;
    },
  };
}
