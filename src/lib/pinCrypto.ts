import type { PinConfig } from '../types/journal';
import { db, type WhatsUpDatabase } from './db';
import { getDeviceSettings, updateDeviceSettings } from './settingsRepository';

const PIN_PATTERN = /^\d{4,6}$/;
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const RECOVERY_SEGMENT_LENGTH = 4;
const RECOVERY_SEGMENT_COUNT = 3;
const SALT_BYTE_LENGTH = 16;
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_KEY_BITS = 256;
const MAX_FAILED_ATTEMPTS = 5;
const COOLDOWN_DURATION_MS = 30_000;

export type PinRecoveryInput =
  | { type: 'question'; question: string; answer: string }
  | { type: 'code'; code: string };

export interface SetupPinLockInput {
  pin: string;
  idleTimeoutMs: number;
  recovery: PinRecoveryInput;
}

export interface VerifyPinResult {
  ok: boolean;
  cooldownRemainingMs: number;
}

function getCrypto(): Crypto {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
    throw new Error('Web Crypto API is unavailable in this environment.');
  }
  return globalThis.crypto;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function generateSaltHex(): string {
  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTE_LENGTH));
  getCrypto().getRandomValues(salt);
  return bytesToHex(salt);
}

async function derivePbkdf2Bytes(
  secret: string,
  salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const cryptoApi = getCrypto();
  const encoded = new TextEncoder().encode(secret);
  const keyBytes = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  keyBytes.set(encoded);

  const baseKey = await cryptoApi.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );

  const derivedBits = await cryptoApi.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    PBKDF2_KEY_BITS,
  );

  return new Uint8Array(derivedBits);
}

async function hashSecretWithSaltHex(
  secret: string,
  saltHex: string,
): Promise<string> {
  const salt = hexToBytes(saltHex);
  if (!salt) {
    throw new Error('Invalid salt encoding.');
  }
  const derived = await derivePbkdf2Bytes(secret, salt);
  return bytesToHex(derived);
}

async function verifySecretAgainstHash(
  secret: string,
  saltHex: string,
  expectedHashHex: string,
): Promise<boolean> {
  const salt = hexToBytes(saltHex);
  const expected = hexToBytes(expectedHashHex);
  if (!salt || !expected) {
    return false;
  }
  const actual = await derivePbkdf2Bytes(secret, salt);
  return constantTimeEqual(actual, expected);
}

function normalizeRecoverySecret(
  recoveryType: PinConfig['recoveryType'],
  secret: string,
): string {
  if (recoveryType === 'question') {
    return secret.trim().replace(/\s+/g, ' ').toLowerCase();
  }
  return secret.replace(/[-\s]+/g, '').toUpperCase();
}

async function createHashedPinMaterial(pin: string): Promise<{
  saltHex: string;
  pinHashHex: string;
}> {
  if (!validatePinFormat(pin)) {
    throw new Error('PIN must be 4 to 6 numeric digits.');
  }
  const saltHex = generateSaltHex();
  const pinHashHex = await hashSecretWithSaltHex(pin, saltHex);
  return { saltHex, pinHashHex };
}

async function matchesRecoverySecret(
  pinConfig: PinConfig,
  secret: string,
): Promise<boolean> {
  const normalized = normalizeRecoverySecret(pinConfig.recoveryType, secret);
  if (!normalized) {
    return false;
  }
  return verifySecretAgainstHash(
    normalized,
    pinConfig.recoverySaltHex,
    pinConfig.recoveryHashHex,
  );
}

/**
 * Validate that a PIN consists of 4 to 6 numeric ASCII digits.
 */
export function validatePinFormat(pin: string): boolean {
  return PIN_PATTERN.test(pin);
}

/**
 * Generate an unambiguous uppercase alphanumeric recovery code formatted as XXXX-XXXX-XXXX.
 */
export function generateRecoveryCode(): string {
  const cryptoApi = getCrypto();
  const alphabetLength = RECOVERY_ALPHABET.length;
  const maxValidByte = Math.floor(256 / alphabetLength) * alphabetLength;
  const totalChars = RECOVERY_SEGMENT_LENGTH * RECOVERY_SEGMENT_COUNT;
  const chars: string[] = [];
  const buffer = new Uint8Array(32);

  while (chars.length < totalChars) {
    cryptoApi.getRandomValues(buffer);
    for (let i = 0; i < buffer.length && chars.length < totalChars; i += 1) {
      if (buffer[i] < maxValidByte) {
        chars.push(RECOVERY_ALPHABET[buffer[i] % alphabetLength]);
      }
    }
  }

  const segments: string[] = [];
  for (let i = 0; i < totalChars; i += RECOVERY_SEGMENT_LENGTH) {
    segments.push(chars.slice(i, i + RECOVERY_SEGMENT_LENGTH).join(''));
  }
  return segments.join('-');
}

/**
 * Hash a new PIN and recovery secret with random 16-byte salts and persist PinConfig.
 */
export async function setupPinLock(
  input: SetupPinLockInput,
  database: WhatsUpDatabase = db,
): Promise<PinConfig> {
  const { saltHex, pinHashHex } = await createHashedPinMaterial(input.pin);

  const normalizedRecovery = normalizeRecoverySecret(
    input.recovery.type,
    input.recovery.type === 'question'
      ? input.recovery.answer
      : input.recovery.code,
  );
  if (!normalizedRecovery) {
    throw new Error('Recovery secret must not be empty.');
  }

  let recoveryQuestion: string | undefined;
  if (input.recovery.type === 'question') {
    const trimmedQuestion = input.recovery.question.trim();
    if (!trimmedQuestion) {
      throw new Error('Security question must not be empty.');
    }
    recoveryQuestion = trimmedQuestion;
  }

  const recoverySaltHex = generateSaltHex();
  const recoveryHashHex = await hashSecretWithSaltHex(
    normalizedRecovery,
    recoverySaltHex,
  );

  const pinConfig: PinConfig = {
    enabled: true,
    saltHex,
    pinHashHex,
    idleTimeoutMs: input.idleTimeoutMs,
    recoveryType: input.recovery.type,
    ...(recoveryQuestion !== undefined ? { recoveryQuestion } : {}),
    recoverySaltHex,
    recoveryHashHex,
    failedAttempts: 0,
    cooldownUntil: null,
  };

  await updateDeviceSettings({ pinConfig }, database);
  return pinConfig;
}

/**
 * Verify a PIN against the persisted PinConfig and enforce persisted wrong-PIN cooldowns.
 */
export async function verifyPin(
  pin: string,
  database: WhatsUpDatabase = db,
): Promise<VerifyPinResult> {
  const settings = await getDeviceSettings(database);
  const pinConfig = settings.pinConfig;
  if (!pinConfig || !pinConfig.enabled) {
    return { ok: false, cooldownRemainingMs: 0 };
  }

  const now = Date.now();
  if (pinConfig.cooldownUntil !== null && pinConfig.cooldownUntil > now) {
    return {
      ok: false,
      cooldownRemainingMs: pinConfig.cooldownUntil - now,
    };
  }

  const isMatch =
    validatePinFormat(pin) &&
    (await verifySecretAgainstHash(pin, pinConfig.saltHex, pinConfig.pinHashHex));

  if (isMatch) {
    if (pinConfig.failedAttempts !== 0 || pinConfig.cooldownUntil !== null) {
      await updateDeviceSettings(
        {
          pinConfig: {
            ...pinConfig,
            failedAttempts: 0,
            cooldownUntil: null,
          },
        },
        database,
      );
    }
    return { ok: true, cooldownRemainingMs: 0 };
  }

  const failedAttempts = pinConfig.failedAttempts + 1;
  const shouldTriggerCooldown = failedAttempts >= MAX_FAILED_ATTEMPTS;
  const cooldownUntil = shouldTriggerCooldown
    ? now + COOLDOWN_DURATION_MS
    : null;

  await updateDeviceSettings(
    {
      pinConfig: {
        ...pinConfig,
        failedAttempts,
        cooldownUntil,
      },
    },
    database,
  );

  return {
    ok: false,
    cooldownRemainingMs: cooldownUntil !== null ? COOLDOWN_DURATION_MS : 0,
  };
}

/**
 * Verify a recovery answer or recovery code against the persisted recovery hash.
 */
export async function verifyRecoverySecret(
  secret: string,
  database: WhatsUpDatabase = db,
): Promise<boolean> {
  const settings = await getDeviceSettings(database);
  const pinConfig = settings.pinConfig;
  if (!pinConfig || !pinConfig.enabled) {
    return false;
  }
  return matchesRecoverySecret(pinConfig, secret);
}

/**
 * Replace the stored PIN when the provided recovery secret matches, clearing any cooldown.
 */
export async function resetPinWithRecovery(
  secret: string,
  newPin: string,
  database: WhatsUpDatabase = db,
): Promise<boolean> {
  const { saltHex, pinHashHex } = await createHashedPinMaterial(newPin);
  const settings = await getDeviceSettings(database);
  const pinConfig = settings.pinConfig;
  if (!pinConfig || !pinConfig.enabled) {
    return false;
  }

  const valid = await matchesRecoverySecret(pinConfig, secret);
  if (!valid) {
    return false;
  }

  await updateDeviceSettings(
    {
      pinConfig: {
        ...pinConfig,
        saltHex,
        pinHashHex,
        failedAttempts: 0,
        cooldownUntil: null,
      },
    },
    database,
  );
  return true;
}

/**
 * Disable the on-device PIN lock without modifying journal entries or audio blobs.
 */
export async function disablePinLock(
  database: WhatsUpDatabase = db,
): Promise<void> {
  await updateDeviceSettings({ pinConfig: null }, database);
}

/**
 * After Clerk re-verification, replace the PIN or disable PIN lock (when null) without touching entries.
 */
export async function resetPinAfterClerkReverification(
  newPin: string | null,
  database: WhatsUpDatabase = db,
): Promise<void> {
  if (newPin === null) {
    await disablePinLock(database);
    return;
  }

  const { saltHex, pinHashHex } = await createHashedPinMaterial(newPin);
  const settings = await getDeviceSettings(database);
  const pinConfig = settings.pinConfig;
  if (!pinConfig) {
    throw new Error('Cannot reset PIN because PIN lock is not configured.');
  }

  await updateDeviceSettings(
    {
      pinConfig: {
        ...pinConfig,
        enabled: true,
        saltHex,
        pinHashHex,
        failedAttempts: 0,
        cooldownUntil: null,
      },
    },
    database,
  );
}
