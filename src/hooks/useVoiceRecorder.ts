import { useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeRecordedAudio,
  pickSupportedRecorderMime,
} from '../lib/audioEncoder';

export const WAVEFORM_BAR_COUNT = 20;

export type VoiceRecorderStatus =
  | 'idle'
  | 'recording'
  | 'encoding'
  | 'ready'
  | 'error';

export interface RecordedAudio {
  blob: Blob;
  mime: string;
  durationSec: number;
}

export interface UseVoiceRecorderResult {
  status: VoiceRecorderStatus;
  error: string | null;
  durationSec: number;
  levels: number[];
  recordedAudio: RecordedAudio | null;
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  clearRecording: () => void;
  loadExistingAudio: (audio: RecordedAudio | null) => void;
}

const ZERO_LEVELS: number[] = Array.from(
  { length: WAVEFORM_BAR_COUNT },
  () => 0,
);

/**
 * Format a duration in seconds as `MM:SS`.
 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '00:00';
  }
  const wholeSeconds = Math.floor(seconds);
  const mins = Math.floor(wholeSeconds / 60);
  const secs = wholeSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  const globalObj = globalThis as typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };
  return globalObj.AudioContext ?? globalObj.webkitAudioContext;
}

function computeWaveformBars(
  frequencyData: Uint8Array,
  barCount = WAVEFORM_BAR_COUNT,
): number[] {
  if (frequencyData.length === 0) {
    return ZERO_LEVELS;
  }
  const usableBins = Math.max(1, Math.min(frequencyData.length, barCount));
  const bars: number[] = [];
  for (let i = 0; i < barCount; i += 1) {
    const startIdx = Math.floor((i * usableBins) / barCount);
    const endIdx = Math.max(
      startIdx + 1,
      Math.floor(((i + 1) * usableBins) / barCount),
    );
    let sum = 0;
    let count = 0;
    for (let j = startIdx; j < endIdx && j < frequencyData.length; j += 1) {
      sum += frequencyData[j];
      count += 1;
    }
    const avg = count > 0 ? sum / count : 0;
    bars.push(Math.max(0, Math.min(1, avg / 255)));
  }
  return bars;
}

function toFriendlyMicrophoneError(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name: unknown }).name);
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Microphone permission was denied. Allow microphone access in your browser settings and try again.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No microphone was found on this device.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Your microphone is currently in use by another app or browser tab.';
    }
    if (name === 'SecurityError') {
      return 'Microphone access requires a secure HTTPS connection.';
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Could not access the microphone. Please check your device permissions.';
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped tracks.
    }
  }
}

/**
 * Manage microphone capture, live Web Audio waveform metering, and MP3/MP4 normalization.
 */
export function useVoiceRecorder(): UseVoiceRecorderResult {
  const [status, setStatus] = useState<VoiceRecorderStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(ZERO_LEVELS);
  const [recordedAudio, setRecordedAudio] = useState<RecordedAudio | null>(
    null,
  );

  const isMountedRef = useRef(true);
  const sessionIdRef = useRef(0);
  const isStartingRef = useRef(false);

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const timerIdRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtMsRef = useRef<number>(0);
  const activeMimeRef = useRef<string>('');

  const stopMeteringAndTimer = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (timerIdRef.current !== null) {
      window.clearInterval(timerIdRef.current);
      timerIdRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      sourceNodeRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      analyserRef.current = null;
    }
    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
        void ctx.close().catch(() => {});
      }
    }
  }, []);

  const cleanupAllCaptureResources = useCallback(
    (abortRecorder: boolean) => {
      stopMeteringAndTimer();

      const recorder = mediaRecorderRef.current;
      if (recorder) {
        if (abortRecorder) {
          recorder.ondataavailable = null;
          recorder.onstop = null;
          recorder.onerror = null;
        }
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // Ignore stop errors during teardown.
          }
        }
        mediaRecorderRef.current = null;
      }

      stopStreamTracks(mediaStreamRef.current);
      mediaStreamRef.current = null;
      chunksRef.current = [];
    },
    [stopMeteringAndTimer],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sessionIdRef.current += 1;
      isStartingRef.current = false;
      cleanupAllCaptureResources(true);
    };
  }, [cleanupAllCaptureResources]);

  const startRecording = useCallback(async () => {
    if (isStartingRef.current || mediaRecorderRef.current?.state === 'recording') {
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setStatus('error');
      setError('Voice recording is not supported in this browser.');
      return;
    }

    cleanupAllCaptureResources(true);
    const sessionId = ++sessionIdRef.current;
    isStartingRef.current = true;
    setError(null);
    setRecordedAudio(null);
    setDurationSec(0);
    setLevels(ZERO_LEVELS);

    let stream: MediaStream | null = null;

    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      if (!isMountedRef.current || sessionIdRef.current !== sessionId) {
        stopStreamTracks(stream);
        return;
      }

      mediaStreamRef.current = stream;
      chunksRef.current = [];

      const preferredMime = pickSupportedRecorderMime();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      activeMimeRef.current = preferredMime || recorder.mimeType || 'audio/webm';
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        if (!isMountedRef.current || sessionIdRef.current !== sessionId) {
          return;
        }
        cleanupAllCaptureResources(true);
        setLevels(ZERO_LEVELS);
        setStatus('error');
        setError('Recording failed unexpectedly. Please try again.');
      };

      recorder.onstop = () => {
        stopMeteringAndTimer();
        stopStreamTracks(mediaStreamRef.current);
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;

        if (!isMountedRef.current || sessionIdRef.current !== sessionId) {
          return;
        }

        const recordedChunks = chunksRef.current;
        chunksRef.current = [];
        const fallbackMime =
          activeMimeRef.current || recorder.mimeType || 'audio/webm';
        const rawBlob = new Blob(recordedChunks, { type: fallbackMime });
        const elapsedSec = Math.max(
          0.1,
          (Date.now() - startedAtMsRef.current) / 1000,
        );

        void normalizeRecordedAudio(rawBlob, elapsedSec)
          .then((normalized) => {
            if (!isMountedRef.current || sessionIdRef.current !== sessionId) {
              return;
            }
            setRecordedAudio(normalized);
            setDurationSec(normalized.durationSec);
            setLevels(ZERO_LEVELS);
            setStatus('ready');
            setError(null);
          })
          .catch((encodeErr) => {
            if (!isMountedRef.current || sessionIdRef.current !== sessionId) {
              return;
            }
            setRecordedAudio(null);
            setLevels(ZERO_LEVELS);
            setStatus('error');
            setError(
              encodeErr instanceof Error && encodeErr.message
                ? encodeErr.message
                : 'Failed to process recorded audio.',
            );
          });
      };

      const AudioCtx = getAudioContextConstructor();
      if (AudioCtx) {
        try {
          const audioCtx = new AudioCtx();
          audioContextRef.current = audioCtx;
          if (
            audioCtx.state === 'suspended' &&
            typeof audioCtx.resume === 'function'
          ) {
            void audioCtx.resume().catch(() => {});
          }
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          analyser.smoothingTimeConstant = 0.75;
          source.connect(analyser);

          sourceNodeRef.current = source;
          analyserRef.current = analyser;

          const frequencyData = new Uint8Array(analyser.frequencyBinCount);
          const sampleLevels = () => {
            if (
              !isMountedRef.current ||
              sessionIdRef.current !== sessionId ||
              !analyserRef.current
            ) {
              return;
            }
            analyserRef.current.getByteFrequencyData(frequencyData);
            setLevels(computeWaveformBars(frequencyData, WAVEFORM_BAR_COUNT));
            rafIdRef.current = window.requestAnimationFrame(sampleLevels);
          };

          rafIdRef.current = window.requestAnimationFrame(sampleLevels);
        } catch {
          // Continue recording even if Web Audio metering is unavailable.
        }
      }

      startedAtMsRef.current = Date.now();
      timerIdRef.current = window.setInterval(() => {
        if (!isMountedRef.current || sessionIdRef.current !== sessionId) {
          return;
        }
        setDurationSec(Math.floor((Date.now() - startedAtMsRef.current) / 1000));
      }, 200);

      recorder.start();
      setStatus('recording');
    } catch (err) {
      if (stream) {
        stopStreamTracks(stream);
      }
      cleanupAllCaptureResources(true);
      if (isMountedRef.current && sessionIdRef.current === sessionId) {
        setLevels(ZERO_LEVELS);
        setStatus('error');
        setError(toFriendlyMicrophoneError(err));
      }
    } finally {
      isStartingRef.current = false;
    }
  }, [cleanupAllCaptureResources, stopMeteringAndTimer]);

  const stopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      cleanupAllCaptureResources(true);
      return;
    }

    stopMeteringAndTimer();
    setLevels(ZERO_LEVELS);
    setStatus('encoding');

    try {
      recorder.stop();
    } catch {
      cleanupAllCaptureResources(true);
      if (isMountedRef.current) {
        setStatus('error');
        setError('Could not finalize the recording.');
      }
    }
  }, [cleanupAllCaptureResources, stopMeteringAndTimer]);

  const clearRecording = useCallback(() => {
    sessionIdRef.current += 1;
    isStartingRef.current = false;
    cleanupAllCaptureResources(true);
    setRecordedAudio(null);
    setDurationSec(0);
    setLevels(ZERO_LEVELS);
    setError(null);
    setStatus('idle');
  }, [cleanupAllCaptureResources]);

  const loadExistingAudio = useCallback(
    (audio: RecordedAudio | null) => {
      sessionIdRef.current += 1;
      isStartingRef.current = false;
      cleanupAllCaptureResources(true);
      setLevels(ZERO_LEVELS);
      setError(null);
      if (audio) {
        setRecordedAudio(audio);
        setDurationSec(audio.durationSec);
        setStatus('ready');
      } else {
        setRecordedAudio(null);
        setDurationSec(0);
        setStatus('idle');
      }
    },
    [cleanupAllCaptureResources],
  );

  return {
    status,
    error,
    durationSec,
    levels,
    recordedAudio,
    startRecording,
    stopRecording,
    clearRecording,
    loadExistingAudio,
  };
}
