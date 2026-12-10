import { AlertCircle, Mic, Pencil, Save, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { useAppSession } from '../context/AppSessionContext';
import type { RecordedAudio } from '../hooks/useVoiceRecorder';
import {
  getAudioBlob,
  softDeleteEntry,
  updateEntry,
} from '../lib/entriesRepository';
import type { JournalEntry, MoodId } from '../types/journal';
import { AudioWaveformPlayer } from './AudioWaveformPlayer';
import { MoodSelector } from './ComposerCard';
import { formatEntryTimestamp, MoodBadge } from './EntryCard';
import { VoiceRecorderStrip } from './VoiceRecorderStrip';

export interface EntryModalProps {
  entry: JournalEntry | null;
  onClose: () => void;
  onUpdated?: (entry: JournalEntry) => void;
  onDeleted?: (id: string) => void;
}

type AudioEditState =
  | { type: 'keep' }
  | { type: 'remove' }
  | { type: 'replace'; audio: RecordedAudio };

/**
 * Reader & Editor modal for inspecting full entry text, playing attached audio,
 * updating metadata/text/voice recordings, and deleting entries.
 */
export function EntryModal({
  entry,
  onClose,
  onUpdated,
  onDeleted,
}: EntryModalProps) {
  const { database, notifyEntriesChanged } = useAppSession();

  const [displayEntry, setDisplayEntry] = useState<JournalEntry | null>(entry);
  const [mode, setMode] = useState<'read' | 'edit'>('read');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [editTitle, setEditTitle] = useState('');
  const [editMood, setEditMood] = useState<MoodId>('happy');
  const [editText, setEditText] = useState('');
  const [existingAudio, setExistingAudio] = useState<RecordedAudio | null>(null);
  const [audioLoaded, setAudioLoaded] = useState(false);
  const [audioEditState, setAudioEditState] = useState<AudioEditState>({
    type: 'keep',
  });
  const [showRemoteReplaceRecorder, setShowRemoteReplaceRecorder] =
    useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayEntry(entry);
    setMode('read');
    setConfirmDelete(false);
    setIsSubmitting(false);
    setError(null);
    setAudioEditState({ type: 'keep' });
    setExistingAudio(null);
    setAudioLoaded(false);
    setShowRemoteReplaceRecorder(false);
  }, [entry?.id]);

  useEffect(() => {
    if (entry) {
      setDisplayEntry(entry);
    }
  }, [entry]);

  useEffect(() => {
    if (!displayEntry) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [displayEntry, isSubmitting, onClose]);

  const editEntryId = displayEntry?.id ?? null;
  const editHasAudio = Boolean(displayEntry?.hasAudio);
  const editAudioLocalKey = displayEntry?.audioLocalKey ?? null;

  useEffect(() => {
    if (mode !== 'edit' || !editEntryId) {
      return;
    }

    let cancelled = false;
    setError(null);

    if (!editHasAudio || !editAudioLocalKey) {
      setExistingAudio(null);
      setAudioLoaded(true);
      return;
    }

    setAudioLoaded(false);
    void getAudioBlob(editAudioLocalKey, database)
      .then((record) => {
        if (cancelled) {
          return;
        }
        if (record) {
          setExistingAudio({
            blob: record.blob,
            mime: record.mime,
            durationSec: record.durationSec,
          });
        } else {
          setExistingAudio(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setExistingAudio(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAudioLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [database, editAudioLocalKey, editEntryId, editHasAudio, mode]);

  const enterEditMode = () => {
    if (!displayEntry) {
      return;
    }
    setEditTitle(displayEntry.title);
    setEditMood(displayEntry.mood);
    setEditText(displayEntry.text);
    setAudioEditState({ type: 'keep' });
    setExistingAudio(null);
    setAudioLoaded(!displayEntry.hasAudio || !displayEntry.audioLocalKey);
    setShowRemoteReplaceRecorder(false);
    setConfirmDelete(false);
    setError(null);
    setMode('edit');
  };

  const handleRecorderChange = (next: RecordedAudio | null) => {
    if (!displayEntry) {
      return;
    }
    if (next === null) {
      setAudioEditState(
        displayEntry.hasAudio ? { type: 'remove' } : { type: 'keep' },
      );
      return;
    }
    setAudioEditState({ type: 'replace', audio: next });
  };

  const willHaveAudio =
    audioEditState.type === 'replace'
      ? true
      : audioEditState.type === 'remove'
        ? false
        : Boolean(displayEntry?.hasAudio);

  const canSaveEdits =
    !isSubmitting && (editText.trim().length > 0 || willHaveAudio);

  const handleSaveChanges = async () => {
    if (!displayEntry || !canSaveEdits) {
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const audioPatch =
        audioEditState.type === 'keep'
          ? 'keep'
          : audioEditState.type === 'remove'
            ? null
            : audioEditState.audio;

      const updated = await updateEntry(
        displayEntry.id,
        {
          title: editTitle,
          mood: editMood,
          text: editText,
          audio: audioPatch,
        },
        database,
      );

      setDisplayEntry(updated);
      setMode('read');
      await notifyEntriesChanged();
      onUpdated?.(updated);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not save changes. Please try again.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!displayEntry || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const deletedId = displayEntry.id;
      await softDeleteEntry(deletedId, database);
      await notifyEntriesChanged();
      onDeleted?.(deletedId);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not delete this entry.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {displayEntry && (
        <motion.div
          key="entry-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={() => {
            if (!isSubmitting) {
              onClose();
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto"
          style={{ backgroundColor: 'var(--backdrop-color)' }}
        >
          <motion.div
            key={displayEntry.id}
            role="dialog"
            aria-modal="true"
            aria-labelledby="entry-modal-title"
            initial={{ opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => e.stopPropagation()}
            className="print-card w-full max-w-xl rounded-sm p-5 sm:p-6 my-auto"
          >
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <MoodBadge
                  mood={mode === 'edit' ? editMood : displayEntry.mood}
                />
                <div
                  className="font-mono-meta text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <time dateTime={displayEntry.createdAt}>
                    {formatEntryTimestamp(displayEntry.createdAt)}
                  </time>
                  {displayEntry.updatedAt !== displayEntry.createdAt && (
                    <span>
                      {' '}
                      · Edited {formatEntryTimestamp(displayEntry.updatedAt)}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                aria-label="Close entry"
                className="print-btn print-btn-surface p-1.5 rounded-sm shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {mode === 'read' ? (
              <div className="space-y-4">
                <h2
                  id="entry-modal-title"
                  className="font-display text-3xl sm:text-4xl leading-tight"
                  style={{
                    color: displayEntry.title.trim()
                      ? 'var(--ink)'
                      : 'var(--ink-muted)',
                  }}
                >
                  {displayEntry.title.trim() || 'Untitled Note'}
                </h2>

                {displayEntry.text.trim().length > 0 && (
                  <p className="text-sm sm:text-base leading-relaxed whitespace-pre-wrap">
                    {displayEntry.text}
                  </p>
                )}

                {displayEntry.hasAudio && (
                  <AudioWaveformPlayer entry={displayEntry} />
                )}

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

                <div
                  className="pt-3 border-t flex flex-wrap items-center justify-between gap-2.5"
                  style={{ borderColor: 'var(--border-ink)' }}
                >
                  {confirmDelete ? (
                    <div className="flex flex-wrap items-center gap-2 w-full justify-between">
                      <span
                        className="font-mono-meta text-xs font-medium"
                        style={{ color: 'var(--danger)' }}
                      >
                        Delete this entry permanently?
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => setConfirmDelete(false)}
                          className="print-btn print-btn-surface px-3 py-2 rounded-sm text-xs"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => void handleConfirmDelete()}
                          className="print-btn px-3.5 py-2 rounded-sm text-xs"
                          style={{
                            backgroundColor: 'var(--danger)',
                            color: '#FFFDF8',
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {isSubmitting ? 'Deleting...' : 'Confirm Delete'}
                          </span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => setConfirmDelete(true)}
                        className="print-btn print-btn-surface px-3.5 py-2 rounded-sm text-sm"
                        style={{ color: 'var(--danger)' }}
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                        <span>Delete</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={enterEditMode}
                        className="print-btn print-btn-accent px-4 py-2 rounded-sm text-sm"
                      >
                        <Pencil className="w-4 h-4" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <h2 id="entry-modal-title" className="sr-only">
                  Edit Entry
                </h2>

                <div>
                  <span
                    className="block font-mono-meta text-xs uppercase tracking-wider mb-2"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    Mood
                  </span>
                  <MoodSelector
                    value={editMood}
                    onChange={setEditMood}
                    layoutGroupId="entry-modal-mood"
                    ariaLabel="Edit mood"
                    disabled={isSubmitting}
                  />
                </div>

                <div>
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    disabled={isSubmitting}
                    aria-label="Edit entry title"
                    placeholder="Entry title (optional)"
                    className="print-title-input py-2 text-2xl sm:text-3xl placeholder:opacity-50"
                  />
                </div>

                <div>
                  <textarea
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    disabled={isSubmitting}
                    rows={5}
                    aria-label="Edit entry thoughts"
                    placeholder="Write your thoughts..."
                    className="print-input rounded-sm px-3.5 py-3 text-sm sm:text-base leading-relaxed resize-y"
                  />
                </div>

                <div className="space-y-2">
                  <div
                    className="flex items-center gap-1.5 font-mono-meta text-xs uppercase tracking-wider"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Voice Memo</span>
                  </div>

                  {displayEntry.hasAudio &&
                  !displayEntry.audioLocalKey &&
                  audioEditState.type === 'keep' &&
                  !showRemoteReplaceRecorder ? (
                    <div className="space-y-2">
                      <AudioWaveformPlayer entry={displayEntry} />
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => setShowRemoteReplaceRecorder(true)}
                          className="print-btn print-btn-surface px-3 py-2 rounded-sm text-xs"
                        >
                          <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Replace Recording</span>
                        </button>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => setAudioEditState({ type: 'remove' })}
                          className="print-btn print-btn-surface px-3 py-2 rounded-sm text-xs"
                          style={{ color: 'var(--danger)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Remove Audio</span>
                        </button>
                      </div>
                    </div>
                  ) : !displayEntry.hasAudio ||
                    audioLoaded ||
                    showRemoteReplaceRecorder ||
                    audioEditState.type !== 'keep' ? (
                    <VoiceRecorderStrip
                      initialAudio={
                        audioEditState.type === 'replace'
                          ? audioEditState.audio
                          : audioEditState.type === 'remove'
                            ? null
                            : existingAudio
                      }
                      onChange={handleRecorderChange}
                      disabled={isSubmitting}
                    />
                  ) : (
                    <p
                      className="font-mono-meta text-xs py-2"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      Loading voice memo...
                    </p>
                  )}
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

                <div
                  className="pt-3 border-t flex flex-wrap items-center justify-end gap-2.5"
                  style={{ borderColor: 'var(--border-ink)' }}
                >
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setMode('read');
                      setError(null);
                    }}
                    className="print-btn print-btn-surface px-4 py-2 rounded-sm text-sm"
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    disabled={!canSaveEdits}
                    onClick={() => void handleSaveChanges()}
                    className="print-btn print-btn-accent px-4 py-2 rounded-sm text-sm"
                  >
                    <Save className="w-4 h-4" aria-hidden="true" />
                    <span>{isSubmitting ? 'Saving...' : 'Save Changes'}</span>
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
