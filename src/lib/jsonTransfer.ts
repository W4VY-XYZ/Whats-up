import type { JournalEntry, MoodId } from '../types/journal';
import { MOOD_MAP } from './moods';

export type ImportedEntryDraft = Pick<
  JournalEntry,
  'title' | 'mood' | 'text' | 'createdAt' | 'updatedAt'
> & {
  legacyAudioDataUrl?: string;
};

export interface ImportParseResult {
  entries: ImportedEntryDraft[];
  skippedCount: number;
}

interface ExportedEntryRecord {
  id: string;
  title: string;
  mood: MoodId;
  text: string;
  hasAudio: boolean;
  audioMime: string | null;
  audioDurationSec: number | null;
  createdAt: string;
  updatedAt: string;
}

const AUDIO_DATA_URL_PATTERN =
  /^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+=[^,;]+)*(?:;base64)?,/i;

function normalizeMood(rawMood: unknown): MoodId | null {
  if (typeof rawMood !== 'string') {
    return null;
  }
  const normalized = rawMood.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(MOOD_MAP, normalized)) {
    return normalized as MoodId;
  }
  return null;
}

function parseTimestamp(rawValue: unknown, fallbackIso: string): string {
  if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
    return fallbackIso;
  }
  const parsed = Date.parse(rawValue);
  if (Number.isNaN(parsed)) {
    return fallbackIso;
  }
  return new Date(parsed).toISOString();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Export active journal entries as formatted JSON, excluding raw binary blobs and local sync keys.
 */
export function exportEntriesToJson(entries: JournalEntry[]): string {
  const portable: ExportedEntryRecord[] = entries
    .filter((entry) => entry.deletedAt === null)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      mood: entry.mood,
      text: entry.text,
      hasAudio: entry.hasAudio,
      audioMime: entry.audioMime,
      audioDurationSec: entry.audioDurationSec,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    }));

  return JSON.stringify(portable, null, 2);
}

/**
 * Parse and validate a v2 or legacy (`wetin_dey_sup_gist.json`) backup JSON string.
 * Rejects malformed JSON or non-array payloads with a descriptive Error,
 * and skips invalid individual records without throwing.
 */
export function parseImportedEntries(jsonText: string): ImportParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON: unable to parse backup file.');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('Invalid backup format: expected a JSON array of journal entries.');
  }

  const entries: ImportedEntryDraft[] = [];
  let skippedCount = 0;
  const fallbackNow = new Date().toISOString();

  for (const item of parsed) {
    if (!isPlainRecord(item)) {
      skippedCount += 1;
      continue;
    }

    const mood = normalizeMood(item.mood);
    if (!mood) {
      skippedCount += 1;
      continue;
    }

    if (
      item.title !== undefined &&
      item.title !== null &&
      typeof item.title !== 'string'
    ) {
      skippedCount += 1;
      continue;
    }

    if (
      item.text !== undefined &&
      item.text !== null &&
      typeof item.text !== 'string'
    ) {
      skippedCount += 1;
      continue;
    }

    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const text = typeof item.text === 'string' ? item.text.trim() : '';

    let legacyAudioDataUrl: string | undefined;
    if (item.type === 'voice') {
      if (typeof item.audioData === 'string') {
        const trimmedAudio = item.audioData.trim();
        if (AUDIO_DATA_URL_PATTERN.test(trimmedAudio)) {
          legacyAudioDataUrl = trimmedAudio;
        }
      }
    }

    if (title.length === 0 && text.length === 0 && !legacyAudioDataUrl) {
      skippedCount += 1;
      continue;
    }

    const createdAt = parseTimestamp(item.createdAt ?? item.date, fallbackNow);
    const updatedAt = parseTimestamp(item.updatedAt, createdAt);

    const draft: ImportedEntryDraft = {
      title,
      mood,
      text,
      createdAt,
      updatedAt,
    };

    if (legacyAudioDataUrl) {
      draft.legacyAudioDataUrl = legacyAudioDataUrl;
    }

    entries.push(draft);
  }

  return { entries, skippedCount };
}
