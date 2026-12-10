import type { AudioBlobRecord, JournalEntry, MoodId } from '../types/journal';
import { db, type WhatsUpDatabase } from './db';
import { MOOD_MAP } from './moods';

export interface EntryAudioInput {
  blob: Blob;
  mime: string;
  durationSec: number;
}

export interface CreateEntryInput {
  userId: string | null;
  title: string;
  mood: MoodId;
  text: string;
  audio?: EntryAudioInput | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface UpdateEntryPatch {
  title?: string;
  mood?: MoodId;
  text?: string;
  audio?: EntryAudioInput | null | 'keep';
}

function assertValidMood(mood: MoodId): void {
  if (!Object.prototype.hasOwnProperty.call(MOOD_MAP, mood)) {
    throw new Error(`Invalid mood: ${String(mood)}`);
  }
}

function nextMonotonicIso(previousIso?: string): string {
  const nowMs = Date.now();
  if (!previousIso) {
    return new Date(nowMs).toISOString();
  }
  const prevMs = Date.parse(previousIso);
  const nextMs = Number.isFinite(prevMs) ? Math.max(nowMs, prevMs + 1) : nowMs;
  return new Date(nextMs).toISOString();
}

/**
 * Create a new journal entry and optionally store its local audio blob atomically.
 */
export async function createEntry(
  input: CreateEntryInput,
  database: WhatsUpDatabase = db,
): Promise<JournalEntry> {
  assertValidMood(input.mood);

  const nowIso = nextMonotonicIso();
  const createdAt = input.createdAt ?? nowIso;
  const updatedAt = input.updatedAt ?? createdAt;
  const id = crypto.randomUUID();
  const audio = input.audio ?? null;
  const audioLocalKey = audio ? crypto.randomUUID() : null;

  const entry: JournalEntry = {
    id,
    userId: input.userId,
    title: input.title.trim(),
    mood: input.mood,
    text: input.text.trim(),
    hasAudio: Boolean(audio),
    audioLocalKey,
    audioStoragePath: null,
    audioMime: audio ? audio.mime : null,
    audioDurationSec: audio ? audio.durationSec : null,
    createdAt,
    updatedAt,
    deletedAt: null,
    syncStatus: input.userId === null ? 'local_only' : 'pending_upsert',
    syncError: null,
  };

  await database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    async () => {
      if (audio && audioLocalKey) {
        const blobRecord: AudioBlobRecord = {
          key: audioLocalKey,
          blob: audio.blob,
          mime: audio.mime,
          durationSec: audio.durationSec,
          updatedAt,
        };
        await database.audioBlobs.put(blobRecord);
      }
      await database.entries.put(entry);
    },
  );

  return entry;
}

/**
 * Update an entry's metadata, text, or audio attachment, atomically cleaning up replaced/removed audioBlobs.
 */
export async function updateEntry(
  id: string,
  patch: UpdateEntryPatch,
  database: WhatsUpDatabase = db,
): Promise<JournalEntry> {
  if (patch.mood !== undefined) {
    assertValidMood(patch.mood);
  }

  return database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    async () => {
      const existing = await database.entries.get(id);
      if (!existing || existing.deletedAt !== null) {
        throw new Error(`Journal entry not found: ${id}`);
      }

      const nowIso = nextMonotonicIso(existing.updatedAt);
      let hasAudio = existing.hasAudio;
      let audioLocalKey = existing.audioLocalKey;
      let audioMime = existing.audioMime;
      let audioDurationSec = existing.audioDurationSec;
      const audioStoragePath = existing.audioStoragePath;

      if (patch.audio === null) {
        if (existing.audioLocalKey) {
          await database.audioBlobs.delete(existing.audioLocalKey);
        }
        hasAudio = false;
        audioLocalKey = null;
        audioMime = null;
        audioDurationSec = null;
      } else if (patch.audio !== undefined && patch.audio !== 'keep') {
        if (existing.audioLocalKey) {
          await database.audioBlobs.delete(existing.audioLocalKey);
        }
        const nextBlobKey = crypto.randomUUID();
        const blobRecord: AudioBlobRecord = {
          key: nextBlobKey,
          blob: patch.audio.blob,
          mime: patch.audio.mime,
          durationSec: patch.audio.durationSec,
          updatedAt: nowIso,
        };
        await database.audioBlobs.put(blobRecord);
        hasAudio = true;
        audioLocalKey = nextBlobKey;
        audioMime = patch.audio.mime;
        audioDurationSec = patch.audio.durationSec;
      }

      const updated: JournalEntry = {
        ...existing,
        title: patch.title !== undefined ? patch.title.trim() : existing.title,
        mood: patch.mood !== undefined ? patch.mood : existing.mood,
        text: patch.text !== undefined ? patch.text.trim() : existing.text,
        hasAudio,
        audioLocalKey,
        audioStoragePath,
        audioMime,
        audioDurationSec,
        updatedAt: nowIso,
        syncStatus: existing.userId === null ? 'local_only' : 'pending_upsert',
        syncError: null,
      };

      await database.entries.put(updated);
      return updated;
    },
  );
}

/**
 * Delete an entry: purge immediately if local-only, or tombstone with `pending_delete` for cloud sync.
 * Removes any associated local `audioBlobs` record atomically.
 */
export async function softDeleteEntry(
  id: string,
  database: WhatsUpDatabase = db,
): Promise<void> {
  await database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    async () => {
      const existing = await database.entries.get(id);
      if (!existing) {
        return;
      }

      if (existing.audioLocalKey) {
        await database.audioBlobs.delete(existing.audioLocalKey);
      }

      if (existing.userId === null || existing.syncStatus === 'local_only') {
        await database.entries.delete(id);
        return;
      }

      const nowIso = nextMonotonicIso(existing.updatedAt);
      const tombstoned: JournalEntry = {
        ...existing,
        hasAudio: false,
        audioLocalKey: null,
        audioMime: null,
        audioDurationSec: null,
        deletedAt: nowIso,
        updatedAt: nowIso,
        syncStatus: 'pending_delete',
        syncError: null,
      };
      await database.entries.put(tombstoned);
    },
  );
}

/**
 * List all active (non-deleted) entries for a workspace (`userId` or `null` for Device-Only),
 * ordered newest-created first.
 */
export async function listActiveEntries(
  userId: string | null,
  database: WhatsUpDatabase = db,
): Promise<JournalEntry[]> {
  const all = await database.entries.toArray();
  return all
    .filter((entry) => entry.userId === userId && entry.deletedAt === null)
    .sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
}

/**
 * Filter entries by mood and case-insensitive substring match against title or text.
 */
export function filterEntries(
  entries: JournalEntry[],
  opts: { mood: MoodId | 'all'; search: string },
): JournalEntry[] {
  const query = opts.search.trim().toLowerCase();

  return entries.filter((entry) => {
    if (opts.mood !== 'all' && entry.mood !== opts.mood) {
      return false;
    }
    if (query.length === 0) {
      return true;
    }
    return (
      entry.title.toLowerCase().includes(query) ||
      entry.text.toLowerCase().includes(query)
    );
  });
}

/**
 * Fetch a cached audio blob record by its local key.
 */
export async function getAudioBlob(
  key: string,
  database: WhatsUpDatabase = db,
): Promise<AudioBlobRecord | undefined> {
  return database.audioBlobs.get(key);
}

/**
 * Re-assign all active Device-Only (`userId === null`) entries to a signed-in user
 * and queue them for cloud upload (`pending_upsert`).
 */
export async function adoptDeviceEntriesForUser(
  userId: string,
  database: WhatsUpDatabase = db,
): Promise<number> {
  const trimmedUserId = userId.trim();
  if (!trimmedUserId) {
    throw new Error('Cannot adopt device entries without a valid userId.');
  }

  return database.transaction('rw', database.entries, async () => {
    const all = await database.entries.toArray();
    const deviceEntries = all.filter(
      (entry) => entry.userId === null && entry.deletedAt === null,
    );

    if (deviceEntries.length === 0) {
      return 0;
    }

    const updated = deviceEntries.map((entry) => ({
      ...entry,
      userId: trimmedUserId,
      syncStatus: 'pending_upsert' as const,
      syncError: null,
      updatedAt: nextMonotonicIso(entry.updatedAt),
    }));

    await database.entries.bulkPut(updated);
    return updated.length;
  });
}

/**
 * Remove all cached entries and local audio blobs belonging to a specific cloud user.
 * Leaves Device-Only (`userId === null`) entries and `deviceSettings` untouched.
 */
export async function clearUserCloudCache(
  userId: string,
  database: WhatsUpDatabase = db,
): Promise<void> {
  await database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    async () => {
      const all = await database.entries.toArray();
      const userEntries = all.filter((entry) => entry.userId === userId);
      if (userEntries.length === 0) {
        return;
      }

      const blobKeys = userEntries
        .map((entry) => entry.audioLocalKey)
        .filter((key): key is string => typeof key === 'string' && key.length > 0);
      const entryIds = userEntries.map((entry) => entry.id);

      if (blobKeys.length > 0) {
        await database.audioBlobs.bulkDelete(blobKeys);
      }
      await database.entries.bulkDelete(entryIds);
    },
  );
}

/**
 * Wipe all local entries, cached audio blobs, and device settings from IndexedDB.
 */
export async function clearAllDeviceData(
  database: WhatsUpDatabase = db,
): Promise<void> {
  await database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    database.deviceSettings,
    async () => {
      await database.entries.clear();
      await database.audioBlobs.clear();
      await database.deviceSettings.clear();
    },
  );
}
