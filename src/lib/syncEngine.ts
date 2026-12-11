import type { SupabaseClient } from '@supabase/supabase-js';
import type { AudioBlobRecord, JournalEntry, MoodId } from '../types/journal';
import { db, type WhatsUpDatabase } from './db';
import { clearUserCloudCache } from './entriesRepository';
import { getDeviceSettings, updateDeviceSettings } from './settingsRepository';

const VOICE_NOTES_BUCKET = 'voice-notes';
const STORAGE_LIST_PAGE_SIZE = 100;
const PULL_PAGE_SIZE = 1000;

class SyncAbortedError extends Error {
  constructor() {
    super('Sync aborted.');
    this.name = 'SyncAbortedError';
  }
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  errors: string[];
}

interface RemoteJournalRow {
  id: string;
  user_id: string;
  title: string;
  mood: MoodId;
  text: string;
  audio_path: string | null;
  audio_mime: string | null;
  audio_duration_sec: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

const syncLocks = new WeakMap<WhatsUpDatabase, Map<string, Promise<void>>>();

function withSyncLock<T>(
  database: WhatsUpDatabase,
  userId: string,
  task: () => Promise<T>,
): Promise<T> {
  let dbLocks = syncLocks.get(database);
  if (!dbLocks) {
    dbLocks = new Map<string, Promise<void>>();
    syncLocks.set(database, dbLocks);
  }

  const previous = dbLocks.get(userId) ?? Promise.resolve();
  const resultPromise = previous.catch(() => undefined).then(task);
  const nextTail = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  dbLocks.set(userId, nextTail);

  return resultPromise;
}

function extensionForMime(mime: string | null): string {
  const normalized = (mime ?? '').toLowerCase();
  if (normalized.startsWith('audio/mp4')) {
    return 'mp4';
  }
  if (normalized.startsWith('audio/webm')) {
    return 'webm';
  }
  if (normalized.startsWith('audio/ogg')) {
    return 'ogg';
  }
  if (normalized.startsWith('audio/wav')) {
    return 'wav';
  }
  return 'mp3';
}

function toIntegerDuration(durationSec: number | null): number | null {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec)) {
    return null;
  }
  return Math.max(0, Math.round(durationSec));
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) {
    return Number.NaN;
  }
  return Date.parse(iso);
}

function normalizeIsoTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : iso;
}

async function removeStorageObjects(
  supabase: SupabaseClient,
  paths: string[],
): Promise<void> {
  for (let i = 0; i < paths.length; i += STORAGE_LIST_PAGE_SIZE) {
    const batch = paths.slice(i, i + STORAGE_LIST_PAGE_SIZE);
    const { error } = await supabase.storage.from(VOICE_NOTES_BUCKET).remove(batch);
    if (error) {
      throw new Error(error.message);
    }
  }
}

async function markEntrySyncError(
  database: WhatsUpDatabase,
  entry: JournalEntry,
  message: string,
): Promise<void> {
  await database.transaction('rw', database.entries, async () => {
    const latest = await database.entries.get(entry.id);
    if (!latest || latest.updatedAt !== entry.updatedAt) {
      return;
    }
    await database.entries.update(entry.id, {
      syncStatus: 'error',
      syncError: message,
    });
  });
}

async function pushPendingUpsert(params: {
  entry: JournalEntry;
  userId: string;
  supabase: SupabaseClient;
  database: WhatsUpDatabase;
  signal?: AbortSignal;
}): Promise<boolean> {
  const { entry, userId, supabase, database, signal } = params;
  let nextStoragePath = entry.audioStoragePath;
  let nextUploadedAudioKey = entry.uploadedAudioKey ?? null;
  let staleStoragePathToRemove: string | null = null;

  if (entry.hasAudio) {
    const blobRecord = entry.audioLocalKey
      ? await database.audioBlobs.get(entry.audioLocalKey)
      : undefined;

    const needsUpload =
      Boolean(blobRecord) &&
      (!entry.audioStoragePath || entry.audioLocalKey !== entry.uploadedAudioKey);

    if (!blobRecord && !entry.audioStoragePath) {
      throw new Error(`Missing local audio blob for entry ${entry.id}.`);
    }

    if (blobRecord && needsUpload) {
      const mime = entry.audioMime ?? blobRecord.mime ?? 'audio/mpeg';
      const targetPath = `${userId}/${entry.id}.${extensionForMime(mime)}`;
      const { error: uploadError } = await supabase.storage
        .from(VOICE_NOTES_BUCKET)
        .upload(targetPath, blobRecord.blob, {
          contentType: mime,
          upsert: true,
        });
      if (uploadError) {
        throw new Error(uploadError.message);
      }

      let shouldAbortStaleUpsert = false;
      await database.transaction('rw', database.entries, async () => {
        const latest = await database.entries.get(entry.id);
        if (
          latest &&
          latest.deletedAt === null &&
          latest.hasAudio &&
          latest.audioLocalKey === blobRecord.key
        ) {
          await database.entries.update(entry.id, {
            audioStoragePath: targetPath,
            uploadedAudioKey: blobRecord.key,
          });
        } else {
          shouldAbortStaleUpsert = true;
        }
      });

      if (shouldAbortStaleUpsert) {
        await removeStorageObjects(supabase, [targetPath]);
        return false;
      }

      if (entry.audioStoragePath && entry.audioStoragePath !== targetPath) {
        staleStoragePathToRemove = entry.audioStoragePath;
      }
      nextStoragePath = targetPath;
      nextUploadedAudioKey = blobRecord.key;
    }
  } else if (entry.audioStoragePath) {
    await removeStorageObjects(supabase, [entry.audioStoragePath]);
    nextStoragePath = null;
    nextUploadedAudioKey = null;
  } else {
    nextUploadedAudioKey = null;
  }

  if (signal?.aborted) {
    return false;
  }

  const row: RemoteJournalRow = {
    id: entry.id,
    user_id: userId,
    title: entry.title,
    mood: entry.mood,
    text: entry.text,
    audio_path: entry.hasAudio ? nextStoragePath : null,
    audio_mime: entry.hasAudio ? entry.audioMime : null,
    audio_duration_sec: entry.hasAudio
      ? toIntegerDuration(entry.audioDurationSec)
      : null,
    created_at: entry.createdAt,
    updated_at: entry.updatedAt,
    deleted_at: entry.deletedAt,
  };

  const { error: upsertError } = await supabase
    .from('journal_entries')
    .upsert(row, { onConflict: 'id' });
  if (upsertError) {
    throw new Error(upsertError.message);
  }

  if (staleStoragePathToRemove) {
    await removeStorageObjects(supabase, [staleStoragePathToRemove]);
  }

  await database.transaction('rw', database.entries, async () => {
    const latest = await database.entries.get(entry.id);
    if (
      !latest ||
      latest.updatedAt !== entry.updatedAt ||
      latest.syncStatus !== entry.syncStatus
    ) {
      return;
    }
    await database.entries.update(entry.id, {
      audioStoragePath: row.audio_path,
      uploadedAudioKey: entry.hasAudio ? nextUploadedAudioKey : null,
      syncStatus: 'synced',
      syncError: null,
    });
  });

  return true;
}

async function pushPendingDelete(params: {
  entry: JournalEntry;
  userId: string;
  supabase: SupabaseClient;
  database: WhatsUpDatabase;
}): Promise<boolean> {
  const { entry, userId, supabase, database } = params;

  if (entry.audioStoragePath) {
    await removeStorageObjects(supabase, [entry.audioStoragePath]);
  }

  const deletedAt = entry.deletedAt ?? entry.updatedAt;
  const { error: deleteError } = await supabase
    .from('journal_entries')
    .update({
      deleted_at: deletedAt,
      updated_at: entry.updatedAt,
      audio_path: null,
      audio_mime: null,
      audio_duration_sec: null,
    })
    .eq('id', entry.id)
    .eq('user_id', userId);

  if (deleteError) {
    throw new Error(deleteError.message);
  }

  await database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    async () => {
      const latest = await database.entries.get(entry.id);
      if (
        !latest ||
        latest.updatedAt !== entry.updatedAt ||
        latest.syncStatus !== entry.syncStatus
      ) {
        return;
      }
      if (latest.audioLocalKey) {
        await database.audioBlobs.delete(latest.audioLocalKey);
      }
      await database.entries.delete(entry.id);
    },
  );

  return true;
}

async function pullRemoteUpdates(params: {
  userId: string;
  since: string | undefined;
  supabase: SupabaseClient;
  database: WhatsUpDatabase;
  signal?: AbortSignal;
}): Promise<{ pulled: number; latestRemoteUpdatedAt: string | undefined }> {
  const { userId, since, supabase, database, signal } = params;
  const syncStartedAtMs = Date.now();

  const remoteRows: RemoteJournalRow[] = [];
  let offset = 0;

  while (true) {
    if (signal?.aborted) {
      return { pulled: 0, latestRemoteUpdatedAt: undefined };
    }

    let query = supabase
      .from('journal_entries')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + PULL_PAGE_SIZE - 1);

    if (since) {
      query = query.gt('updated_at', since);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(error.message);
    }
    if (signal?.aborted) {
      return { pulled: 0, latestRemoteUpdatedAt: undefined };
    }

    const page = (data ?? []) as RemoteJournalRow[];
    remoteRows.push(...page);

    if (page.length < PULL_PAGE_SIZE) {
      break;
    }
    offset += PULL_PAGE_SIZE;
  }

  if (signal?.aborted) {
    return { pulled: 0, latestRemoteUpdatedAt: undefined };
  }

  let pulled = 0;
  let latestRemoteUpdatedAt = since ? normalizeIsoTimestamp(since) : undefined;
  let latestRemoteUpdatedMs = parseTimestampMs(since);

  await database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    async () => {
      if (signal?.aborted) {
        throw new SyncAbortedError();
      }
      for (const remote of remoteRows) {
        if (signal?.aborted) {
          throw new SyncAbortedError();
        }
        const remoteUpdatedMs = parseTimestampMs(remote.updated_at);
        const normalizedRemoteUpdatedAt = normalizeIsoTimestamp(remote.updated_at);

        if (
          Number.isFinite(remoteUpdatedMs) &&
          (!Number.isFinite(latestRemoteUpdatedMs) ||
            remoteUpdatedMs > latestRemoteUpdatedMs)
        ) {
          latestRemoteUpdatedMs = remoteUpdatedMs;
          latestRemoteUpdatedAt = normalizedRemoteUpdatedAt;
        }

        const local = await database.entries.get(remote.id);
        if (signal?.aborted) {
          throw new SyncAbortedError();
        }
        const localUpdatedMs = parseTimestampMs(local?.updatedAt);

        // Never overwrite an entry that has unsynced local changes or was edited while pull was in flight.
        if (
          local &&
          (localUpdatedMs > syncStartedAtMs || local.syncStatus !== 'synced')
        ) {
          continue;
        }

        if (remote.deleted_at !== null) {
          if (local && remoteUpdatedMs >= localUpdatedMs) {
            if (local.audioLocalKey) {
              await database.audioBlobs.delete(local.audioLocalKey);
            }
            await database.entries.delete(remote.id);
            pulled += 1;
          }
          continue;
        }

        if (local && localUpdatedMs >= remoteUpdatedMs) {
          continue;
        }

        const keepCachedAudioKey =
          local &&
          local.audioLocalKey &&
          remote.audio_path !== null &&
          local.audioStoragePath === remote.audio_path
            ? local.audioLocalKey
            : null;

        if (local?.audioLocalKey && !keepCachedAudioKey) {
          await database.audioBlobs.delete(local.audioLocalKey);
        }

        const merged: JournalEntry = {
          id: remote.id,
          userId: remote.user_id,
          title: remote.title ?? '',
          mood: remote.mood,
          text: remote.text ?? '',
          hasAudio: Boolean(remote.audio_path),
          audioLocalKey: keepCachedAudioKey,
          uploadedAudioKey: keepCachedAudioKey
            ? (local?.uploadedAudioKey ?? keepCachedAudioKey)
            : null,
          audioStoragePath: remote.audio_path ?? null,
          audioMime: remote.audio_mime ?? null,
          audioDurationSec: remote.audio_duration_sec ?? null,
          createdAt: normalizeIsoTimestamp(remote.created_at),
          updatedAt: normalizedRemoteUpdatedAt,
          deletedAt: null,
          syncStatus: 'synced',
          syncError: null,
        };

        await database.entries.put(merged);
        pulled += 1;
      }
    },
  );

  return { pulled, latestRemoteUpdatedAt };
}

/**
 * Push local pending mutations and pull remote changes for a signed-in user.
 * Serialized per (database, userId) so concurrent calls queue cleanly without clobbering mid-sync edits.
 */
export function runSync(params: {
  userId: string;
  supabase: SupabaseClient;
  database?: WhatsUpDatabase;
  signal?: AbortSignal;
}): Promise<SyncResult> {
  const database = params.database ?? db;
  const userId = params.userId.trim();
  if (!userId) {
    return Promise.resolve({
      pushed: 0,
      pulled: 0,
      errors: ['Cannot sync without a valid userId.'],
    });
  }

  return withSyncLock(database, userId, async () => {
    if (params.signal?.aborted) {
      return { pushed: 0, pulled: 0, errors: [] };
    }

    const errors: string[] = [];
    let pushed = 0;
    let pulled = 0;

    const settings = await getDeviceSettings(database);
    const lastSyncedAt = settings.lastSyncedAt[userId];

    const allEntries = await database.entries.toArray();
    const pendingEntries = allEntries
      .filter(
        (entry) =>
          entry.userId === userId &&
          (entry.syncStatus === 'pending_upsert' ||
            entry.syncStatus === 'pending_delete' ||
            entry.syncStatus === 'error'),
      )
      .sort(
        (a, b) =>
          parseTimestampMs(a.updatedAt) - parseTimestampMs(b.updatedAt) ||
          a.updatedAt.localeCompare(b.updatedAt),
      );

    for (const entry of pendingEntries) {
      if (params.signal?.aborted) {
        return { pushed, pulled: 0, errors };
      }
      const isDelete =
        entry.syncStatus === 'pending_delete' || entry.deletedAt !== null;

      try {
        const ok = isDelete
          ? await pushPendingDelete({
              entry,
              userId,
              supabase: params.supabase,
              database,
            })
          : await pushPendingUpsert({
              entry,
              userId,
              supabase: params.supabase,
              database,
              signal: params.signal,
            });
        if (ok) {
          pushed += 1;
        }
      } catch (err) {
        const message = formatError(err);
        errors.push(message);
        await markEntrySyncError(database, entry, message);
      }
    }

    if (params.signal?.aborted) {
      return { pushed, pulled: 0, errors };
    }

    try {
      const pullResult = await pullRemoteUpdates({
        userId,
        since: lastSyncedAt,
        supabase: params.supabase,
        database,
        signal: params.signal,
      });
      if (params.signal?.aborted) {
        return { pushed, pulled: 0, errors };
      }
      pulled = pullResult.pulled;

      if (
        pullResult.latestRemoteUpdatedAt &&
        (!lastSyncedAt ||
          parseTimestampMs(pullResult.latestRemoteUpdatedAt) !==
            parseTimestampMs(lastSyncedAt))
      ) {
        const latestSettings = await getDeviceSettings(database);
        if (params.signal?.aborted) {
          return { pushed, pulled: 0, errors };
        }
        await updateDeviceSettings(
          {
            lastSyncedAt: {
              ...latestSettings.lastSyncedAt,
              [userId]: pullResult.latestRemoteUpdatedAt,
            },
          },
          database,
        );
      }
    } catch (err) {
      if (err instanceof SyncAbortedError || params.signal?.aborted) {
        return { pushed, pulled: 0, errors };
      }
      errors.push(formatError(err));
    }

    return { pushed, pulled, errors };
  });
}

/**
 * Download a remote voice recording from Supabase Storage (or return the cached IndexedDB Blob),
 * persisting it in `audioBlobs` and linking `audioLocalKey` on the local entry.
 */
export async function downloadRemoteAudio(params: {
  audioPath: string;
  entryId: string;
  mime: string;
  durationSec: number | null;
  supabase: SupabaseClient;
  database?: WhatsUpDatabase;
}): Promise<Blob> {
  const database = params.database ?? db;
  const existingEntry = await database.entries.get(params.entryId);
  if (existingEntry?.audioLocalKey) {
    const cached = await database.audioBlobs.get(existingEntry.audioLocalKey);
    if (cached) {
      return cached.blob;
    }
  }

  const { data, error } = await params.supabase.storage
    .from(VOICE_NOTES_BUCKET)
    .download(params.audioPath);

  if (error || !data) {
    throw new Error(
      error?.message ?? `Failed to download voice note: ${params.audioPath}`,
    );
  }

  const resolvedMime = data.type || params.mime || 'audio/mpeg';
  const typedBlob = data.type
    ? data
    : new Blob([data], { type: resolvedMime });

  const blobKey = crypto.randomUUID();
  const record: AudioBlobRecord = {
    key: blobKey,
    blob: typedBlob,
    mime: resolvedMime,
    durationSec: params.durationSec ?? 0,
    updatedAt: new Date().toISOString(),
  };

  await database.transaction(
    'rw',
    database.entries,
    database.audioBlobs,
    async () => {
      const latestEntry = await database.entries.get(params.entryId);
      if (
        latestEntry &&
        latestEntry.deletedAt === null &&
        latestEntry.hasAudio &&
        !latestEntry.audioLocalKey &&
        latestEntry.audioStoragePath === params.audioPath
      ) {
        await database.audioBlobs.put(record);
        await database.entries.update(params.entryId, {
          audioLocalKey: blobKey,
          uploadedAudioKey: blobKey,
        });
      }
    },
  );

  return typedBlob;
}

/**
 * Permanently delete all remote voice-note Storage objects, all `journal_entries` rows,
 * and the local cloud cache for `userId`.
 */
export function deleteAllCloudData(params: {
  userId: string;
  supabase: SupabaseClient;
  database?: WhatsUpDatabase;
}): Promise<void> {
  const database = params.database ?? db;
  const userId = params.userId.trim();
  if (!userId) {
    return Promise.reject(
      new Error('Cannot delete cloud data without a valid userId.'),
    );
  }

  return withSyncLock(database, userId, async () => {
    const storagePaths = new Set<string>();

    const localEntries = await database.entries.toArray();
    for (const entry of localEntries) {
      if (entry.userId === userId && entry.audioStoragePath) {
        storagePaths.add(entry.audioStoragePath);
      }
    }

    let offset = 0;
    while (true) {
      const { data: files, error: listError } = await params.supabase.storage
        .from(VOICE_NOTES_BUCKET)
        .list(userId, { limit: STORAGE_LIST_PAGE_SIZE, offset });

      if (listError) {
        throw new Error(
          `Failed to list cloud voice notes: ${listError.message}`,
        );
      }

      if (!files || files.length === 0) {
        break;
      }

      for (const file of files) {
        if (file.name) {
          storagePaths.add(`${userId}/${file.name}`);
        }
      }

      if (files.length < STORAGE_LIST_PAGE_SIZE) {
        break;
      }
      offset += STORAGE_LIST_PAGE_SIZE;
    }

    if (storagePaths.size > 0) {
      await removeStorageObjects(params.supabase, Array.from(storagePaths));
    }

    const { error: deleteRowsError } = await params.supabase
      .from('journal_entries')
      .delete()
      .eq('user_id', userId);

    if (deleteRowsError) {
      throw new Error(
        `Failed to delete cloud journal entries: ${deleteRowsError.message}`,
      );
    }

    await clearUserCloudCache(userId, database);

    const settings = await getDeviceSettings(database);
    if (Object.prototype.hasOwnProperty.call(settings.lastSyncedAt, userId)) {
      const nextLastSyncedAt = { ...settings.lastSyncedAt };
      delete nextLastSyncedAt[userId];
      await updateDeviceSettings({ lastSyncedAt: nextLastSyncedAt }, database);
    }
  });
}
