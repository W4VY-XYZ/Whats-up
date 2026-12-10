import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase, type WhatsUpDatabase } from '../db';
import {
  DEFAULT_DEVICE_SETTINGS,
  getDeviceSettings,
  setAppMode,
  setTheme,
  updateDeviceSettings,
} from '../settingsRepository';

describe('settingsRepository & WhatsUpDatabase', () => {
  const databases: WhatsUpDatabase[] = [];

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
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

  it('exposes entries, audioBlobs, and deviceSettings tables on WhatsUpDatabase', async () => {
    const testDb = makeTestDb();
    await testDb.open();

    expect(testDb.tables.map((t) => t.name).sort()).toEqual([
      'audioBlobs',
      'deviceSettings',
      'entries',
    ]);
  });

  it('returns DEFAULT_DEVICE_SETTINGS on an empty DB', async () => {
    const testDb = makeTestDb();

    const settings = await getDeviceSettings(testDb);

    expect(settings).toEqual(DEFAULT_DEVICE_SETTINGS);
    expect(settings).toEqual({
      id: 'singleton',
      mode: 'unset',
      theme: 'light',
      lastSignedInUserId: null,
      lastSyncedAt: {},
      pinConfig: null,
    });
  });

  it('persists setTheme and setAppMode across reads without clobbering other fields', async () => {
    const testDb = makeTestDb();

    const afterTheme = await setTheme('dark', testDb);
    expect(afterTheme.theme).toBe('dark');
    expect(afterTheme.mode).toBe('unset');

    const afterMode = await setAppMode('cloud', 'user_123', testDb);
    expect(afterMode).toEqual({
      id: 'singleton',
      mode: 'cloud',
      theme: 'dark',
      lastSignedInUserId: 'user_123',
      lastSyncedAt: {},
      pinConfig: null,
    });

    const persisted = await getDeviceSettings(testDb);
    expect(persisted).toEqual(afterMode);
  });

  it('preserves lastSignedInUserId when omitted in setAppMode and clears it when null is passed', async () => {
    const testDb = makeTestDb();

    await setAppMode('cloud', 'user_123', testDb);
    const deviceOnly = await setAppMode('device_only', undefined, testDb);
    expect(deviceOnly.mode).toBe('device_only');
    expect(deviceOnly.lastSignedInUserId).toBe('user_123');

    const reset = await setAppMode('unset', null, testDb);
    expect(reset.mode).toBe('unset');
    expect(reset.lastSignedInUserId).toBeNull();
  });

  it('merges partial updates via updateDeviceSettings and enforces singleton id', async () => {
    const testDb = makeTestDb();

    await setTheme('dark', testDb);
    const updated = await updateDeviceSettings(
      {
        lastSyncedAt: { user_123: '2026-12-10T17:00:00.000Z' },
      },
      testDb,
    );

    expect(updated).toEqual({
      id: 'singleton',
      mode: 'unset',
      theme: 'dark',
      lastSignedInUserId: null,
      lastSyncedAt: { user_123: '2026-12-10T17:00:00.000Z' },
      pinConfig: null,
    });
  });
});
