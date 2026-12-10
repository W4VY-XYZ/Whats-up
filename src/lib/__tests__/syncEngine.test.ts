import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDatabase, type WhatsUpDatabase } from '../db';
import {
  createEntry,
  getAudioBlob,
  softDeleteEntry,
  updateEntry,
} from '../entriesRepository';
import { getDeviceSettings, updateDeviceSettings } from '../settingsRepository';
import { createClerkSupabaseClient } from '../supabaseClient';
import {
  deleteAllCloudData,
  downloadRemoteAudio,
  runSync,
} from '../syncEngine';

interface RemoteRow {
  id: string;
  user_id: string;
  title: string;
  mood: string;
  text: string;
  audio_path: string | null;
  audio_mime: string | null;
  audio_duration_sec: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface FakeSupabaseOptions {
  initialRows?: RemoteRow[];
  initialStorage?: Record<string, Blob>;
  onSelectRows?: () => Promise<void>;
  onUpsertRow?: (row: RemoteRow) => Promise<void>;
}

function createFakeSupabase(options: FakeSupabaseOptions = {}) {
  const rows = new Map<string, RemoteRow>(
    (options.initialRows ?? []).map((r) => [r.id, { ...r }]),
  );
  const storage = new Map<string, Blob>(Object.entries(options.initialStorage ?? {}));

  const uploadCalls: Array<{ path: string; blob: Blob; contentType?: string }> = [];
  const removeCalls: string[][] = [];
  const downloadCalls: string[] = [];
  const upsertCalls: RemoteRow[] = [];
  const updateCalls: Array<{ id: string; patch: Partial<RemoteRow> }> = [];
  const deleteCalls: string[] = [];

  const client = {
    from(table: string) {
      if (table !== 'journal_entries') {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        async upsert(row: RemoteRow) {
          if (options.onUpsertRow) {
            await options.onUpsertRow(row);
          }
          upsertCalls.push({ ...row });
          rows.set(row.id, { ...row });
          return { data: [row], error: null };
        },
        update(patch: Partial<RemoteRow>) {
          const filters: Record<string, string> = {};
          const builder = {
            eq(col: string, val: string) {
              filters[col] = val;
              return builder;
            },
            then<TResult1 = { data: null; error: null }>(
              onfulfilled?: (value: { data: null; error: null }) => TResult1 | PromiseLike<TResult1>,
            ) {
              const targetId = filters.id;
              if (targetId) {
                updateCalls.push({ id: targetId, patch: { ...patch } });
                const existing = rows.get(targetId);
                if (existing && (!filters.user_id || existing.user_id === filters.user_id)) {
                  rows.set(targetId, { ...existing, ...patch });
                }
              }
              return Promise.resolve({ data: null, error: null }).then(onfulfilled);
            },
          };
          return builder;
        },
        delete() {
          const filters: Record<string, string> = {};
          const builder = {
            eq(col: string, val: string) {
              filters[col] = val;
              return builder;
            },
            then<TResult1 = { data: null; error: null }>(
              onfulfilled?: (value: { data: null; error: null }) => TResult1 | PromiseLike<TResult1>,
            ) {
              if (filters.user_id) {
                deleteCalls.push(filters.user_id);
                for (const [id, row] of rows.entries()) {
                  if (row.user_id === filters.user_id) {
                    rows.delete(id);
                  }
                }
              }
              return Promise.resolve({ data: null, error: null }).then(onfulfilled);
            },
          };
          return builder;
        },
        select(_cols?: string) {
          const filters: { user_id?: string; gtUpdatedAt?: string } = {};
          const builder = {
            eq(col: string, val: string) {
              if (col === 'user_id') {
                filters.user_id = val;
              }
              return builder;
            },
            gt(col: string, val: string) {
              if (col === 'updated_at') {
                filters.gtUpdatedAt = val;
              }
              return builder;
            },
            order() {
              return builder;
            },
            async then<TResult1 = { data: RemoteRow[]; error: null }>(
              onfulfilled?: (value: { data: RemoteRow[]; error: null }) => TResult1 | PromiseLike<TResult1>,
            ) {
              if (options.onSelectRows) {
                await options.onSelectRows();
              }
              const gtMs = filters.gtUpdatedAt ? Date.parse(filters.gtUpdatedAt) : null;
              const matched = Array.from(rows.values())
                .filter((row) => (!filters.user_id || row.user_id === filters.user_id))
                .filter((row) => gtMs === null || Date.parse(row.updated_at) > gtMs)
                .map((row) => ({ ...row }));
              return Promise.resolve({ data: matched, error: null }).then(onfulfilled);
            },
          };
          return builder;
        },
      };
    },
    storage: {
      from(bucket: string) {
        if (bucket !== 'voice-notes') {
          throw new Error(`Unexpected bucket: ${bucket}`);
        }
        return {
          async upload(path: string, blob: Blob, opts?: { contentType?: string }) {
            uploadCalls.push({ path, blob, contentType: opts?.contentType });
            storage.set(path, blob);
            return { data: { path }, error: null };
          },
          async remove(paths: string[]) {
            removeCalls.push([...paths]);
            for (const p of paths) {
              storage.delete(p);
            }
            return { data: paths.map((name) => ({ name })), error: null };
          },
          async download(path: string) {
            downloadCalls.push(path);
            const blob = storage.get(path);
            if (!blob) {
              return { data: null, error: { message: 'Object not found' } };
            }
            return { data: blob, error: null };
          },
          async list(prefix: string, opts?: { limit?: number; offset?: number }) {
            const folderPrefix = `${prefix}/`;
            const matching = Array.from(storage.keys())
              .filter((k) => k.startsWith(folderPrefix))
              .map((k) => ({ name: k.slice(folderPrefix.length) }));
            const offset = opts?.offset ?? 0;
            const limit = opts?.limit ?? 100;
            return { data: matching.slice(offset, offset + limit), error: null };
          },
        };
      },
    },
  };

  return {
    supabase: client as unknown as SupabaseClient,
    rows,
    storage,
    uploadCalls,
    removeCalls,
    downloadCalls,
    upsertCalls,
    updateCalls,
    deleteCalls,
  };
}

describe('supabaseClient & syncEngine', () => {
  const databases: WhatsUpDatabase[] = [];

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-sync-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    databases.push(testDb);
    return testDb;
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    while (databases.length > 0) {
      const testDb = databases.pop();
      if (testDb) {
        await testDb.delete();
      }
    }
  });

  it('createClerkSupabaseClient throws descriptive error when Supabase env vars are missing and succeeds when set', () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', '');
    expect(() => createClerkSupabaseClient(async () => 'jwt-token')).toThrow(
      /VITE_SUPABASE_URL|VITE_SUPABASE_PUBLISHABLE_KEY/i,
    );

    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
    const client = createClerkSupabaseClient(async () => 'jwt-token');
    expect(client).toBeDefined();
    expect(typeof client.from).toBe('function');
  });

  it('pushes pending_upsert entry with local audio to Storage and Postgres (rounding float duration)', async () => {
    const testDb = makeTestDb();
    const fake = createFakeSupabase();
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' });

    const entry = await createEntry(
      {
        userId: 'user_1',
        title: 'Voice Note',
        mood: 'happy',
        text: 'Recorded outdoors',
        audio: { blob, mime: 'audio/mpeg', durationSec: 12.6 },
      },
      testDb,
    );

    const result = await runSync({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    expect(result).toEqual({ pushed: 1, pulled: 0, errors: [] });
    expect(fake.uploadCalls).toHaveLength(1);
    expect(fake.uploadCalls[0].path).toBe(`user_1/${entry.id}.mp3`);
    expect(fake.uploadCalls[0].contentType).toBe('audio/mpeg');

    const remoteRow = fake.rows.get(entry.id);
    expect(remoteRow).toBeDefined();
    expect(remoteRow?.audio_path).toBe(`user_1/${entry.id}.mp3`);
    expect(remoteRow?.audio_mime).toBe('audio/mpeg');
    expect(remoteRow?.audio_duration_sec).toBe(13);

    const updatedLocal = await testDb.entries.get(entry.id);
    expect(updatedLocal?.syncStatus).toBe('synced');
    expect(updatedLocal?.audioStoragePath).toBe(`user_1/${entry.id}.mp3`);
    expect(updatedLocal?.syncError).toBeNull();
  });

  it('deletes remote Storage file and clears audio_path when audio was removed from a synced entry', async () => {
    const testDb = makeTestDb();
    const oldBlob = new Blob([new Uint8Array([7, 8])], { type: 'audio/mpeg' });
    const entry = await createEntry(
      {
        userId: 'user_1',
        title: 'Had Voice',
        mood: 'chill',
        text: 'Before removal',
        audio: { blob: oldBlob, mime: 'audio/mpeg', durationSec: 4 },
      },
      testDb,
    );

    const storagePath = `user_1/${entry.id}.mp3`;
    await testDb.entries.update(entry.id, {
      syncStatus: 'synced',
      audioStoragePath: storagePath,
    });

    const fake = createFakeSupabase({
      initialStorage: { [storagePath]: oldBlob },
      initialRows: [
        {
          id: entry.id,
          user_id: 'user_1',
          title: entry.title,
          mood: entry.mood,
          text: entry.text,
          audio_path: storagePath,
          audio_mime: 'audio/mpeg',
          audio_duration_sec: 4,
          created_at: entry.createdAt,
          updated_at: entry.updatedAt,
          deleted_at: null,
        },
      ],
    });

    await updateEntry(entry.id, { audio: null }, testDb);

    const result = await runSync({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    expect(result.errors).toEqual([]);
    expect(result.pushed).toBe(1);
    expect(fake.removeCalls).toEqual([[storagePath]]);
    expect(fake.storage.has(storagePath)).toBe(false);
    expect(fake.rows.get(entry.id)?.audio_path).toBeNull();
    expect(fake.rows.get(entry.id)?.audio_mime).toBeNull();
    expect(fake.rows.get(entry.id)?.audio_duration_sec).toBeNull();

    const localAfter = await testDb.entries.get(entry.id);
    expect(localAfter?.syncStatus).toBe('synced');
    expect(localAfter?.audioStoragePath).toBeNull();
    expect(localAfter?.hasAudio).toBe(false);
  });

  it('pushes pending_delete by removing Storage object, updating remote deleted_at, and purging local row', async () => {
    const testDb = makeTestDb();
    const blob = new Blob([new Uint8Array([9])], { type: 'audio/mpeg' });
    const entry = await createEntry(
      {
        userId: 'user_1',
        title: 'To Delete',
        mood: 'sad',
        text: 'Goodbye',
        audio: { blob, mime: 'audio/mpeg', durationSec: 2 },
      },
      testDb,
    );
    const storagePath = `user_1/${entry.id}.mp3`;
    await testDb.entries.update(entry.id, {
      syncStatus: 'synced',
      audioStoragePath: storagePath,
    });

    const fake = createFakeSupabase({
      initialStorage: { [storagePath]: blob },
      initialRows: [
        {
          id: entry.id,
          user_id: 'user_1',
          title: entry.title,
          mood: entry.mood,
          text: entry.text,
          audio_path: storagePath,
          audio_mime: 'audio/mpeg',
          audio_duration_sec: 2,
          created_at: entry.createdAt,
          updated_at: entry.updatedAt,
          deleted_at: null,
        },
      ],
    });

    await softDeleteEntry(entry.id, testDb);

    const result = await runSync({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    expect(result.errors).toEqual([]);
    expect(result.pushed).toBe(1);
    expect(fake.removeCalls).toEqual([[storagePath]]);
    expect(fake.storage.has(storagePath)).toBe(false);
    expect(fake.rows.get(entry.id)?.deleted_at).toBeTruthy();
    expect(await testDb.entries.get(entry.id)).toBeUndefined();
  });

  it('pulls newer remote rows, removes remotely deleted entries, and ignores older remote rows for newer local pending_upsert', async () => {
    const testDb = makeTestDb();
    const syncedBlob = new Blob([new Uint8Array([5])], { type: 'audio/mpeg' });

    const localSynced = await createEntry(
      {
        userId: 'user_1',
        title: 'Old Synced',
        mood: 'tired',
        text: 'Will be deleted remotely',
        audio: { blob: syncedBlob, mime: 'audio/mpeg', durationSec: 1 },
      },
      testDb,
    );
    await testDb.entries.update(localSynced.id, {
      syncStatus: 'synced',
      audioStoragePath: `user_1/${localSynced.id}.mp3`,
      updatedAt: '2026-12-10T10:00:00.000Z',
    });

    const localPending = await createEntry(
      {
        userId: 'user_1',
        title: 'Local Newer Pending',
        mood: 'happy',
        text: 'Edited offline more recently',
      },
      testDb,
    );
    await testDb.entries.update(localPending.id, {
      updatedAt: '2026-12-10T12:00:00.000Z',
    });

    const remoteNewId = crypto.randomUUID();
    const fake = createFakeSupabase({
      initialRows: [
        {
          id: remoteNewId,
          user_id: 'user_1',
          title: 'From Phone',
          mood: 'chill',
          text: 'Created on another device',
          audio_path: `user_1/${remoteNewId}.mp3`,
          audio_mime: 'audio/mpeg',
          audio_duration_sec: 15,
          created_at: '2026-12-10T11:00:00.000Z',
          updated_at: '2026-12-10T11:00:00.000Z',
          deleted_at: null,
        },
        {
          id: localSynced.id,
          user_id: 'user_1',
          title: 'Old Synced',
          mood: 'tired',
          text: 'Will be deleted remotely',
          audio_path: null,
          audio_mime: null,
          audio_duration_sec: null,
          created_at: localSynced.createdAt,
          updated_at: '2026-12-10T11:30:00.000Z',
          deleted_at: '2026-12-10T11:30:00.000Z',
        },
        {
          id: localPending.id,
          user_id: 'user_1',
          title: 'Stale Remote Title',
          mood: 'sad',
          text: 'Older remote copy',
          audio_path: null,
          audio_mime: null,
          audio_duration_sec: null,
          created_at: localPending.createdAt,
          updated_at: '2026-12-10T09:00:00.000Z',
          deleted_at: null,
        },
      ],
    });

    // Simulate localPending failing push or being edited after push check:
    // Here push will upload localPending (at 12:00:00Z), overwriting the older remote copy (09:00:00Z).
    const result = await runSync({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    expect(result.errors).toEqual([]);
    expect(result.pushed).toBe(1);
    expect(result.pulled).toBe(2);

    const pulledNew = await testDb.entries.get(remoteNewId);
    expect(pulledNew).toBeDefined();
    expect(pulledNew?.title).toBe('From Phone');
    expect(pulledNew?.hasAudio).toBe(true);
    expect(pulledNew?.audioStoragePath).toBe(`user_1/${remoteNewId}.mp3`);
    expect(pulledNew?.syncStatus).toBe('synced');

    expect(await testDb.entries.get(localSynced.id)).toBeUndefined();
    expect(await getAudioBlob(localSynced.audioLocalKey!, testDb)).toBeUndefined();

    const keptLocal = await testDb.entries.get(localPending.id);
    expect(keptLocal?.title).toBe('Local Newer Pending');
    expect(fake.rows.get(localPending.id)?.title).toBe('Local Newer Pending');
  });

  it('serializes concurrent runSync calls and never overwrites an entry modified mid-sync', async () => {
    const testDb = makeTestDb();
    const entry = await createEntry(
      {
        userId: 'user_1',
        title: 'Initial Synced',
        mood: 'chill',
        text: 'Baseline',
      },
      testDb,
    );
    await testDb.entries.update(entry.id, {
      syncStatus: 'synced',
      updatedAt: '2026-12-10T10:00:00.000Z',
    });

    let selectCount = 0;
    let releasePullGate!: () => void;
    let signalPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => {
      signalPullStarted = resolve;
    });
    const pullGate = new Promise<void>((resolve) => {
      releasePullGate = resolve;
    });

    const fake = createFakeSupabase({
      initialRows: [
        {
          id: entry.id,
          user_id: 'user_1',
          title: 'Older Remote Edit',
          mood: 'confused',
          text: 'Should NOT clobber mid-sync edit',
          audio_path: null,
          audio_mime: null,
          audio_duration_sec: null,
          created_at: entry.createdAt,
          updated_at: '2026-12-10T11:00:00.000Z',
          deleted_at: null,
        },
      ],
      async onSelectRows() {
        selectCount += 1;
        if (selectCount === 1) {
          signalPullStarted();
          await pullGate;
        }
      },
    });

    const sync1Promise = runSync({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    await pullStarted;

    // While sync1's pull is in flight, mutate the entry locally and trigger sync2
    const midSyncUpdated = await updateEntry(
      entry.id,
      { title: 'Edited Mid-Sync', text: 'Fresh local thought' },
      testDb,
    );
    expect(midSyncUpdated.syncStatus).toBe('pending_upsert');

    const sync2Promise = runSync({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    // Release sync1's pull; sync1 must NOT overwrite midSyncUpdated, and sync2 must run after sync1
    releasePullGate();

    const [res1, res2] = await Promise.all([sync1Promise, sync2Promise]);
    expect(res1.errors).toEqual([]);
    expect(res2.errors).toEqual([]);
    expect(res2.pushed).toBe(1);

    const finalLocal = await testDb.entries.get(entry.id);
    expect(finalLocal?.title).toBe('Edited Mid-Sync');
    expect(finalLocal?.text).toBe('Fresh local thought');
    expect(finalLocal?.syncStatus).toBe('synced');
    expect(fake.rows.get(entry.id)?.title).toBe('Edited Mid-Sync');
  });

  it('downloadRemoteAudio fetches from Storage once, caches in audioBlobs, and links audioLocalKey', async () => {
    const testDb = makeTestDb();
    const entryId = crypto.randomUUID();
    const storagePath = `user_1/${entryId}.mp3`;
    const remoteBlob = new Blob([new Uint8Array([10, 20, 30])], { type: 'audio/mpeg' });

    await testDb.entries.put({
      id: entryId,
      userId: 'user_1',
      title: 'Remote Audio',
      mood: 'happy',
      text: 'Listen later',
      hasAudio: true,
      audioLocalKey: null,
      audioStoragePath: storagePath,
      audioMime: 'audio/mpeg',
      audioDurationSec: 8,
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      deletedAt: null,
      syncStatus: 'synced',
      syncError: null,
    });

    const fake = createFakeSupabase({
      initialStorage: { [storagePath]: remoteBlob },
    });

    const downloaded = await downloadRemoteAudio({
      audioPath: storagePath,
      entryId,
      mime: 'audio/mpeg',
      durationSec: 8,
      supabase: fake.supabase,
      database: testDb,
    });

    expect(downloaded.size).toBe(3);
    expect(fake.downloadCalls).toEqual([storagePath]);

    const updatedEntry = await testDb.entries.get(entryId);
    expect(updatedEntry?.audioLocalKey).toBeTruthy();
    const cachedRecord = await getAudioBlob(updatedEntry!.audioLocalKey!, testDb);
    expect(cachedRecord).toBeDefined();
    expect(cachedRecord?.mime).toBe('audio/mpeg');
    expect(cachedRecord?.durationSec).toBe(8);

    // Second call uses IndexedDB cache without hitting Storage again
    const cachedAgain = await downloadRemoteAudio({
      audioPath: storagePath,
      entryId,
      mime: 'audio/mpeg',
      durationSec: 8,
      supabase: fake.supabase,
      database: testDb,
    });
    expect(cachedAgain).toBeDefined();
    expect(fake.downloadCalls).toEqual([storagePath]);
  });

  it('deleteAllCloudData removes Storage objects and remote rows for userId and clears local cloud cache', async () => {
    const testDb = makeTestDb();
    const localOnly = await createEntry(
      { userId: null, title: 'Device Only', mood: 'chill', text: 'Keep me' },
      testDb,
    );
    const cloudBlob = new Blob([new Uint8Array([1, 2])], { type: 'audio/mpeg' });
    const cloudEntry = await createEntry(
      {
        userId: 'user_1',
        title: 'Cloud Entry',
        mood: 'happy',
        text: 'Wipe me',
        audio: { blob: cloudBlob, mime: 'audio/mpeg', durationSec: 5 },
      },
      testDb,
    );
    const storagePath = `user_1/${cloudEntry.id}.mp3`;
    await updateDeviceSettings({ lastSyncedAt: { user_1: '2026-12-10T12:00:00.000Z' } }, testDb);

    const fake = createFakeSupabase({
      initialStorage: {
        [storagePath]: cloudBlob,
        'user_2/other.mp3': new Blob([new Uint8Array([3])]),
      },
      initialRows: [
        {
          id: cloudEntry.id,
          user_id: 'user_1',
          title: cloudEntry.title,
          mood: cloudEntry.mood,
          text: cloudEntry.text,
          audio_path: storagePath,
          audio_mime: 'audio/mpeg',
          audio_duration_sec: 5,
          created_at: cloudEntry.createdAt,
          updated_at: cloudEntry.updatedAt,
          deleted_at: null,
        },
        {
          id: 'other-user-row',
          user_id: 'user_2',
          title: 'Other',
          mood: 'sad',
          text: 'Keep',
          audio_path: 'user_2/other.mp3',
          audio_mime: 'audio/mpeg',
          audio_duration_sec: 1,
          created_at: '2026-12-10T10:00:00.000Z',
          updated_at: '2026-12-10T10:00:00.000Z',
          deleted_at: null,
        },
      ],
    });

    await deleteAllCloudData({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    expect(fake.storage.has(storagePath)).toBe(false);
    expect(fake.storage.has('user_2/other.mp3')).toBe(true);
    expect(fake.rows.has(cloudEntry.id)).toBe(false);
    expect(fake.rows.has('other-user-row')).toBe(true);
    expect(await testDb.entries.get(cloudEntry.id)).toBeUndefined();
    expect(await getAudioBlob(cloudEntry.audioLocalKey!, testDb)).toBeUndefined();
    expect(await testDb.entries.get(localOnly.id)).toBeDefined();

    const settings = await getDeviceSettings(testDb);
    expect(settings.lastSyncedAt.user_1).toBeUndefined();
  });

  it('marks failed push entries as syncStatus: error and protects them from pull overwrite until retried', async () => {
    const testDb = makeTestDb();
    const entry = await createEntry(
      {
        userId: 'user_1',
        title: 'Offline Edit',
        mood: 'angry',
        text: 'Must survive failed push',
      },
      testDb,
    );

    let shouldFailUpsert = true;
    const baseFake = createFakeSupabase({
      initialRows: [
        {
          id: entry.id,
          user_id: 'user_1',
          title: 'Stale Server Copy',
          mood: 'chill',
          text: 'Older server text',
          audio_path: null,
          audio_mime: null,
          audio_duration_sec: null,
          created_at: entry.createdAt,
          updated_at: '2099-01-01T00:00:00.000Z',
          deleted_at: null,
        },
      ],
    });

    const originalFrom = baseFake.supabase.from.bind(baseFake.supabase);
    const flakySupabase = {
      ...baseFake.supabase,
      from(table: string) {
        const inner = originalFrom(table);
        return {
          ...inner,
          async upsert(row: RemoteRow) {
            if (shouldFailUpsert) {
              return { data: null, error: { message: 'Network timeout' } };
            }
            return inner.upsert(row);
          },
        };
      },
    } as unknown as SupabaseClient;

    const failedResult = await runSync({
      userId: 'user_1',
      supabase: flakySupabase,
      database: testDb,
    });

    expect(failedResult.pushed).toBe(0);
    expect(failedResult.errors).toEqual(['Network timeout']);

    const erroredLocal = await testDb.entries.get(entry.id);
    expect(erroredLocal?.syncStatus).toBe('error');
    expect(erroredLocal?.syncError).toBe('Network timeout');
    expect(erroredLocal?.title).toBe('Offline Edit');

    // Retry when network recovers
    shouldFailUpsert = false;
    const retryResult = await runSync({
      userId: 'user_1',
      supabase: flakySupabase,
      database: testDb,
    });

    expect(retryResult.errors).toEqual([]);
    expect(retryResult.pushed).toBe(1);

    const syncedLocal = await testDb.entries.get(entry.id);
    expect(syncedLocal?.syncStatus).toBe('synced');
    expect(syncedLocal?.syncError).toBeNull();
    expect(baseFake.rows.get(entry.id)?.title).toBe('Offline Edit');
  });

  it('uploads replacement audio even when lastSyncedAt is ahead of blobRecord.updatedAt (e.g. partial sync failure)', async () => {
    const testDb = makeTestDb();
    const initialBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' });
    const replacementBlob = new Blob([new Uint8Array([4, 5, 6, 7])], { type: 'audio/mp4' });

    const entry = await createEntry(
      {
        userId: 'user_1',
        title: 'Voice Note',
        mood: 'happy',
        text: 'Initial version',
        audio: { blob: initialBlob, mime: 'audio/mpeg', durationSec: 4 },
      },
      testDb,
    );

    const baseFake = createFakeSupabase({
      initialRows: [
        {
          id: crypto.randomUUID(),
          user_id: 'user_1',
          title: 'Future Clock Device Entry',
          mood: 'chill',
          text: 'From a device with ahead clock',
          audio_path: null,
          audio_mime: null,
          audio_duration_sec: null,
          created_at: '2099-01-01T00:00:00.000Z',
          updated_at: '2099-01-01T00:00:00.000Z',
          deleted_at: null,
        },
      ],
    });

    // Initial sync succeeds
    const firstSync = await runSync({
      userId: 'user_1',
      supabase: baseFake.supabase,
      database: testDb,
    });
    expect(firstSync.errors).toEqual([]);
    expect(baseFake.uploadCalls).toHaveLength(1);

    // Replace audio with an audio/mp4 recording, then fail the first push while pull advances lastSyncedAt
    await updateEntry(
      entry.id,
      { audio: { blob: replacementBlob, mime: 'audio/mp4', durationSec: 6 } },
      testDb,
    );

    let failUpload = true;
    const origStorageFrom = baseFake.supabase.storage.from.bind(baseFake.supabase.storage);
    const flakySupabase = {
      ...baseFake.supabase,
      storage: {
        from(bucket: string) {
          const inner = origStorageFrom(bucket);
          return {
            ...inner,
            async upload(path: string, blob: Blob, opts?: { contentType?: string }) {
              if (failUpload) {
                return { data: null, error: { message: 'Storage offline' } };
              }
              return inner.upload(path, blob, opts);
            },
          };
        },
      },
    } as unknown as SupabaseClient;

    const failedSync = await runSync({
      userId: 'user_1',
      supabase: flakySupabase,
      database: testDb,
    });
    expect(failedSync.errors).toEqual(['Storage offline']);
    const settingsAfterFail = await getDeviceSettings(testDb);
    expect(settingsAfterFail.lastSyncedAt.user_1).toBe('2099-01-01T00:00:00.000Z');

    // Retry when back online: must still upload the replacement audio even though lastSyncedAt is 2099
    failUpload = false;
    const retrySync = await runSync({
      userId: 'user_1',
      supabase: flakySupabase,
      database: testDb,
    });
    expect(retrySync.errors).toEqual([]);
    expect(retrySync.pushed).toBe(1);
    expect(baseFake.uploadCalls).toHaveLength(2);
    expect(baseFake.uploadCalls[1].path).toBe(`user_1/${entry.id}.mp4`);
    expect(baseFake.removeCalls).toContainEqual([`user_1/${entry.id}.mp3`]);

    const remoteRow = baseFake.rows.get(entry.id);
    expect(remoteRow?.audio_path).toBe(`user_1/${entry.id}.mp4`);
    expect(remoteRow?.audio_mime).toBe('audio/mp4');

    const localAfter = await testDb.entries.get(entry.id);
    expect(localAfter?.syncStatus).toBe('synced');
    expect(localAfter?.uploadedAudioKey).toBe(localAfter?.audioLocalKey);

    // Editing only title with audio: 'keep' must NOT re-upload unchanged audio
    await updateEntry(entry.id, { title: 'Title Only Update', audio: 'keep' }, testDb);
    const titleOnlySync = await runSync({
      userId: 'user_1',
      supabase: flakySupabase,
      database: testDb,
    });
    expect(titleOnlySync.errors).toEqual([]);
    expect(baseFake.uploadCalls).toHaveLength(2);
  });

  it('compares PostgREST +00:00 and trimmed fractional timestamps numerically and normalizes pulled ISO timestamps', async () => {
    const testDb = makeTestDb();
    const tombstoned = await createEntry(
      {
        userId: 'user_1',
        title: 'Deleted at same instant',
        mood: 'tired',
        text: 'Should be removed on +00:00 tombstone',
      },
      testDb,
    );
    await testDb.entries.update(tombstoned.id, {
      syncStatus: 'synced',
      updatedAt: '2026-12-10T10:00:00.000Z',
    });

    const remotePulledId = crypto.randomUUID();
    const fake = createFakeSupabase({
      initialRows: [
        {
          id: tombstoned.id,
          user_id: 'user_1',
          title: tombstoned.title,
          mood: tombstoned.mood,
          text: tombstoned.text,
          audio_path: null,
          audio_mime: null,
          audio_duration_sec: null,
          created_at: tombstoned.createdAt,
          updated_at: '2026-12-10T10:00:00+00:00',
          deleted_at: '2026-12-10T10:00:00+00:00',
        },
        {
          id: remotePulledId,
          user_id: 'user_1',
          title: 'PostgREST Timestamp',
          mood: 'happy',
          text: 'Trimmed fractional seconds',
          audio_path: null,
          audio_mime: null,
          audio_duration_sec: null,
          created_at: '2026-12-10T10:00:00+00:00',
          updated_at: '2026-12-10T10:00:00.1+00:00',
          deleted_at: null,
        },
      ],
    });

    const result = await runSync({
      userId: 'user_1',
      supabase: fake.supabase,
      database: testDb,
    });

    expect(result.errors).toEqual([]);
    expect(result.pulled).toBe(2);
    expect(await testDb.entries.get(tombstoned.id)).toBeUndefined();

    const pulled = await testDb.entries.get(remotePulledId);
    expect(pulled?.createdAt).toBe('2026-12-10T10:00:00.000Z');
    expect(pulled?.updatedAt).toBe('2026-12-10T10:00:00.100Z');

    const settings = await getDeviceSettings(testDb);
    expect(settings.lastSyncedAt.user_1).toBe('2026-12-10T10:00:00.100Z');
  });
});
