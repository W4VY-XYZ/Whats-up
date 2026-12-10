import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioBlobRecord, JournalEntry } from '../../types/journal';
import { createDatabase, type WhatsUpDatabase } from '../db';
import { getDeviceSettings } from '../settingsRepository';
import {
  disablePinLock,
  generateRecoveryCode,
  resetPinAfterClerkReverification,
  resetPinWithRecovery,
  setupPinLock,
  validatePinFormat,
  verifyPin,
  verifyRecoverySecret,
} from '../pinCrypto';

describe('pinCrypto', () => {
  const databases: WhatsUpDatabase[] = [];

  function makeTestDb(): WhatsUpDatabase {
    const testDb = createDatabase(
      `whats-up-pin-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    databases.push(testDb);
    return testDb;
  }

  afterEach(async () => {
    vi.useRealTimers();
    while (databases.length > 0) {
      const testDb = databases.pop();
      if (testDb) {
        await testDb.delete();
      }
    }
  });

  describe('validatePinFormat', () => {
    it('accepts 4 to 6 numeric digits', () => {
      expect(validatePinFormat('0000')).toBe(true);
      expect(validatePinFormat('1234')).toBe(true);
      expect(validatePinFormat('12345')).toBe(true);
      expect(validatePinFormat('987654')).toBe(true);
    });

    it('rejects pins outside 4-6 digits or containing non-digits', () => {
      expect(validatePinFormat('')).toBe(false);
      expect(validatePinFormat('123')).toBe(false);
      expect(validatePinFormat('1234567')).toBe(false);
      expect(validatePinFormat('12a4')).toBe(false);
      expect(validatePinFormat('12 4')).toBe(false);
      expect(validatePinFormat('-123')).toBe(false);
    });
  });

  describe('generateRecoveryCode', () => {
    it('generates XXXX-XXXX-XXXX codes with unambiguous uppercase alphanumeric chars', () => {
      const codes = new Set<string>();
      for (let i = 0; i < 20; i += 1) {
        const code = generateRecoveryCode();
        expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
        expect(code).not.toMatch(/[01IOL]/);
        codes.add(code);
      }
      expect(codes.size).toBe(20);
    });
  });

  describe('setupPinLock', () => {
    it('hashes PIN and security question answer with 16-byte random salts without storing plaintext', async () => {
      const testDb = makeTestDb();
      const pin = '4829';
      const answer = 'Fluffy Orange Cat';

      const config = await setupPinLock(
        {
          pin,
          idleTimeoutMs: 60_000,
          recovery: {
            type: 'question',
            question: 'What was your first pet?',
            answer,
          },
        },
        testDb,
      );

      expect(config.enabled).toBe(true);
      expect(config.saltHex).toMatch(/^[0-9a-f]{32}$/);
      expect(config.pinHashHex).toMatch(/^[0-9a-f]{64}$/);
      expect(config.recoverySaltHex).toMatch(/^[0-9a-f]{32}$/);
      expect(config.recoveryHashHex).toMatch(/^[0-9a-f]{64}$/);
      expect(config.saltHex).not.toBe(config.recoverySaltHex);
      expect(config.idleTimeoutMs).toBe(60_000);
      expect(config.recoveryType).toBe('question');
      expect(config.recoveryQuestion).toBe('What was your first pet?');
      expect(config.failedAttempts).toBe(0);
      expect(config.cooldownUntil).toBeNull();

      const serialized = JSON.stringify(config);
      expect(serialized).not.toContain(pin);
      expect(serialized.toLowerCase()).not.toContain('fluffy');
      expect(serialized.toLowerCase()).not.toContain('orange');

      const stored = await getDeviceSettings(testDb);
      expect(stored.pinConfig).toEqual(config);
    });

    it('hashes recovery code with random salt without storing plaintext code', async () => {
      const testDb = makeTestDb();
      const recoveryCode = 'ABCD-EFGH-JKLM';

      const config = await setupPinLock(
        {
          pin: '135790',
          idleTimeoutMs: 300_000,
          recovery: {
            type: 'code',
            code: recoveryCode,
          },
        },
        testDb,
      );

      expect(config.recoveryType).toBe('code');
      expect(config.recoveryQuestion).toBeUndefined();
      const serialized = JSON.stringify(config);
      expect(serialized).not.toContain('135790');
      expect(serialized.toUpperCase()).not.toContain('ABCD');
      expect(serialized.toUpperCase()).not.toContain('EFGH');
    });

    it('rejects invalid PIN format during setup', async () => {
      const testDb = makeTestDb();

      await expect(
        setupPinLock(
          {
            pin: '12',
            idleTimeoutMs: 60_000,
            recovery: { type: 'code', code: 'ABCD-EFGH-JKLM' },
          },
          testDb,
        ),
      ).rejects.toThrow();
    });
  });

  describe('verifyPin & cooldown persistence', () => {
    it('returns ok: true for correct PIN and ok: false with 0 cooldown for first 4 failures', async () => {
      const testDb = makeTestDb();
      await setupPinLock(
        {
          pin: '2580',
          idleTimeoutMs: 60_000,
          recovery: { type: 'code', code: 'ABCD-EFGH-JKLM' },
        },
        testDb,
      );

      expect(await verifyPin('2580', testDb)).toEqual({
        ok: true,
        cooldownRemainingMs: 0,
      });

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const res = await verifyPin('9999', testDb);
        expect(res).toEqual({ ok: false, cooldownRemainingMs: 0 });
        const settings = await getDeviceSettings(testDb);
        expect(settings.pinConfig?.failedAttempts).toBe(attempt);
        expect(settings.pinConfig?.cooldownUntil).toBeNull();
      }

      // A successful verification resets failedAttempts
      expect(await verifyPin('2580', testDb)).toEqual({
        ok: true,
        cooldownRemainingMs: 0,
      });
      const afterSuccess = await getDeviceSettings(testDb);
      expect(afterSuccess.pinConfig?.failedAttempts).toBe(0);
      expect(afterSuccess.pinConfig?.cooldownUntil).toBeNull();
    });

    it('enforces persisted cooldown after 5 consecutive failures even across reloads and resets after expiry', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-10T18:00:00.000Z'));

      const testDb = makeTestDb();
      await setupPinLock(
        {
          pin: '1234',
          idleTimeoutMs: 60_000,
          recovery: { type: 'code', code: 'ABCD-EFGH-JKLM' },
        },
        testDb,
      );

      for (let i = 0; i < 4; i += 1) {
        const res = await verifyPin('0000', testDb);
        expect(res.ok).toBe(false);
        expect(res.cooldownRemainingMs).toBe(0);
      }

      const fifth = await verifyPin('0000', testDb);
      expect(fifth.ok).toBe(false);
      expect(fifth.cooldownRemainingMs).toBeGreaterThan(0);

      // Cooldown state is persisted in deviceSettings so reload cannot bypass it
      const lockedSettings = await getDeviceSettings(testDb);
      expect(lockedSettings.pinConfig?.failedAttempts).toBe(5);
      expect(lockedSettings.pinConfig?.cooldownUntil).toBeGreaterThan(
        Date.now(),
      );

      // Even the correct PIN is rejected while cooldown is active
      vi.advanceTimersByTime(5_000);
      const duringCooldown = await verifyPin('1234', testDb);
      expect(duringCooldown.ok).toBe(false);
      expect(duringCooldown.cooldownRemainingMs).toBeGreaterThan(0);

      // After cooldown expires, another wrong PIN immediately re-triggers cooldown
      vi.advanceTimersByTime(30_000);
      const sixthWrong = await verifyPin('0000', testDb);
      expect(sixthWrong.ok).toBe(false);
      expect(sixthWrong.cooldownRemainingMs).toBeGreaterThan(0);

      // Once cooldown expires, correct PIN succeeds and resets failure count
      vi.advanceTimersByTime(31_000);
      const afterCooldown = await verifyPin('1234', testDb);
      expect(afterCooldown).toEqual({ ok: true, cooldownRemainingMs: 0 });

      const unlockedSettings = await getDeviceSettings(testDb);
      expect(unlockedSettings.pinConfig?.failedAttempts).toBe(0);
      expect(unlockedSettings.pinConfig?.cooldownUntil).toBeNull();
    });

    it('returns ok: false when PIN lock is not configured', async () => {
      const testDb = makeTestDb();
      expect(await verifyPin('1234', testDb)).toEqual({
        ok: false,
        cooldownRemainingMs: 0,
      });
    });
  });

  describe('verifyRecoverySecret & resetPinWithRecovery', () => {
    it('normalizes whitespace and case for security question answers', async () => {
      const testDb = makeTestDb();
      await setupPinLock(
        {
          pin: '1122',
          idleTimeoutMs: 60_000,
          recovery: {
            type: 'question',
            question: 'Favorite city?',
            answer: '  New   York  City ',
          },
        },
        testDb,
      );

      expect(await verifyRecoverySecret('new york city', testDb)).toBe(true);
      expect(await verifyRecoverySecret('  NEW   york   CITY  ', testDb)).toBe(
        true,
      );
      expect(await verifyRecoverySecret('Boston', testDb)).toBe(false);
    });

    it('normalizes hyphens and case for recovery codes', async () => {
      const testDb = makeTestDb();
      await setupPinLock(
        {
          pin: '3344',
          idleTimeoutMs: 60_000,
          recovery: {
            type: 'code',
            code: 'WXYZ-2345-ABCD',
          },
        },
        testDb,
      );

      expect(await verifyRecoverySecret('wxyz2345abcd', testDb)).toBe(true);
      expect(await verifyRecoverySecret('wxyz-2345-abcd', testDb)).toBe(true);
      expect(await verifyRecoverySecret(' WXYZ 2345 abcd ', testDb)).toBe(true);
      expect(await verifyRecoverySecret('WXYZ-2345-ABCE', testDb)).toBe(false);
    });

    it('updates PIN hash and clears cooldown on valid secret, and returns false on wrong secret', async () => {
      const testDb = makeTestDb();
      await setupPinLock(
        {
          pin: '1234',
          idleTimeoutMs: 60_000,
          recovery: {
            type: 'question',
            question: 'Childhood street?',
            answer: 'Maple Avenue',
          },
        },
        testDb,
      );

      // Trigger cooldown
      for (let i = 0; i < 5; i += 1) {
        await verifyPin('9999', testDb);
      }

      expect(
        await resetPinWithRecovery('wrong answer', '5678', testDb),
      ).toBe(false);

      // Old PIN still cannot bypass or remain valid after failed recovery
      const beforeReset = await getDeviceSettings(testDb);
      expect(beforeReset.pinConfig?.failedAttempts).toBe(5);

      expect(
        await resetPinWithRecovery('  maple   AVENUE ', '5678', testDb),
      ).toBe(true);

      const afterReset = await getDeviceSettings(testDb);
      expect(afterReset.pinConfig?.failedAttempts).toBe(0);
      expect(afterReset.pinConfig?.cooldownUntil).toBeNull();

      expect(await verifyPin('1234', testDb)).toEqual({
        ok: false,
        cooldownRemainingMs: 0,
      });
      expect(await verifyPin('5678', testDb)).toEqual({
        ok: true,
        cooldownRemainingMs: 0,
      });
    });
  });

  describe('resetPinAfterClerkReverification & disablePinLock', () => {
    async function seedEntryAndBlob(testDb: WhatsUpDatabase) {
      const entry: JournalEntry = {
        id: 'entry-1',
        userId: 'user_abc',
        title: 'Protected Note',
        mood: 'chill',
        text: 'Must survive PIN reset or disable.',
        hasAudio: true,
        audioLocalKey: 'audio-1',
        audioStoragePath: null,
        audioMime: 'audio/mp3',
        audioDurationSec: 12,
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:00:00.000Z',
        deletedAt: null,
        syncStatus: 'synced',
        syncError: null,
      };
      const blobRecord: AudioBlobRecord = {
        key: 'audio-1',
        blob: new Blob(['audio-bytes'], { type: 'audio/mp3' }),
        mime: 'audio/mp3',
        durationSec: 12,
        updatedAt: '2026-12-10T10:00:00.000Z',
      };
      await testDb.entries.put(entry);
      await testDb.audioBlobs.put(blobRecord);
      return { entry, blobRecord };
    }

    it('replaces PIN after Clerk re-verification while leaving entries and audioBlobs untouched', async () => {
      const testDb = makeTestDb();
      const { entry, blobRecord } = await seedEntryAndBlob(testDb);

      await setupPinLock(
        {
          pin: '1111',
          idleTimeoutMs: 60_000,
          recovery: { type: 'code', code: 'ABCD-EFGH-JKLM' },
        },
        testDb,
      );

      for (let i = 0; i < 5; i += 1) {
        await verifyPin('0000', testDb);
      }

      await resetPinAfterClerkReverification('2222', testDb);

      expect(await verifyPin('1111', testDb)).toEqual({
        ok: false,
        cooldownRemainingMs: 0,
      });
      expect(await verifyPin('2222', testDb)).toEqual({
        ok: true,
        cooldownRemainingMs: 0,
      });

      expect(await testDb.entries.toArray()).toEqual([entry]);
      const storedBlob = await testDb.audioBlobs.get('audio-1');
      expect(storedBlob?.key).toBe(blobRecord.key);
      expect(storedBlob?.durationSec).toBe(blobRecord.durationSec);
    });

    it('disables PIN when Clerk re-verification passes null without touching entries or audioBlobs', async () => {
      const testDb = makeTestDb();
      const { entry } = await seedEntryAndBlob(testDb);

      await setupPinLock(
        {
          pin: '1111',
          idleTimeoutMs: 60_000,
          recovery: { type: 'code', code: 'ABCD-EFGH-JKLM' },
        },
        testDb,
      );

      await resetPinAfterClerkReverification(null, testDb);

      const settings = await getDeviceSettings(testDb);
      expect(Boolean(settings.pinConfig?.enabled)).toBe(false);
      expect(await verifyPin('1111', testDb)).toEqual({
        ok: false,
        cooldownRemainingMs: 0,
      });
      expect(await testDb.entries.toArray()).toEqual([entry]);
      expect(await testDb.audioBlobs.count()).toBe(1);
    });

    it('disablePinLock clears active PIN lock without modifying entries', async () => {
      const testDb = makeTestDb();
      const { entry } = await seedEntryAndBlob(testDb);

      await setupPinLock(
        {
          pin: '4321',
          idleTimeoutMs: 60_000,
          recovery: { type: 'code', code: 'ABCD-EFGH-JKLM' },
        },
        testDb,
      );

      await disablePinLock(testDb);

      const settings = await getDeviceSettings(testDb);
      expect(settings.pinConfig).toBeNull();
      expect(await testDb.entries.toArray()).toEqual([entry]);
    });
  });
});
