import type {
  NotificationsConfig,
  NotificationSlot,
} from '../types/journal';
import { db, type WhatsUpDatabase } from './db';
import { getDeviceSettings, updateDeviceSettings } from './settingsRepository';

export const DEFAULT_NOTIFICATIONS_CONFIG: NotificationsConfig = {
  enabled: false,
  slots: [
    { id: 'morning', label: 'Morning', time: '09:30', enabled: true },
    { id: 'afternoon', label: 'Afternoon', time: '14:30', enabled: true },
    { id: 'evening', label: 'Evening', time: '20:30', enabled: true },
  ],
  lastFiredBySlot: {},
};

export const CHECK_IN_MESSAGES: Record<NotificationSlot['id'], string[]> = {
  morning: [
    "Hey, what's up? How's your morning going so far?",
    'Morning! Got a quick thought or vibe to jot down?',
    'Checking in on you. How are you feeling as the day starts?',
  ],
  afternoon: [
    "What's up? Anything interesting happen today?",
    'Hey, got 30 seconds? Drop a quick voice note or thought about today.',
    "Afternoon check-in: how's your energy holding up?",
  ],
  evening: [
    "Before you wind down, what's up? How did today go?",
    'Checking in on you. Anything worth keeping from today?',
    'Hey, before you call it a night, want to leave a quick note for yourself?',
  ],
};

export function pickCheckInMessage(slotId: NotificationSlot['id']): string {
  const pool = CHECK_IN_MESSAGES[slotId] ?? CHECK_IN_MESSAGES.evening;
  const index = Math.floor(Math.random() * pool.length);
  return pool[index] ?? pool[0];
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') {
    return 'denied';
  }
  if (Notification.permission === 'granted') {
    return 'granted';
  }
  return Notification.requestPermission();
}

export async function showCheckInNotification(
  title: string,
  body: string,
): Promise<boolean> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return false;
  }

  const options: NotificationOptions = {
    body,
    icon: '/android-chrome-192x192.png',
    badge: '/android-chrome-192x192.png',
    tag: 'whats-up-checkin',
  };

  try {
    if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
      const registration = await navigator.serviceWorker.ready;
      if (registration && typeof registration.showNotification === 'function') {
        await registration.showNotification(title, options);
        return true;
      }
    }
  } catch {
    // Fall back to window Notification below
  }

  try {
    new Notification(title, options);
    return true;
  } catch {
    return false;
  }
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatLocalTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/**
 * Check configured check-in slots and fire at most once per slot per local day
 * when the current local HH:MM is at or past the slot's scheduled time.
 */
export async function checkAndFireDueNotifications(
  database: WhatsUpDatabase = db,
  now: Date = new Date(),
): Promise<string[]> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return [];
  }

  const settings = await getDeviceSettings(database);
  const config = settings.notificationsConfig;
  if (!config || !config.enabled) {
    return [];
  }

  const today = formatLocalDate(now);
  const currentTime = formatLocalTime(now);
  const updatedLastFired = { ...(config.lastFiredBySlot ?? {}) };
  const firedSlots: string[] = [];

  for (const slot of config.slots) {
    if (!slot.enabled) continue;
    if (updatedLastFired[slot.id] === today) continue;
    if (currentTime < slot.time) continue;

    const shown = await showCheckInNotification(
      "What's Up",
      pickCheckInMessage(slot.id),
    );
    if (shown) {
      updatedLastFired[slot.id] = today;
      firedSlots.push(slot.id);
    }
  }

  if (firedSlots.length > 0) {
    await updateDeviceSettings(
      {
        notificationsConfig: {
          ...config,
          lastFiredBySlot: updatedLastFired,
        },
      },
      database,
    );
  }

  return firedSlots;
}

export async function registerPeriodicCheckIn(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) {
      return false;
    }
    const registration = await navigator.serviceWorker.ready;
    const periodicSync = (
      registration as ServiceWorkerRegistration & {
        periodicSync?: {
          register: (tag: string, options: { minInterval: number }) => Promise<void>;
        };
      }
    ).periodicSync;

    if (!periodicSync || typeof periodicSync.register !== 'function') {
      return false;
    }

    await periodicSync.register('whats-up-checkin', {
      minInterval: 12 * 60 * 60 * 1000,
    });
    return true;
  } catch {
    return false;
  }
}
