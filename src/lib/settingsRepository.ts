import type { AppMode, DeviceSettings, ThemeMode } from '../types/journal';
import { db, type WhatsUpDatabase } from './db';

const SINGLETON_ID = 'singleton' as const;

export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  id: SINGLETON_ID,
  mode: 'unset',
  theme: 'light',
  lastSignedInUserId: null,
  lastSyncedAt: {},
  pinConfig: null,
  notificationsConfig: null,
};

function cloneDefaultSettings(): DeviceSettings {
  return {
    ...DEFAULT_DEVICE_SETTINGS,
    lastSyncedAt: { ...DEFAULT_DEVICE_SETTINGS.lastSyncedAt },
  };
}

function normalizeSettings(record?: DeviceSettings): DeviceSettings {
  if (!record) {
    return cloneDefaultSettings();
  }

  return {
    ...cloneDefaultSettings(),
    ...record,
    id: SINGLETON_ID,
    lastSyncedAt: { ...(record.lastSyncedAt ?? {}) },
  };
}

/**
 * Read the singleton device settings record, falling back to defaults when unset.
 */
export async function getDeviceSettings(
  database: WhatsUpDatabase = db,
): Promise<DeviceSettings> {
  const existing = await database.deviceSettings.get(SINGLETON_ID);
  return normalizeSettings(existing);
}

/**
 * Atomically merge a partial patch into the singleton device settings record.
 */
export async function updateDeviceSettings(
  patch: Partial<DeviceSettings>,
  database: WhatsUpDatabase = db,
): Promise<DeviceSettings> {
  return database.transaction('rw', database.deviceSettings, async () => {
    const current = normalizeSettings(
      await database.deviceSettings.get(SINGLETON_ID),
    );
    const next: DeviceSettings = {
      ...current,
      ...patch,
      id: SINGLETON_ID,
      lastSyncedAt:
        patch.lastSyncedAt !== undefined
          ? { ...patch.lastSyncedAt }
          : current.lastSyncedAt,
    };
    await database.deviceSettings.put(next);
    return next;
  });
}

/**
 * Persist the active app mode and optionally update the last signed-in user ID.
 */
export async function setAppMode(
  mode: AppMode,
  lastSignedInUserId?: string | null,
  database: WhatsUpDatabase = db,
): Promise<DeviceSettings> {
  const patch: Partial<DeviceSettings> = { mode };
  if (lastSignedInUserId !== undefined) {
    patch.lastSignedInUserId = lastSignedInUserId;
  }
  return updateDeviceSettings(patch, database);
}

/**
 * Persist the active UI theme mode.
 */
export async function setTheme(
  theme: ThemeMode,
  database: WhatsUpDatabase = db,
): Promise<DeviceSettings> {
  return updateDeviceSettings({ theme }, database);
}
