export type MoodId =
  | 'happy'
  | 'chill'
  | 'tired'
  | 'confused'
  | 'sad'
  | 'angry';

export type AppMode = 'unset' | 'device_only' | 'cloud';

export type ThemeMode = 'light' | 'dark';

export type SyncStatus =
  | 'local_only'
  | 'pending_upsert'
  | 'pending_delete'
  | 'synced'
  | 'error';

export interface JournalEntry {
  id: string;
  userId: string | null;
  title: string;
  mood: MoodId;
  text: string;
  hasAudio: boolean;
  audioLocalKey: string | null;
  uploadedAudioKey?: string | null;
  audioStoragePath: string | null;
  audioMime: string | null;
  audioDurationSec: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  syncStatus: SyncStatus;
  syncError: string | null;
}

export interface AudioBlobRecord {
  key: string;
  blob: Blob;
  mime: string;
  durationSec: number;
  updatedAt: string;
}

export interface PinConfig {
  enabled: boolean;
  saltHex: string;
  pinHashHex: string;
  idleTimeoutMs: number;
  recoveryType: 'question' | 'code';
  recoveryQuestion?: string;
  recoverySaltHex: string;
  recoveryHashHex: string;
  failedAttempts: number;
  cooldownUntil: number | null;
}

export interface NotificationSlot {
  id: 'morning' | 'afternoon' | 'evening';
  label: string;
  time: string; // HH:MM (24h)
  enabled: boolean;
}

export interface NotificationsConfig {
  enabled: boolean;
  slots: NotificationSlot[];
  lastFiredBySlot: Record<string, string>;
}

export interface DeviceSettings {
  id: 'singleton';
  mode: AppMode;
  theme: ThemeMode;
  lastSignedInUserId: string | null;
  lastSyncedAt: Record<string, string>;
  pinConfig: PinConfig | null;
  notificationsConfig?: NotificationsConfig | null;
}
