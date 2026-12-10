import { AlertCircle, Mic, PenLine, Save } from 'lucide-react';
import { LayoutGroup, motion } from 'motion/react';
import { useState, type FormEvent } from 'react';
import { useAppSession } from '../context/AppSessionContext';
import type { RecordedAudio } from '../hooks/useVoiceRecorder';
import { createEntry } from '../lib/entriesRepository';
import { MOODS } from '../lib/moods';
import type { JournalEntry, MoodId } from '../types/journal';
import { VoiceRecorderStrip } from './VoiceRecorderStrip';

export interface MoodSelectorProps {
  value: MoodId | null;
  onChange: (mood: MoodId) => void;
  layoutGroupId: string;
  ariaLabel?: string;
  disabled?: boolean;
}

/**
 * Six-mood tactile pill selector with spring-animated active highlight.
 * Mood emojis appear strictly inside these mood pills.
 */
export function MoodSelector({
  value,
  onChange,
  layoutGroupId,
  ariaLabel = 'Select mood',
  disabled = false,
}: MoodSelectorProps) {
  return (
    <LayoutGroup id={layoutGroupId}>
      <div
        role="radiogroup"
        aria-label={ariaLabel}
        className="grid grid-cols-3 sm:grid-cols-6 gap-2"
      >
        {MOODS.map((mood) => {
          const isSelected = value === mood.id;
          return (
            <button
              key={mood.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={disabled}
              onClick={() => onChange(mood.id)}
              className="relative flex flex-col items-center justify-center gap-1 rounded-sm border-[1.5px] px-2 py-2.5 text-xs font-medium cursor-pointer transition-transform hover:-translate-y-0.5 disabled:opacity-55 disabled:cursor-not-allowed"
              style={{
                borderColor: 'var(--border-ink)',
                backgroundColor: isSelected ? 'transparent' : 'var(--bg-alt)',
                color: isSelected ? 'var(--accent-ink)' : 'var(--ink)',
                boxShadow: isSelected ? '2px 2px 0 0 var(--shadow-color)' : 'none',
              }}
            >
              {isSelected && (
                <motion.span
                  layoutId="activeMoodPill"
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  aria-hidden="true"
                  className="absolute inset-0 rounded-[2px]"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
              <span
                className="relative z-10 text-lg leading-none"
                aria-hidden="true"
              >
                {mood.emoji}
              </span>
              <span className="relative z-10 font-mono-meta text-[11px] leading-none">
                {mood.label}
              </span>
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}

export interface ComposerCardProps {
  onEntryCreated?: (entry: JournalEntry) => void;
  className?: string;
}

/**
 * Unified journal composer supporting mood selection, optional title,
 * thoughts text, and optional voice memo recording.
 */
export function ComposerCard({
  onEntryCreated,
  className = '',
}: ComposerCardProps) {
  const { activeUserId, database, notifyEntriesChanged } = useAppSession();

  const [selectedMood, setSelectedMood] = useState<MoodId | null>(null);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [recordedAudio, setRecordedAudio] = useState<RecordedAudio | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasContent = text.trim().length > 0 || recordedAudio !== null;
  const canSave = selectedMood !== null && hasContent && !isSaving;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || selectedMood === null) {
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      const created = await createEntry(
        {
          userId: activeUserId,
          title,
          mood: selectedMood,
          text,
          audio: recordedAudio,
        },
        database,
      );

      await notifyEntriesChanged();

      setSelectedMood(null);
      setTitle('');
      setText('');
      setRecordedAudio(null);
      onEntryCreated?.(created);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not save your entry. Please try again.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section
      aria-labelledby="composer-heading"
      className={`print-card rounded-sm p-5 sm:p-6 ${className}`}
    >
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2">
          <PenLine className="w-4 h-4 shrink-0" aria-hidden="true" />
          <h2 id="composer-heading" className="font-display text-2xl sm:text-3xl leading-none">
            New Entry
          </h2>
        </div>
        <span
          className="font-mono-meta text-[11px] uppercase tracking-wider"
          style={{ color: 'var(--ink-muted)' }}
        >
          Text, Voice, or Both
        </span>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div>
          <span
            className="block font-mono-meta text-xs uppercase tracking-wider mb-2"
            style={{ color: 'var(--ink-muted)' }}
          >
            Current Mood
          </span>
          <MoodSelector
            value={selectedMood}
            onChange={setSelectedMood}
            layoutGroupId="composer-mood"
            ariaLabel="Select mood"
            disabled={isSaving}
          />
        </div>

        <div>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={isSaving}
            aria-label="Entry title"
            placeholder="Entry title (optional)"
            className="print-title-input py-2 text-2xl sm:text-3xl placeholder:opacity-50"
          />
        </div>

        <div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={isSaving}
            rows={4}
            aria-label="Entry thoughts"
            placeholder="What's on your mind today?"
            className="print-input rounded-sm px-3.5 py-3 text-sm sm:text-base leading-relaxed resize-y placeholder:opacity-55"
          />
        </div>

        <div className="space-y-2">
          <div
            className="flex items-center gap-1.5 font-mono-meta text-xs uppercase tracking-wider"
            style={{ color: 'var(--ink-muted)' }}
          >
            <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Voice Memo (Optional)</span>
          </div>
          <VoiceRecorderStrip
            initialAudio={recordedAudio}
            onChange={setRecordedAudio}
            disabled={isSaving}
          />
        </div>

        {error && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-sm border px-3 py-2 text-xs"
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

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span
            className="font-mono-meta text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {selectedMood === null
              ? 'Choose a mood to continue'
              : !hasContent
                ? 'Add thoughts or a voice memo'
                : 'Ready to archive'}
          </span>

          <button
            type="submit"
            disabled={!canSave}
            className="print-btn print-btn-accent px-5 py-2.5 rounded-sm text-sm sm:text-base"
          >
            <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{isSaving ? 'Saving...' : 'Save Entry'}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
