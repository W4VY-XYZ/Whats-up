import Dexie, { type EntityTable } from 'dexie';
import type {
  AudioBlobRecord,
  DeviceSettings,
  JournalEntry,
} from '../types/journal';

const DEFAULT_DB_NAME = 'whats-up-db';

/**
 * Dexie IndexedDB database for journal entries, local audio blobs, and device settings.
 */
export class WhatsUpDatabase extends Dexie {
  entries!: EntityTable<JournalEntry, 'id'>;
  audioBlobs!: EntityTable<AudioBlobRecord, 'key'>;
  deviceSettings!: EntityTable<DeviceSettings, 'id'>;

  constructor(name = DEFAULT_DB_NAME) {
    super(name);
    this.version(1).stores({
      entries: 'id, userId, mood, updatedAt, syncStatus, deletedAt',
      audioBlobs: 'key, updatedAt',
      deviceSettings: 'id',
    });
  }
}

/**
 * Create an isolated WhatsUpDatabase instance (useful for tests with distinct DB names).
 */
export function createDatabase(name = DEFAULT_DB_NAME): WhatsUpDatabase {
  return new WhatsUpDatabase(name);
}

export const db: WhatsUpDatabase = createDatabase();
