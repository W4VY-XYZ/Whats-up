import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, type WhatsUpDatabase } from '../db';
import {
  adoptDeviceEntriesForUser,
  clearAllDeviceData,
  clearUserCloudCache,
  createEntry,
  filterEntries,
  getAudioBlob,
  listActiveEntries,
  softDeleteEntry,
  updateEntry,
} from '../entriesRepository';
import { setAppMode } from '../settingsRepository';

describe('entriesRepository', () => {
  const databases: WhatsUpDatabase[] = [];

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-entries-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    databases.push(testDb);
    return testDb;
  }

  afterEach(async () => {
    while (databases.length > 0) {
      const testDb = databases.pop();
      if (testDb) {
        await testDb.delete();
      }
    }
  });

  it('creates text and voice entries, trims title/text, and assigns syncStatus by userId', async () => {
    const testDb = makeTestDb();
    const audioBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' });

    const localEntry = await createEntry(
      {
        userId: null,
        title: '  Morning Pages  ',
        mood: 'happy',
        text: '  Quiet coffee on the porch.  ',
        audio: { blob: audioBlob, mime: 'audio/mpeg', durationSec: 12 },
      },
      testDb,
    );

    expect(localEntry.id).toBeTruthy();
    expect(localEntry.title).toBe('Morning Pages');
    expect(localEntry.text).toBe('Quiet coffee on the porch.');
    expect(localEntry.syncStatus).toBe('local_only');
    expect(localEntry.hasAudio).toBe(true);
    expect(localEntry.audioLocalKey).toBeTruthy();
    expect(localEntry.audioMime).toBe('audio/mpeg');
    expect(localEntry.audioDurationSec).toBe(12);
    expect(localEntry.deletedAt).toBeNull();

    const storedBlob = await getAudioBlob(localEntry.audioLocalKey!, testDb);
    expect(storedBlob).toBeDefined();
    expect(storedBlob?.mime).toBe('audio/mpeg');
    expect(storedBlob?.durationSec).toBe(12);

    const cloudEntry = await createEntry(
      {
        userId: 'user_abc',
        title: 'Cloud Entry',
        mood: 'chill',
        text: 'Synced later.',
      },
      testDb,
    );
    expect(cloudEntry.syncStatus).toBe('pending_upsert');
    expect(cloudEntry.hasAudio).toBe(false);
    expect(cloudEntry.audioLocalKey).toBeNull();
  });

  it('updates entry fields, deletes replaced audioBlobs, and removes audioBlobs when audio is set to null', async () => {
    const testDb = makeTestDb();
    const firstBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' });
    const replacementBlob = new Blob([new Uint8Array([4, 5, 6, 7])], {
      type: 'audio/mpeg',
    });

    const created = await createEntry(
      {
        userId: 'user_1',
        title: 'Initial',
        mood: 'chill',
        text: 'First draft',
        audio: { blob: firstBlob, mime: 'audio/mpeg', durationSec: 5 },
      },
      testDb,
    );
    // Simulate already-synced remote state
    await testDb.entries.update(created.id, {
      syncStatus: 'synced',
      audioStoragePath: 'user_1/old.mp3',
    });

    const firstKey = created.audioLocalKey!;
    expect(await getAudioBlob(firstKey, testDb)).toBeDefined();

    // Replace audio
    const replaced = await updateEntry(
      created.id,
      {
        title: '  Updated Title  ',
        text: '  Updated text  ',
        mood: 'happy',
        audio: { blob: replacementBlob, mime: 'audio/mpeg', durationSec: 9 },
      },
      testDb,
    );

    expect(replaced.title).toBe('Updated Title');
    expect(replaced.text).toBe('Updated text');
    expect(replaced.mood).toBe('happy');
    expect(replaced.syncStatus).toBe('pending_upsert');
    expect(replaced.hasAudio).toBe(true);
    expect(replaced.audioDurationSec).toBe(9);
    expect(replaced.audioLocalKey).not.toBe(firstKey);
    expect(await getAudioBlob(firstKey, testDb)).toBeUndefined();
    expect(await getAudioBlob(replaced.audioLocalKey!, testDb)).toBeDefined();

    // Remove audio with audio: null while preserving audioStoragePath for remote cleanup
    const secondKey = replaced.audioLocalKey!;
    const removedAudio = await updateEntry(
      created.id,
      { audio: null },
      testDb,
    );

    expect(removedAudio.hasAudio).toBe(false);
    expect(removedAudio.audioLocalKey).toBeNull();
    expect(removedAudio.audioMime).toBeNull();
    expect(removedAudio.audioDurationSec).toBeNull();
    expect(removedAudio.audioStoragePath).toBe('user_1/old.mp3');
    expect(removedAudio.syncStatus).toBe('pending_upsert');
    expect(await getAudioBlob(secondKey, testDb)).toBeUndefined();
  });

  it('preserves existing audio when updateEntry passes audio: "keep" or omits audio', async () => {
    const testDb = makeTestDb();
    const blob = new Blob([new Uint8Array([1, 2])], { type: 'audio/mpeg' });
    const created = await createEntry(
      {
        userId: null,
        title: 'Keep audio',
        mood: 'tired',
        text: 'Long day',
        audio: { blob, mime: 'audio/mpeg', durationSec: 3 },
      },
      testDb,
    );

    const updated = await updateEntry(
      created.id,
      { text: 'Longer day', audio: 'keep' },
      testDb,
    );

    expect(updated.hasAudio).toBe(true);
    expect(updated.audioLocalKey).toBe(created.audioLocalKey);
    expect(await getAudioBlob(created.audioLocalKey!, testDb)).toBeDefined();
  });

  it('softDeleteEntry purges local_only entries + blobs and marks cloud entries as pending_delete with deletedAt', async () => {
    const testDb = makeTestDb();
    const localBlob = new Blob([new Uint8Array([1])], { type: 'audio/mpeg' });
    const cloudBlob = new Blob([new Uint8Array([2])], { type: 'audio/mpeg' });

    const localEntry = await createEntry(
      {
        userId: null,
        title: 'Local',
        mood: 'sad',
        text: 'Only here',
        audio: { blob: localBlob, mime: 'audio/mpeg', durationSec: 2 },
      },
      testDb,
    );
    const cloudEntry = await createEntry(
      {
        userId: 'user_1',
        title: 'Cloud',
        mood: 'angry',
        text: 'Synced note',
        audio: { blob: cloudBlob, mime: 'audio/mpeg', durationSec: 4 },
      },
      testDb,
    );
    await testDb.entries.update(cloudEntry.id, {
      syncStatus: 'synced',
      audioStoragePath: `user_1/${cloudEntry.id}.mp3`,
    });

    await softDeleteEntry(localEntry.id, testDb);
    expect(await testDb.entries.get(localEntry.id)).toBeUndefined();
    expect(await getAudioBlob(localEntry.audioLocalKey!, testDb)).toBeUndefined();

    await softDeleteEntry(cloudEntry.id, testDb);
    const tombstoned = await testDb.entries.get(cloudEntry.id);
    expect(tombstoned).toBeDefined();
    expect(tombstoned?.deletedAt).toBeTruthy();
    expect(tombstoned?.syncStatus).toBe('pending_delete');
    expect(tombstoned?.hasAudio).toBe(false);
    expect(tombstoned?.audioLocalKey).toBeNull();
    expect(tombstoned?.audioStoragePath).toBe(`user_1/${cloudEntry.id}.mp3`);
    expect(await getAudioBlob(cloudEntry.audioLocalKey!, testDb)).toBeUndefined();
  });

  it('lists active entries scoped by userId and filters by mood and search query', async () => {
    const testDb = makeTestDb();

    const e1 = await createEntry(
      { userId: null, title: 'Rainy Walk', mood: 'chill', text: 'Fresh air' },
      testDb,
    );
    const e2 = await createEntry(
      { userId: null, title: 'Deadline', mood: 'tired', text: 'Need sleep soon' },
      testDb,
    );
    const e3 = await createEntry(
      { userId: 'user_1', title: 'Cloud Note', mood: 'happy', text: 'Walked the dog' },
      testDb,
    );
    await softDeleteEntry(e2.id, testDb);

    const localActive = await listActiveEntries(null, testDb);
    expect(localActive.map((e) => e.id)).toEqual([e1.id]);

    const cloudActive = await listActiveEntries('user_1', testDb);
    expect(cloudActive.map((e) => e.id)).toEqual([e3.id]);

    const combined = [e1, e2, e3];
    expect(filterEntries(combined, { mood: 'all', search: '' })).toHaveLength(3);
    expect(filterEntries(combined, { mood: 'chill', search: '' }).map((e) => e.id)).toEqual([
      e1.id,
    ]);
    expect(filterEntries(combined, { mood: 'all', search: 'walk' }).map((e) => e.id)).toEqual([
      e1.id,
      e3.id,
    ]);
    expect(filterEntries(combined, { mood: 'happy', search: 'walk' }).map((e) => e.id)).toEqual([
      e3.id,
    ]);
  });

  it('adoptDeviceEntriesForUser moves userId: null entries to signed-in userId and marks pending_upsert', async () => {
    const testDb = makeTestDb();
    const blob = new Blob([new Uint8Array([5, 6])], { type: 'audio/mpeg' });

    const local1 = await createEntry(
      {
        userId: null,
        title: 'Local 1',
        mood: 'happy',
        text: 'One',
        audio: { blob, mime: 'audio/mpeg', durationSec: 3 },
      },
      testDb,
    );
    const local2 = await createEntry(
      { userId: null, title: 'Local 2', mood: 'confused', text: 'Two' },
      testDb,
    );
    await createEntry(
      { userId: 'other_user', title: 'Other', mood: 'sad', text: 'Stay' },
      testDb,
    );

    const count = await adoptDeviceEntriesForUser('user_99', testDb);
    expect(count).toBe(2);

    const migrated = await listActiveEntries('user_99', testDb);
    expect(migrated.map((e) => e.id).sort()).toEqual([local1.id, local2.id].sort());
    for (const entry of migrated) {
      expect(entry.userId).toBe('user_99');
      expect(entry.syncStatus).toBe('pending_upsert');
    }
    expect(await listActiveEntries(null, testDb)).toHaveLength(0);
    expect(await getAudioBlob(local1.audioLocalKey!, testDb)).toBeDefined();
    expect(await listActiveEntries('other_user', testDb)).toHaveLength(1);
  });

  it('clearUserCloudCache removes only target user entries/blobs, while clearAllDeviceData wipes all tables', async () => {
    const testDb = makeTestDb();
    const blobA = new Blob([new Uint8Array([1])], { type: 'audio/mpeg' });
    const blobB = new Blob([new Uint8Array([2])], { type: 'audio/mpeg' });

    const local = await createEntry(
      {
        userId: null,
        title: 'Local',
        mood: 'chill',
        text: 'Keep on sign-out',
        audio: { blob: blobA, mime: 'audio/mpeg', durationSec: 1 },
      },
      testDb,
    );
    const cloud = await createEntry(
      {
        userId: 'user_1',
        title: 'Cloud',
        mood: 'happy',
        text: 'Clear on sign-out',
        audio: { blob: blobB, mime: 'audio/mpeg', durationSec: 2 },
      },
      testDb,
    );
    await setAppMode('cloud', 'user_1', testDb);

    await clearUserCloudCache('user_1', testDb);

    expect(await testDb.entries.get(cloud.id)).toBeUndefined();
    expect(await getAudioBlob(cloud.audioLocalKey!, testDb)).toBeUndefined();
    expect(await testDb.entries.get(local.id)).toBeDefined();
    expect(await getAudioBlob(local.audioLocalKey!, testDb)).toBeDefined();

    await clearAllDeviceData(testDb);
    expect(await testDb.entries.count()).toBe(0);
    expect(await testDb.audioBlobs.count()).toBe(0);
    expect(await testDb.deviceSettings.count()).toBe(0);
  });
});
