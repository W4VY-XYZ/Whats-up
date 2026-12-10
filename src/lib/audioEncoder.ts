import { Mp3Encoder } from '@breezystack/lamejs';

const MP3_KBPS = 128;
const MP3_BLOCK_SIZE = 1152;
const PREFERRED_RECORDER_MIMES = [
  'audio/mp4',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/webm;codecs=opus',
  'audio/webm',
] as const;

function toInt16Pcm(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return pcm;
}

function toArrayBufferSlice(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(chunk.byteLength));
  copy.set(chunk);
  return copy;
}

function downmixToMono(audioBuffer: AudioBuffer): Float32Array {
  if (audioBuffer.numberOfChannels <= 1) {
    return audioBuffer.getChannelData(0);
  }

  const length = audioBuffer.length;
  const channels = audioBuffer.numberOfChannels;
  const mono = new Float32Array(length);

  for (let ch = 0; ch < channels; ch += 1) {
    const channelData = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      mono[i] += channelData[i];
    }
  }

  for (let i = 0; i < length; i += 1) {
    mono[i] /= channels;
  }

  return mono;
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  const globalObj = globalThis as typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };
  return globalObj.AudioContext ?? globalObj.webkitAudioContext;
}

function sanitizeDuration(value: number | undefined, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0
    ? fallback
    : 0;
}

/**
 * Encode mono Float32 PCM samples into an `audio/mpeg` MP3 Blob using lamejs.
 */
export function encodePcmToMp3(samples: Float32Array, sampleRate: number): Blob {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`Invalid audio sampleRate: ${sampleRate}`);
  }

  const pcm = toInt16Pcm(samples);
  const encoder = new Mp3Encoder(1, Math.round(sampleRate), MP3_KBPS);
  const chunks: Uint8Array<ArrayBuffer>[] = [];

  for (let offset = 0; offset < pcm.length; offset += MP3_BLOCK_SIZE) {
    const slice = pcm.subarray(offset, offset + MP3_BLOCK_SIZE);
    const encoded = encoder.encodeBuffer(slice);
    if (encoded.length > 0) {
      chunks.push(toArrayBufferSlice(encoded));
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    chunks.push(toArrayBufferSlice(flushed));
  }

  return new Blob(chunks, { type: 'audio/mpeg' });
}

/**
 * Select the best supported MediaRecorder MIME type, preferring `audio/mp4` for iOS compatibility.
 */
export function pickSupportedRecorderMime(): string {
  if (
    typeof MediaRecorder === 'undefined' ||
    typeof MediaRecorder.isTypeSupported !== 'function'
  ) {
    return '';
  }

  for (const mime of PREFERRED_RECORDER_MIMES) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }

  return '';
}

/**
 * Normalize recorded audio for cross-device playback: keep `audio/mp4` as-is,
 * or decode other formats via Web Audio and re-encode to MP3 (`audio/mpeg`).
 */
export async function normalizeRecordedAudio(
  rawBlob: Blob,
  fallbackDurationSec = 0,
): Promise<{ blob: Blob; mime: string; durationSec: number }> {
  const safeFallback = sanitizeDuration(fallbackDurationSec, 0);

  if (rawBlob.type.toLowerCase().startsWith('audio/mp4')) {
    return {
      blob: rawBlob,
      mime: 'audio/mp4',
      durationSec: safeFallback,
    };
  }

  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) {
    throw new Error('Web Audio API AudioContext is not available to decode recorded audio.');
  }

  const audioCtx = new AudioCtx();
  try {
    const arrayBuffer = await rawBlob.arrayBuffer();
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);
    const monoSamples = downmixToMono(decoded);
    const mp3Blob = encodePcmToMp3(monoSamples, decoded.sampleRate);
    const durationSec = sanitizeDuration(decoded.duration, safeFallback);

    return {
      blob: mp3Blob,
      mime: 'audio/mpeg',
      durationSec,
    };
  } finally {
    if (typeof audioCtx.close === 'function') {
      await audioCtx.close().catch(() => {});
    }
  }
}
