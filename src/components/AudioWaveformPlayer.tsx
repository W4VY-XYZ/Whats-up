import { AlertCircle, Loader2, Pause, Play } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { useAppSession } from '../context/AppSessionContext';
import { formatDuration, type RecordedAudio } from '../hooks/useVoiceRecorder';
import { getAudioBlob } from '../lib/entriesRepository';
import { downloadRemoteAudio } from '../lib/syncEngine';
import type { JournalEntry } from '../types/journal';

const PLAYER_BAR_COUNT = 28;
const KEYBOARD_SEEK_STEP_SEC = 5;

export interface AudioWaveformPlayerProps {
  entry?: JournalEntry;
  previewAudio?: RecordedAudio | null;
  className?: string;
}

interface WaveformPlayerViewProps {
  seedKey: string;
  blob: Blob | null;
  initialDurationSec: number;
  isLoading: boolean;
  error: string | null;
  onRequestLoad?: () => Promise<Blob | null>;
  className?: string;
}

function buildDeterministicWaveform(seedKey: string, count = PLAYER_BAR_COUNT): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const bars: number[] = [];
  for (let i = 0; i < count; i += 1) {
    hash ^= (i + 1) * 374761393;
    hash = Math.imul(hash, 668265263);
    const normalized = ((hash >>> 0) % 1000) / 1000;
    const envelope = 0.25 + 0.75 * Math.sin(((i + 0.5) / count) * Math.PI);
    const height = Math.max(0.2, Math.min(1, 0.22 + normalized * 0.65 * envelope + 0.13));
    bars.push(height);
  }
  return bars;
}

function WaveformPlayerView({
  seedKey,
  blob,
  initialDurationSec,
  isLoading,
  error: externalError,
  onRequestLoad,
  className = '',
}: WaveformPlayerViewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const pendingAutoPlayRef = useRef(false);

  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(() =>
    Number.isFinite(initialDurationSec) && initialDurationSec > 0
      ? initialDurationSec
      : 0,
  );
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  const bars = useMemo(
    () => buildDeterministicWaveform(`${seedKey}:${blob?.size ?? 0}`),
    [blob?.size, seedKey],
  );

  useEffect(() => {
    pendingAutoPlayRef.current = false;
  }, [seedKey]);

  useEffect(() => {
    setDuration(
      Number.isFinite(initialDurationSec) && initialDurationSec > 0
        ? initialDurationSec
        : 0,
    );
    setCurrentTime(0);
    setIsPlaying(false);
    setPlaybackError(null);
  }, [initialDurationSec, seedKey]);

  // Create and immediately revoke Object URLs when blob changes or on unmount.
  useEffect(() => {
    if (!blob) {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setObjectUrl(null);
      setIsPlaying(false);
      return;
    }

    const nextUrl = URL.createObjectURL(blob);
    objectUrlRef.current = nextUrl;
    setObjectUrl(nextUrl);

    return () => {
      URL.revokeObjectURL(nextUrl);
      if (objectUrlRef.current === nextUrl) {
        objectUrlRef.current = null;
      }
    };
  }, [blob]);

  // Resume auto-play once an on-demand download resolves and creates an Object URL.
  useEffect(() => {
    if (!objectUrl || !pendingAutoPlayRef.current) {
      return;
    }
    pendingAutoPlayRef.current = false;
    const el = audioRef.current;
    if (!el) {
      return;
    }
    void el
      .play()
      .then(() => {
        setIsPlaying(true);
        setPlaybackError(null);
      })
      .catch(() => {
        setIsPlaying(false);
        setPlaybackError('Audio playback could not start.');
      });
  }, [objectUrl]);

  const effectiveDuration =
    duration > 0
      ? duration
      : Number.isFinite(initialDurationSec) && initialDurationSec > 0
        ? initialDurationSec
        : 0;

  const progressRatio =
    effectiveDuration > 0
      ? Math.max(0, Math.min(1, currentTime / effectiveDuration))
      : 0;

  const seekToSeconds = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(
        0,
        effectiveDuration > 0 ? Math.min(effectiveDuration, targetSec) : targetSec,
      );
      setCurrentTime(clamped);
      const el = audioRef.current;
      if (el && Number.isFinite(clamped)) {
        try {
          el.currentTime = clamped;
        } catch {
          // Ignore seek errors when metadata is not yet loaded.
        }
      }
    },
    [effectiveDuration],
  );

  const handleTogglePlay = async () => {
    if (isLoading) {
      return;
    }
    setPlaybackError(null);

    if (isPlaying) {
      audioRef.current?.pause();
      setIsPlaying(false);
      return;
    }

    if (!blob && onRequestLoad) {
      pendingAutoPlayRef.current = true;
      const loaded = await onRequestLoad();
      if (!loaded) {
        pendingAutoPlayRef.current = false;
      }
      return;
    }

    const el = audioRef.current;
    if (!el || !objectUrl) {
      return;
    }

    try {
      await el.play();
      setIsPlaying(true);
    } catch {
      setIsPlaying(false);
      setPlaybackError('Audio playback could not start.');
    }
  };

  const handleTrackPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (effectiveDuration <= 0 || !trackRef.current) {
      return;
    }
    const rect = trackRef.current.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    seekToSeconds(ratio * effectiveDuration);
  };

  const handleTrackKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (effectiveDuration <= 0) {
      return;
    }
    const maxSec = effectiveDuration;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      seekToSeconds(Math.min(maxSec, currentTime + KEYBOARD_SEEK_STEP_SEC));
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      seekToSeconds(Math.max(0, currentTime - KEYBOARD_SEEK_STEP_SEC));
    } else if (event.key === 'Home') {
      event.preventDefault();
      seekToSeconds(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      seekToSeconds(maxSec);
    }
  };

  const displayedError = externalError ?? playbackError;
  const activeBars = Math.round(progressRatio * bars.length);
  const ariaValueMax =
    effectiveDuration > 0 ? Math.max(1, Math.round(effectiveDuration)) : 0;
  const ariaValueNow = Math.max(
    0,
    Math.min(ariaValueMax, Math.round(currentTime)),
  );

  return (
    <div
      className={`rounded-sm border-[1.5px] px-3 py-2.5 ${className}`}
      style={{
        borderColor: 'var(--border-ink)',
        backgroundColor: 'var(--bg-alt)',
      }}
    >
      <audio
        ref={audioRef}
        src={objectUrl ?? undefined}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const mediaDuration = e.currentTarget.duration;
          if (Number.isFinite(mediaDuration) && mediaDuration > 0) {
            setDuration(mediaDuration);
          }
        }}
        onDurationChange={(e) => {
          const mediaDuration = e.currentTarget.duration;
          if (Number.isFinite(mediaDuration) && mediaDuration > 0) {
            setDuration(mediaDuration);
          }
        }}
        onTimeUpdate={(e) => {
          setCurrentTime(e.currentTarget.currentTime);
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
        onError={() => {
          setIsPlaying(false);
          setPlaybackError('Unable to decode this voice memo.');
        }}
      />

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void handleTogglePlay()}
          disabled={isLoading}
          aria-label={
            isLoading
              ? 'Loading voice memo'
              : isPlaying
                ? 'Pause voice memo'
                : 'Play voice memo'
          }
          className="print-btn print-btn-accent w-9 h-9 rounded-sm shrink-0 p-0"
        >
          {isLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : isPlaying ? (
            <Pause className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Play className="w-4 h-4" aria-hidden="true" />
          )}
        </button>

        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="Audio playback position"
          aria-valuemin={0}
          aria-valuemax={ariaValueMax}
          aria-valuenow={ariaValueNow}
          aria-valuetext={`${formatDuration(currentTime)} of ${formatDuration(effectiveDuration)}`}
          onPointerDown={handleTrackPointerDown}
          onKeyDown={handleTrackKeyDown}
          className="flex-1 h-8 flex items-center gap-[3px] cursor-pointer select-none focus:outline-none focus-visible:ring-2"
          style={{
            // Uses accent ring in focus-visible
            outlineColor: 'var(--accent)',
          }}
        >
          {bars.map((height, index) => {
            const isPlayed = index < activeBars;
            return (
              <span
                key={index}
                aria-hidden="true"
                className="flex-1 rounded-[1px] transition-colors duration-100"
                style={{
                  height: `${Math.round(height * 100)}%`,
                  backgroundColor: isPlayed
                    ? 'var(--accent)'
                    : 'var(--ink-muted)',
                  opacity: isPlayed ? 1 : 0.4,
                }}
              />
            );
          })}
        </div>

        <span
          className="font-mono-meta text-xs tabular-nums shrink-0"
          style={{ color: 'var(--ink)' }}
        >
          {formatDuration(currentTime)} / {formatDuration(effectiveDuration)}
        </span>
      </div>

      {displayedError && (
        <p
          role="alert"
          className="mt-2 flex items-center gap-1.5 text-xs"
          style={{ color: 'var(--danger)' }}
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{displayedError}</span>
        </p>
      )}
    </div>
  );
}

function EntryAudioWaveformPlayer({
  entry,
  className = '',
}: {
  entry: JournalEntry;
  className?: string;
}) {
  const { database, getSupabaseClient } = useAppSession();
  const [blob, setBlob] = useState<Blob | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeEntryKeyRef = useRef<string>('');

  const entryKey = `${entry.id}:${entry.audioLocalKey ?? ''}:${entry.audioStoragePath ?? ''}`;
  activeEntryKeyRef.current = entryKey;

  useEffect(() => {
    let cancelled = false;
    setBlob(null);
    setError(null);

    if (!entry.hasAudio || !entry.audioLocalKey) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    void getAudioBlob(entry.audioLocalKey, database)
      .then((record) => {
        if (cancelled || activeEntryKeyRef.current !== entryKey) {
          return;
        }
        if (record) {
          setBlob(record.blob);
        }
      })
      .catch(() => {
        if (!cancelled && activeEntryKeyRef.current === entryKey) {
          setError('Could not load local audio recording.');
        }
      })
      .finally(() => {
        if (!cancelled && activeEntryKeyRef.current === entryKey) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [database, entry.audioLocalKey, entry.hasAudio, entryKey]);

  const handleRequestRemoteLoad = useCallback(async (): Promise<Blob | null> => {
    if (!entry.hasAudio) {
      return null;
    }

    if (entry.audioLocalKey) {
      const localRecord = await getAudioBlob(entry.audioLocalKey, database);
      if (localRecord) {
        if (activeEntryKeyRef.current === entryKey) {
          setBlob(localRecord.blob);
        }
        return localRecord.blob;
      }
    }

    if (!entry.audioStoragePath) {
      setError('This voice memo is unavailable offline.');
      return null;
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      setError('Sign in while online to download this voice memo.');
      return null;
    }

    setIsLoading(true);
    setError(null);
    try {
      const downloaded = await downloadRemoteAudio({
        audioPath: entry.audioStoragePath,
        entryId: entry.id,
        mime: entry.audioMime ?? 'audio/mpeg',
        durationSec: entry.audioDurationSec,
        supabase,
        database,
      });
      if (activeEntryKeyRef.current === entryKey) {
        setBlob(downloaded);
      }
      return downloaded;
    } catch (err) {
      if (activeEntryKeyRef.current === entryKey) {
        setError(
          err instanceof Error && err.message
            ? err.message
            : 'Failed to download voice memo.',
        );
      }
      return null;
    } finally {
      if (activeEntryKeyRef.current === entryKey) {
        setIsLoading(false);
      }
    }
  }, [
    database,
    entry.audioDurationSec,
    entry.audioLocalKey,
    entry.audioMime,
    entry.audioStoragePath,
    entry.hasAudio,
    entry.id,
    entryKey,
    getSupabaseClient,
  ]);

  return (
    <WaveformPlayerView
      seedKey={entryKey}
      blob={blob}
      initialDurationSec={entry.audioDurationSec ?? 0}
      isLoading={isLoading}
      error={error}
      onRequestLoad={handleRequestRemoteLoad}
      className={className}
    />
  );
}

/**
 * Custom scrubbable waveform audio player for persisted journal entries or live recording previews.
 */
export function AudioWaveformPlayer({
  entry,
  previewAudio,
  className = '',
}: AudioWaveformPlayerProps) {
  if (previewAudio) {
    return (
      <WaveformPlayerView
        seedKey={`preview:${previewAudio.mime}:${previewAudio.durationSec}`}
        blob={previewAudio.blob}
        initialDurationSec={previewAudio.durationSec}
        isLoading={false}
        error={null}
        className={className}
      />
    );
  }

  if (!entry || !entry.hasAudio) {
    return null;
  }

  return <EntryAudioWaveformPlayer entry={entry} className={className} />;
}
