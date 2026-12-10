import { AlertCircle, Check, Clock } from 'lucide-react';
import { motion } from 'motion/react';
import { MOOD_MAP } from '../lib/moods';
import type { JournalEntry, MoodId, SyncStatus } from '../types/journal';
import { AudioWaveformPlayer } from './AudioWaveformPlayer';

export function formatEntryTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function MoodBadge({ mood }: { mood: MoodId }) {
  const option = MOOD_MAP[mood];
  return (
    <span
      className="print-pill px-2.5 py-1 rounded-sm shrink-0"
      style={{ borderLeftWidth: '4px', borderLeftColor: option.tint }}
    >
      <span aria-hidden="true">{option.emoji}</span>
      <span>{option.label}</span>
    </span>
  );
}

function SyncStatusGlyph({ status }: { status: SyncStatus }) {
  if (status === 'pending_upsert' || status === 'pending_delete') {
    return (
      <span
        title="Pending cloud sync"
        aria-label="Pending cloud sync"
        className="inline-flex items-center"
        style={{ color: 'var(--ink-muted)' }}
      >
        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span
        title="Sync error"
        aria-label="Sync error"
        className="inline-flex items-center"
        style={{ color: 'var(--danger)' }}
      >
        <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
      </span>
    );
  }
  if (status === 'synced') {
    return (
      <span
        title="Synced to cloud"
        aria-label="Synced to cloud"
        className="inline-flex items-center"
        style={{ color: 'var(--sage)' }}
      >
        <Check className="w-3.5 h-3.5" aria-hidden="true" />
      </span>
    );
  }
  return null;
}

export interface EntryCardProps {
  entry: JournalEntry;
  onOpen: (entry: JournalEntry) => void;
  index?: number;
}

/**
 * Tactile journal archive card displaying mood pill, timestamp, Instrument Serif title,
 * text preview, and inline scrubbable audio player when attached.
 */
export function EntryCard({ entry, onOpen, index = 0 }: EntryCardProps) {
  const displayTitle = entry.title.trim() || 'Untitled Note';
  const hasTitle = entry.title.trim().length > 0;

  return (
    <motion.article
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, delay: Math.min(index * 0.04, 0.24) }}
      whileTap={{ scale: 0.995 }}
      className="print-card print-card-interactive rounded-sm p-4 sm:p-5 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <MoodBadge mood={entry.mood} />

        <div className="flex items-center gap-2">
          <time
            dateTime={entry.createdAt}
            className="font-mono-meta text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {formatEntryTimestamp(entry.createdAt)}
          </time>
          <SyncStatusGlyph status={entry.syncStatus} />
        </div>
      </div>

      <button
        type="button"
        onClick={() => onOpen(entry)}
        className="w-full text-left cursor-pointer space-y-1.5 rounded-sm focus:outline-none focus-visible:ring-2"
        style={{ outlineColor: 'var(--accent)' }}
      >
        <h3
          className="font-display text-xl sm:text-2xl leading-snug"
          style={{
            color: hasTitle ? 'var(--ink)' : 'var(--ink-muted)',
          }}
        >
          {displayTitle}
        </h3>

        {entry.text.trim().length > 0 && (
          <p
            className="text-sm leading-relaxed line-clamp-3 whitespace-pre-line"
            style={{ color: 'var(--ink-muted)' }}
          >
            {entry.text}
          </p>
        )}
      </button>

      {entry.hasAudio && (
        <div
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <AudioWaveformPlayer entry={entry} />
        </div>
      )}
    </motion.article>
  );
}
