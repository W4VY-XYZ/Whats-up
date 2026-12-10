import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  encodePcmToMp3,
  normalizeRecordedAudio,
  pickSupportedRecorderMime,
} from '../audioEncoder';

describe('audioEncoder', () => {
  const originalMediaRecorder = globalThis.MediaRecorder;
  const originalAudioContext = globalThis.AudioContext;

  afterEach(() => {
    globalThis.MediaRecorder = originalMediaRecorder;
    globalThis.AudioContext = originalAudioContext;
    vi.restoreAllMocks();
  });

  describe('encodePcmToMp3', () => {
    it('encodes a Float32Array PCM buffer into a non-empty audio/mpeg Blob', async () => {
      const sampleRate = 44100;
      const durationSec = 0.25;
      const length = Math.floor(sampleRate * durationSec);
      const samples = new Float32Array(length);
      for (let i = 0; i < length; i += 1) {
        samples[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
      }

      const blob = encodePcmToMp3(samples, sampleRate);

      expect(blob).toBeInstanceOf(Blob);
      expect(blob.type).toBe('audio/mpeg');
      expect(blob.size).toBeGreaterThan(0);

      const bytes = new Uint8Array(await blob.arrayBuffer());
      // MP3 frames begin with 11 sync bits (0xFF 0xE0 mask) or an ID3 tag.
      const hasMp3Sync = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
      const hasId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
      expect(hasMp3Sync || hasId3).toBe(true);
    });

    it('clamps out-of-range PCM samples without throwing', () => {
      const samples = new Float32Array(2048);
      samples.fill(2.5, 0, 1024);
      samples.fill(-2.5, 1024, 2048);

      const blob = encodePcmToMp3(samples, 44100);
      expect(blob.type).toBe('audio/mpeg');
      expect(blob.size).toBeGreaterThan(0);
    });

    it('throws on invalid sampleRate', () => {
      expect(() => encodePcmToMp3(new Float32Array(128), 0)).toThrow();
    });
  });

  describe('pickSupportedRecorderMime', () => {
    it('prefers audio/mp4 when supported by MediaRecorder', () => {
      globalThis.MediaRecorder = {
        isTypeSupported: vi.fn((mime: string) =>
          mime === 'audio/mp4' || mime === 'audio/webm;codecs=opus',
        ),
      } as unknown as typeof MediaRecorder;

      expect(pickSupportedRecorderMime()).toBe('audio/mp4');
    });

    it('falls back to audio/webm;codecs=opus then audio/webm when audio/mp4 is unsupported', () => {
      globalThis.MediaRecorder = {
        isTypeSupported: vi.fn((mime: string) => mime === 'audio/webm;codecs=opus'),
      } as unknown as typeof MediaRecorder;
      expect(pickSupportedRecorderMime()).toBe('audio/webm;codecs=opus');

      globalThis.MediaRecorder = {
        isTypeSupported: vi.fn((mime: string) => mime === 'audio/webm'),
      } as unknown as typeof MediaRecorder;
      expect(pickSupportedRecorderMime()).toBe('audio/webm');
    });

    it('returns empty string when MediaRecorder is unavailable or supports none', () => {
      globalThis.MediaRecorder = undefined as unknown as typeof MediaRecorder;
      expect(pickSupportedRecorderMime()).toBe('');

      globalThis.MediaRecorder = {
        isTypeSupported: vi.fn(() => false),
      } as unknown as typeof MediaRecorder;
      expect(pickSupportedRecorderMime()).toBe('');
    });
  });

  describe('normalizeRecordedAudio', () => {
    it('keeps audio/mp4 blobs as-is without invoking AudioContext', async () => {
      const audioCtxSpy = vi.fn();
      globalThis.AudioContext = audioCtxSpy as unknown as typeof AudioContext;

      const rawBlob = new Blob([new Uint8Array([1, 2, 3, 4])], {
        type: 'audio/mp4;codecs=mp4a.40.2',
      });

      const result = await normalizeRecordedAudio(rawBlob, 4.5);

      expect(result.blob).toBe(rawBlob);
      expect(result.mime).toBe('audio/mp4');
      expect(result.durationSec).toBe(4.5);
      expect(audioCtxSpy).not.toHaveBeenCalled();
    });

    it('decodes non-mp4 audio via AudioContext and encodes to audio/mpeg MP3', async () => {
      const sampleRate = 44100;
      const frameCount = 4410;
      const left = new Float32Array(frameCount);
      const right = new Float32Array(frameCount);
      for (let i = 0; i < frameCount; i += 1) {
        left[i] = Math.sin((2 * Math.PI * 330 * i) / sampleRate) * 0.4;
        right[i] = Math.sin((2 * Math.PI * 330 * i) / sampleRate) * 0.6;
      }

      const closeMock = vi.fn().mockResolvedValue(undefined);
      const decodeMock = vi.fn().mockResolvedValue({
        sampleRate,
        length: frameCount,
        duration: 0.1,
        numberOfChannels: 2,
        getChannelData: (ch: number) => (ch === 0 ? left : right),
      });

      class MockAudioContext {
        decodeAudioData = decodeMock;
        close = closeMock;
      }

      globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;

      const rawBlob = new Blob([new Uint8Array([9, 8, 7, 6])], {
        type: 'audio/webm;codecs=opus',
      });
      // Ensure arrayBuffer() is available on Blob in jsdom
      if (typeof rawBlob.arrayBuffer !== 'function') {
        Object.defineProperty(rawBlob, 'arrayBuffer', {
          value: async () => new Uint8Array([9, 8, 7, 6]).buffer,
        });
      }

      const result = await normalizeRecordedAudio(rawBlob, 2);

      expect(decodeMock).toHaveBeenCalledTimes(1);
      expect(closeMock).toHaveBeenCalledTimes(1);
      expect(result.mime).toBe('audio/mpeg');
      expect(result.blob.type).toBe('audio/mpeg');
      expect(result.blob.size).toBeGreaterThan(0);
      expect(result.durationSec).toBeCloseTo(0.1, 3);
    });
  });
});
