import { AlertCircle, Loader2, Mic, Square, Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import {
  formatDuration,
  useVoiceRecorder,
  type RecordedAudio,
} from '../hooks/useVoiceRecorder';
import { AudioWaveformPlayer } from './AudioWaveformPlayer';

export interface VoiceRecorderStripProps {
  initialAudio?: RecordedAudio | null;
  onChange?: (audio: RecordedAudio | null) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * Tactile voice memo recorder strip with live 20-bar AnalyserNode waveform,
 * IBM Plex Mono MM:SS timer, error recovery, and inline AudioWaveformPlayer preview.
 */
export function VoiceRecorderStrip({
  initialAudio,
  onChange,
  disabled = false,
  className = '',
}: VoiceRecorderStripProps) {
  const {
    status,
    error,
    durationSec,
    levels,
    recordedAudio,
    startRecording,
    stopRecording,
    clearRecording,
    loadExistingAudio,
  } = useVoiceRecorder();

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const recordedAudioRef = useRef<RecordedAudio | null>(recordedAudio);
  recordedAudioRef.current = recordedAudio;

  const prevInitialRef = useRef<RecordedAudio | null | undefined>(undefined);
  const lastNotifiedRef = useRef<RecordedAudio | null>(initialAudio ?? null);
  const skipNextNotifyRef = useRef(false);

  useEffect(() => {
    if (initialAudio === undefined || prevInitialRef.current === initialAudio) {
      return;
    }
    prevInitialRef.current = initialAudio;
    lastNotifiedRef.current = initialAudio;
    if (initialAudio === recordedAudioRef.current) {
      skipNextNotifyRef.current = false;
      return;
    }
    skipNextNotifyRef.current = true;
    loadExistingAudio(initialAudio);
  }, [initialAudio, loadExistingAudio]);

  useEffect(() => {
    if (skipNextNotifyRef.current) {
      if (recordedAudio === prevInitialRef.current) {
        skipNextNotifyRef.current = false;
      }
      return;
    }
    if (recordedAudio === lastNotifiedRef.current) {
      return;
    }
    lastNotifiedRef.current = recordedAudio;
    onChangeRef.current?.(recordedAudio);
  }, [recordedAudio]);

  if (status === 'ready' && recordedAudio) {
    return (
      <div className={`flex flex-col sm:flex-row sm:items-center gap-2.5 ${className}`}>
        <AudioWaveformPlayer
          previewAudio={recordedAudio}
          className="flex-1 min-w-0"
        />
        <button
          type="button"
          onClick={clearRecording}
          disabled={disabled}
          aria-label="Clear recording"
          className="print-btn print-btn-surface px-3 py-2 rounded-sm text-xs shrink-0"
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" />
          <span>Clear</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`rounded-sm border-[1.5px] p-3 ${className}`}
      style={{
        borderColor: 'var(--border-ink)',
        backgroundColor: 'var(--bg-alt)',
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        {status === 'recording' ? (
          <button
            type="button"
            onClick={stopRecording}
            disabled={disabled}
            aria-label="Stop recording"
            className="print-btn print-btn-accent px-3.5 py-2 rounded-sm text-sm shrink-0"
          >
            <Square className="w-4 h-4 fill-current" aria-hidden="true" />
            <span>Stop Recording</span>
          </button>
        ) : status === 'encoding' ? (
          <button
            type="button"
            disabled
            aria-label="Encoding voice memo"
            className="print-btn print-btn-surface px-3.5 py-2 rounded-sm text-sm shrink-0"
          >
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Preparing Audio</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void startRecording()}
            disabled={disabled}
            aria-label={status === 'error' ? 'Try again' : 'Start recording'}
            className="print-btn print-btn-surface px-3.5 py-2 rounded-sm text-sm shrink-0"
          >
            <Mic className="w-4 h-4" aria-hidden="true" />
            <span>{status === 'error' ? 'Try Again' : 'Start Recording'}</span>
          </button>
        )}

        <div
          data-testid="live-waveform"
          aria-hidden="true"
          className="flex-1 min-w-[140px] h-8 flex items-center gap-[3px] px-2 rounded-sm border"
          style={{
            borderColor: 'var(--border-ink)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          {levels.map((level, index) => {
            const clamped = Math.max(0, Math.min(1, level));
            const heightPct =
              status === 'recording'
                ? Math.max(14, Math.round(clamped * 100))
                : 14;
            return (
              <span
                key={index}
                data-testid="waveform-bar"
                className="flex-1 rounded-[1px] transition-[height] duration-75"
                style={{
                  height: `${heightPct}%`,
                  backgroundColor:
                    status === 'recording'
                      ? 'var(--accent)'
                      : 'var(--ink-muted)',
                  opacity: status === 'recording' ? 0.95 : 0.35,
                }}
              />
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {status === 'recording' && (
            <span
              className="print-pill px-2 py-1 rounded-sm uppercase tracking-wider"
              style={{
                borderColor: 'var(--accent)',
                color: 'var(--accent)',
              }}
            >
              <span
                className="w-2 h-2 rounded-full animate-pulse"
                style={{ backgroundColor: 'var(--accent)' }}
                aria-hidden="true"
              />
              REC
            </span>
          )}
          <span
            data-testid="recorder-timer"
            className="font-mono-meta text-sm font-medium tabular-nums"
            style={{ color: 'var(--ink)' }}
          >
            {formatDuration(durationSec)}
          </span>
        </div>
      </div>

      {status === 'error' && error && (
        <p
          role="alert"
          className="mt-2.5 flex items-start gap-2 rounded-sm border px-2.5 py-2 text-xs"
          style={{
            borderColor: 'var(--danger)',
            backgroundColor: 'var(--danger-soft)',
            color: 'var(--danger)',
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}
