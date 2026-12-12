import { Capacitor } from '@capacitor/core';
import {
  NativeBiometric,
  type AvailableResult,
  type BiometricOptions,
} from '@capgo/capacitor-native-biometric';
import { db, getOrCreateBackupState, type BillSafeDB } from '../../db/schema';
import type { ReminderBackupState } from '../../db/types';

export const APP_LOCK_TIMEOUT_OPTIONS = [
  { label: 'Immediately', seconds: 0 },
  { label: '30 seconds', seconds: 30 },
  { label: '1 minute', seconds: 60 },
  { label: '5 minutes', seconds: 300 },
] as const;

const PBKDF2_ITERATIONS = 100_000;

export interface BiometricAdapter {
  isAvailable: (options?: { useFallback: boolean }) => Promise<AvailableResult>;
  verifyIdentity: (options?: BiometricOptions) => Promise<void>;
}

export interface BiometricCapability {
  available: boolean;
  reason?: string;
}

export function isValidAppLockPin(pin: string): boolean {
  return /^\d{4,8}$/.test(pin.trim());
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function generatePinSalt(): string {
  const saltBytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(saltBytes);
  } else {
    for (let i = 0; i < saltBytes.length; i += 1) {
      saltBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToBase64(saltBytes);
}

/**
 * Derives a salted PBKDF2-SHA256 hash of the user's PIN using Web Crypto.
 * Never stores the PIN in plain text.
 */
export async function hashAppLockPin(pin: string, saltBase64: string): Promise<string> {
  const normalizedPin = pin.trim();
  if (!isValidAppLockPin(normalizedPin)) {
    throw new Error('PIN must be 4 to 8 digits.');
  }

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is required to hash App Lock PIN safely.');
  }

  const enc = new TextEncoder();
  const saltBytes = base64ToBytes(saltBase64);

  if (typeof subtle.importKey === 'function' && typeof subtle.deriveBits === 'function') {
    const keyMaterial = await subtle.importKey(
      'raw',
      enc.encode(normalizedPin),
      { name: 'PBKDF2' },
      false,
      ['deriveBits'],
    );
    const derivedBits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBytes.buffer as ArrayBuffer,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      keyMaterial,
      256,
    );
    return `pbkdf2-sha256:${PBKDF2_ITERATIONS}:${bytesToBase64(new Uint8Array(derivedBits))}`;
  }

  const payload = enc.encode(`billsafe-pin:${saltBase64}:${normalizedPin}`);
  const digest = await subtle.digest('SHA-256', payload);
  return `sha256:${bytesToBase64(new Uint8Array(digest))}`;
}

export async function verifyAppLockPin(
  pin: string,
  saltBase64: string | undefined,
  storedHash: string | undefined,
): Promise<boolean> {
  const normalizedPin = pin.trim();
  if (!saltBase64 || !storedHash || !isValidAppLockPin(normalizedPin)) {
    return false;
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;

  if (storedHash.startsWith('sha256:')) {
    const enc = new TextEncoder();
    const digest = await subtle.digest(
      'SHA-256',
      enc.encode(`billsafe-pin:${saltBase64}:${normalizedPin}`),
    );
    const candidate = `sha256:${bytesToBase64(new Uint8Array(digest))}`;
    return constantTimeEquals(candidate, storedHash);
  }

  const candidate = await hashAppLockPin(normalizedPin, saltBase64);
  return constantTimeEquals(candidate, storedHash);
}

export function hasAppLockCredentials(backupState: ReminderBackupState): boolean {
  if (!backupState.appLockEnabled) return false;
  if (backupState.appLockPinHash && backupState.appLockPinSalt) return true;
  return backupState.appLockMode === 'biometric' && Capacitor.isNativePlatform();
}

export function shouldLockOnResume(input: {
  appLockEnabled?: boolean;
  hasCredentialsConfigured: boolean;
  backgroundedAtMs: number | null;
  resumedAtMs: number;
  timeoutSeconds?: number;
}): boolean {
  if (!input.appLockEnabled || !input.hasCredentialsConfigured) {
    return false;
  }
  if (input.backgroundedAtMs === null) {
    return false;
  }
  const timeoutMs = Math.max(0, (input.timeoutSeconds ?? 60) * 1000);
  return input.resumedAtMs - input.backgroundedAtMs >= timeoutMs;
}

export async function checkBiometricCapability(
  adapter?: BiometricAdapter,
): Promise<BiometricCapability> {
  const hasCustomAdapter = Boolean(adapter);
  if (!hasCustomAdapter && !Capacitor.isNativePlatform()) {
    return {
      available: false,
      reason: 'Hardware biometric unlock is available on Android devices; PIN lock works everywhere.',
    };
  }
  const target = adapter ?? NativeBiometric;
  try {
    const res = await target.isAvailable({ useFallback: false });
    if (!res.isAvailable) {
      return {
        available: false,
        reason: 'No fingerprint or face unlock is enrolled on this device.',
      };
    }
    return { available: true };
  } catch {
    return {
      available: false,
      reason: 'Biometric authentication is unavailable on this device.',
    };
  }
}

export async function verifyBiometricUnlock(
  adapter?: BiometricAdapter,
): Promise<{ unlocked: boolean; error?: string }> {
  const hasCustomAdapter = Boolean(adapter);
  if (!hasCustomAdapter && !Capacitor.isNativePlatform()) {
    return {
      unlocked: false,
      error: 'Biometric unlock is only available on native Android devices. Enter your PIN.',
    };
  }
  const target = adapter ?? NativeBiometric;
  try {
    await target.verifyIdentity({
      reason: 'Unlock your BillSafe warranty and receipt vault',
      title: 'Unlock BillSafe',
      subtitle: 'Verify your identity to view saved bills',
      negativeButtonText: 'Use PIN',
      maxAttempts: 3,
    });
    return { unlocked: true };
  } catch (err) {
    return {
      unlocked: false,
      error: err instanceof Error ? err.message : 'Biometric verification cancelled.',
    };
  }
}

export async function configureAppLock(options: {
  database?: BillSafeDB;
  pin?: string;
  mode: 'pin' | 'biometric';
  timeoutSeconds: number;
}): Promise<ReminderBackupState> {
  const database = options.database ?? db;
  const state = await getOrCreateBackupState(database);

  let pinSalt = state.appLockPinSalt;
  let pinHash = state.appLockPinHash;

  if (options.pin !== undefined && options.pin.trim().length > 0) {
    pinSalt = generatePinSalt();
    pinHash = await hashAppLockPin(options.pin, pinSalt);
  }

  if (!pinHash || !pinSalt) {
    throw new Error('Set a 4 to 8 digit PIN to enable App Lock.');
  }

  const updated: ReminderBackupState = {
    ...state,
    appLockEnabled: true,
    appLockMode: options.mode,
    appLockPinSalt: pinSalt,
    appLockPinHash: pinHash,
    appLockTimeoutSeconds: Math.max(0, Math.round(options.timeoutSeconds)),
  };
  await database.reminderBackupState.put(updated);
  return updated;
}

export async function disableAppLock(database: BillSafeDB = db): Promise<ReminderBackupState> {
  const state = await getOrCreateBackupState(database);
  const updated: ReminderBackupState = {
    ...state,
    appLockEnabled: false,
    appLockPinHash: undefined,
    appLockPinSalt: undefined,
  };
  await database.reminderBackupState.put(updated);
  return updated;
}
