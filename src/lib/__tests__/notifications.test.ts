import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhatsUpDatabase } from '../db';
import {
  CHECK_IN_MESSAGES,
  checkAndFireDueNotifications,
  DEFAULT_NOTIFICATIONS_CONFIG,
} from '../notifications';
import { updateDeviceSettings } from '../settingsRepository';

describe('notifications', () => {
  let testDb: WhatsUpDatabase;
  let notificationCalls: Array<{ title: string; options?: NotificationOptions }>;

  beforeEach(async () => {
    testDb = new WhatsUpDatabase(`test-notifications-${Date.now()}-${Math.random()}`);
    notificationCalls = [];

    class MockNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);

      constructor(title: string, options?: NotificationOptions) {
        notificationCalls.push({ title, options });
      }
    }

    vi.stubGlobal('Notification', MockNotification);
    vi.stubGlobal('navigator', {});
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await testDb.delete();
  });

  it('contains zero emojis in all check-in messages', () => {
    const emojiRegex = /\p{Extended_Pictographic}/u;
    for (const messages of Object.values(CHECK_IN_MESSAGES)) {
      expect(messages.length).toBeGreaterThan(0);
      for (const message of messages) {
        expect(emojiRegex.test(message)).toBe(false);
      }
    }
  });

  it('fires due slots once per local day and skips disabled slots', async () => {
    await updateDeviceSettings(
      {
        notificationsConfig: {
          ...DEFAULT_NOTIFICATIONS_CONFIG,
          enabled: true,
          slots: [
            { id: 'morning', label: 'Morning', time: '09:30', enabled: true },
            { id: 'afternoon', label: 'Afternoon', time: '14:30', enabled: false },
            { id: 'evening', label: 'Evening', time: '20:30', enabled: true },
          ],
          lastFiredBySlot: {},
        },
      },
      testDb,
    );

    // At 15:00 local time: morning (09:30) is due, afternoon (14:30) is disabled, evening (20:30) is not due yet.
    const afternoonTime = new Date(2026, 11, 11, 15, 0, 0);
    const firstRun = await checkAndFireDueNotifications(testDb, afternoonTime);
    expect(firstRun).toEqual(['morning']);
    expect(notificationCalls).toHaveLength(1);

    // Running again on the same day should not re-fire morning.
    const secondRun = await checkAndFireDueNotifications(testDb, afternoonTime);
    expect(secondRun).toEqual([]);
    expect(notificationCalls).toHaveLength(1);

    // At 21:00 local time on the same day: evening (20:30) is now due.
    const eveningTime = new Date(2026, 11, 11, 21, 0, 0);
    const thirdRun = await checkAndFireDueNotifications(testDb, eveningTime);
    expect(thirdRun).toEqual(['evening']);
    expect(notificationCalls).toHaveLength(2);
  });
});
