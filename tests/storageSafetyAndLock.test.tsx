import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { db, getOrCreateBackupState, wipeAllLocalData } from '../src/db/schema';
import type { AttachmentBlob, PurchaseRecord } from '../src/db/types';
import {
  computeBackupReminderStatus,
  dismissBackupReminderForNow,
  inspectStorageStatus,
  requestPersistentStorage,
  type StorageManagerAdapter,
} from '../src/features/backup/storageSafety';
import { exportVaultToZip } from '../src/features/backup/zipBackup';
import {
  configureAppLock,
  disableAppLock,
  generatePinSalt,
  hashAppLockPin,
  isValidAppLockPin,
  shouldLockOnResume,
  verifyAppLockPin,
  type BiometricAdapter,
} from '../src/features/security/appLock';
import { AppLockGateModal } from '../src/features/security/AppLockGateModal';
import {
  prepareAttachmentForUpload,
  prepareFileForVault,
  type ImageCompressorFn,
} from '../src/features/capture/imageCompression';
import { DashboardScreen } from '../src/features/vault/DashboardScreen';
import { SettingsBackupScreen } from '../src/features/backup/SettingsBackupScreen';
import { App } from '../src/app/App';

function makePurchase(overrides: Partial<PurchaseRecord> = {}): PurchaseRecord {
  const now = '2026-06-01T10:00:00.000Z';
  return {
    id: 'pur-p3-1',
    productName: 'OLED Smart TV',
    brandName: 'LG',
    category: 'major_appliance',
    storeName: 'Reliance Digital',
    normalizedStoreName: 'reliance digital',
    storeType: 'offline',
    purchaseDate: '2026-06-01',
    amountMinor: 89990_00,
    currency: 'INR',
    pakkaBillStatus: 'verified',
    tags: [],
    duplicateFlag: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

describe('Phase 3: Storage Safety, Backup Reminder, App Lock & Compression', () => {
  beforeEach(async () => {
    await db.open();
    await wipeAllLocalData(db);
  });

  describe('1. Persistent Storage', () => {
    it('requests navigator.storage.persist(), stores result in Dexie, and reports quota', async () => {
      const storageAdapter: StorageManagerAdapter = {
        persisted: vi.fn(async () => false),
        persist: vi.fn(async () => true),
        estimate: vi.fn(async () => ({ usage: 512_000, quota: 100_000_000 })),
      };

      const snap = await requestPersistentStorage({
        database: db,
        storageAdapter,
        now: new Date('2026-06-15T10:00:00.000Z'),
      });

      expect(storageAdapter.persist).toHaveBeenCalledTimes(1);
      expect(snap.supported).toBe(true);
      expect(snap.persisted).toBe(true);
      expect(snap.usageBytes).toBe(512_000);
      expect(snap.quotaBytes).toBe(100_000_000);

      const saved = await getOrCreateBackupState(db);
      expect(saved.storagePersisted).toBe(true);
      expect(saved.storageCheckedAt).toBe('2026-06-15T10:00:00.000Z');
    });

    it('inspects storage gracefully when navigator.storage is unsupported', async () => {
      const snap = await inspectStorageStatus(undefined);
      expect(snap.supported).toBe(false);
      expect(snap.persisted).toBe(false);
    });

    it('calls navigator.storage.persist() on first run and after login in App', async () => {
      const persistMock = vi.fn(async () => true);
      const persistedMock = vi.fn(async () => false);
      const origStorage = navigator.storage;
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: {
          persisted: persistedMock,
          persist: persistMock,
          estimate: vi.fn(async () => ({ usage: 1024, quota: 1024 * 1024 })),
        },
      });

      try {
        render(<App landingDurationMs={10} />);

        expect(await screen.findByText(/Sign in to BillSafe/i, {}, { timeout: 3000 })).toBeTruthy();
        await waitFor(() => {
          expect(persistMock).toHaveBeenCalledTimes(1);
        });

        fireEvent.change(screen.getByLabelText(/Full Name/i), {
          target: { value: 'Rohan Das' },
        });
        fireEvent.change(screen.getByLabelText(/Phone Number/i), {
          target: { value: '9876543210' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Continue to Vault/i }));

        expect(await screen.findByText(/Hi, Rohan Das/i, {}, { timeout: 3000 })).toBeTruthy();
        await waitFor(() => {
          expect(persistMock).toHaveBeenCalledTimes(2);
        });
      } finally {
        Object.defineProperty(navigator, 'storage', {
          configurable: true,
          value: origStorage,
        });
      }
    });
  });

  describe('2. 14-Day Backup Reminder', () => {
    it('does not remind when vault is empty or backed up within 13 days, and reminds at 14+ days', async () => {
      const baseState = await getOrCreateBackupState(db);

      expect(
        computeBackupReminderStatus({
          backupState: baseState,
          purchaseCount: 0,
          now: new Date('2026-06-30T10:00:00.000Z'),
        }).shouldRemind,
      ).toBe(false);

      expect(
        computeBackupReminderStatus({
          backupState: { ...baseState, lastZipExportAt: '2026-06-17T10:00:00.000Z' },
          purchaseCount: 2,
          now: new Date('2026-06-30T10:00:00.000Z'),
        }),
      ).toMatchObject({ shouldRemind: false, daysSinceLastBackup: 13 });

      expect(
        computeBackupReminderStatus({
          backupState: { ...baseState, lastDriveSyncAt: '2026-06-15T10:00:00.000Z' },
          purchaseCount: 2,
          now: new Date('2026-06-30T10:00:00.000Z'),
        }),
      ).toMatchObject({ shouldRemind: true, daysSinceLastBackup: 15, neverBackedUp: false });

      expect(
        computeBackupReminderStatus({
          backupState: baseState,
          purchaseCount: 1,
          oldestPurchaseCreatedAt: '2026-06-01T10:00:00.000Z',
          now: new Date('2026-06-20T10:00:00.000Z'),
        }),
      ).toMatchObject({ shouldRemind: true, daysSinceLastBackup: 19, neverBackedUp: true });
    });

    it('clears overdue reminder when exportVaultToZip completes and snoozes on dismiss', async () => {
      await db.purchases.put(makePurchase({ createdAt: '2026-05-01T10:00:00.000Z' }));
      await dismissBackupReminderForNow(db, new Date('2026-06-20T09:00:00.000Z'));

      const snoozedState = await getOrCreateBackupState(db);
      expect(
        computeBackupReminderStatus({
          backupState: snoozedState,
          purchaseCount: 1,
          oldestPurchaseCreatedAt: '2026-05-01T10:00:00.000Z',
          now: new Date('2026-06-20T15:00:00.000Z'),
        }).shouldRemind,
      ).toBe(false);

      await exportVaultToZip(db);
      const afterZipState = await getOrCreateBackupState(db);
      expect(afterZipState.lastZipExportAt).toBeTruthy();
      expect(
        computeBackupReminderStatus({
          backupState: afterZipState,
          purchaseCount: 1,
          oldestPurchaseCreatedAt: '2026-05-01T10:00:00.000Z',
        }).shouldRemind,
      ).toBe(false);
    });

    it('renders non-blocking backup banner on DashboardScreen and triggers Back Up Now / Dismiss', async () => {
      const onOpenBackupSettings = vi.fn();
      const onDismissBackupReminder = vi.fn();

      render(
        <DashboardScreen
          purchases={[makePurchase()]}
          deadlines={[]}
          userName="Ananya"
          isOnline
          backupReminder={{
            shouldRemind: true,
            daysSinceLastBackup: 18,
            lastBackupAt: '2026-05-10T10:00:00.000Z',
            neverBackedUp: false,
          }}
          onOpenBackupSettings={onOpenBackupSettings}
          onDismissBackupReminder={onDismissBackupReminder}
          onAddBill={() => {}}
          onSelectItem={() => {}}
          onOpenVaultFilter={() => {}}
          onOpenSettings={() => {}}
        />,
      );

      expect(screen.getByText(/Backup overdue \(18 days since last archive\)/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Back Up Now/i }));
      expect(onOpenBackupSettings).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: /^Dismiss$/i }));
      expect(onDismissBackupReminder).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. Optional App Lock (Salted Hash + Timeout + Biometric)', () => {
    it('hashes PIN with random salt (never storing plain text) and verifies safely', async () => {
      expect(isValidAppLockPin('1234')).toBe(true);
      expect(isValidAppLockPin('123')).toBe(false);
      expect(isValidAppLockPin('12ab')).toBe(false);

      const salt1 = generatePinSalt();
      const salt2 = generatePinSalt();
      const hash1 = await hashAppLockPin('4829', salt1);
      const hash2 = await hashAppLockPin('4829', salt2);

      expect(hash1).not.toContain('4829');
      expect(hash1).not.toBe(hash2);
      expect(await verifyAppLockPin('4829', salt1, hash1)).toBe(true);
      expect(await verifyAppLockPin('9999', salt1, hash1)).toBe(false);

      const saved = await configureAppLock({
        database: db,
        pin: '2580',
        mode: 'pin',
        timeoutSeconds: 30,
      });
      expect(saved.appLockEnabled).toBe(true);
      expect(saved.appLockPinHash).toBeTruthy();
      expect(saved.appLockPinHash).not.toContain('2580');
      expect(JSON.stringify(saved)).not.toContain('2580');

      const disabled = await disableAppLock(db);
      expect(disabled.appLockEnabled).toBe(false);
      expect(disabled.appLockPinHash).toBeUndefined();
    });

    it('evaluates resume lock timeout boundaries accurately', () => {
      expect(
        shouldLockOnResume({
          appLockEnabled: false,
          hasCredentialsConfigured: true,
          backgroundedAtMs: 1000,
          resumedAtMs: 999_000,
          timeoutSeconds: 0,
        }),
      ).toBe(false);

      expect(
        shouldLockOnResume({
          appLockEnabled: true,
          hasCredentialsConfigured: true,
          backgroundedAtMs: 10_000,
          resumedAtMs: 39_999,
          timeoutSeconds: 30,
        }),
      ).toBe(false);

      expect(
        shouldLockOnResume({
          appLockEnabled: true,
          hasCredentialsConfigured: true,
          backgroundedAtMs: 10_000,
          resumedAtMs: 40_000,
          timeoutSeconds: 30,
        }),
      ).toBe(true);

      expect(
        shouldLockOnResume({
          appLockEnabled: true,
          hasCredentialsConfigured: true,
          backgroundedAtMs: 10_000,
          resumedAtMs: 10_005,
          timeoutSeconds: 0,
        }),
      ).toBe(true);
    });

    it('unlocks AppLockGateModal with valid PIN, rejects wrong PIN, and supports biometric adapter', async () => {
      const configured = await configureAppLock({
        database: db,
        pin: '7391',
        mode: 'biometric',
        timeoutSeconds: 0,
      });
      const onUnlock = vi.fn();
      const biometricAdapter: BiometricAdapter = {
        isAvailable: vi.fn(async () => ({
          isAvailable: true,
          biometryType: 3,
          authenticationStrength: 1,
          deviceIsSecure: true,
          strongBiometryIsAvailable: true,
        })),
        verifyIdentity: vi.fn(async () => {
          throw new Error('Cancelled');
        }),
      };

      render(
        <AppLockGateModal
          open
          backupState={configured}
          biometricAdapter={biometricAdapter}
          onUnlock={onUnlock}
        />,
      );

      await waitFor(() => {
        expect(biometricAdapter.verifyIdentity).toHaveBeenCalledTimes(1);
      });
      expect(onUnlock).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText(/Enter App Lock PIN/i), {
        target: { value: '0000' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
      expect(await screen.findByText(/Incorrect PIN/i)).toBeTruthy();
      expect(onUnlock).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText(/Enter App Lock PIN/i), {
        target: { value: '7391' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Unlock Vault/i }));
      await waitFor(() => {
        expect(onUnlock).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('4. Client-Side Image Compression & Opt-In Originals', () => {
    it('compresses images before vault save and before Supabase upload unless keepOriginal is enabled', async () => {
      const rawBytes = new Uint8Array(4096).fill(7);
      const rawFile = new File([rawBytes], 'receipt-photo.png', { type: 'image/png' });
      const shrunkBytes = new Uint8Array(512).fill(3).buffer;

      const mockCompressor: ImageCompressorFn = vi.fn(async () => ({
        buffer: shrunkBytes,
        mimeType: 'image/jpeg',
        width: 1200,
        height: 1600,
      }));

      const compressed = await prepareFileForVault(rawFile, {
        keepOriginal: false,
        compressor: mockCompressor,
      });
      expect(mockCompressor).toHaveBeenCalledTimes(1);
      expect(compressed.compressed).toBe(true);
      expect(compressed.mimeType).toBe('image/jpeg');
      expect(compressed.byteSize).toBe(512);

      const kept = await prepareFileForVault(rawFile, {
        keepOriginal: true,
        compressor: mockCompressor,
      });
      expect(mockCompressor).toHaveBeenCalledTimes(1);
      expect(kept.compressed).toBe(false);
      expect(kept.mimeType).toBe('image/png');
      expect(kept.byteSize).toBe(4096);

      const att: Pick<AttachmentBlob, 'blob' | 'mimeType' | 'byteSize'> = {
        blob: rawBytes.buffer,
        mimeType: 'image/png',
        byteSize: rawBytes.byteLength,
      };
      const uploadCompressed = await prepareAttachmentForUpload(att, {
        keepOriginal: false,
        compressor: mockCompressor,
      });
      expect(uploadCompressed.compressed).toBe(true);
      expect(uploadCompressed.byteSize).toBe(512);
      expect(uploadCompressed.mimeType).toBe('image/jpeg');

      const uploadOriginal = await prepareAttachmentForUpload(att, {
        keepOriginal: true,
        compressor: mockCompressor,
      });
      expect(uploadOriginal.compressed).toBe(false);
      expect(uploadOriginal.byteSize).toBe(4096);
    });
  });

  describe('5. SettingsBackupScreen Storage & App Lock UI', () => {
    it('allows requesting persistent storage, toggling original images, and configuring App Lock PIN', async () => {
      const state = await getOrCreateBackupState(db);
      const storageAdapter: StorageManagerAdapter = {
        persisted: vi.fn(async () => false),
        persist: vi.fn(async () => true),
        estimate: vi.fn(async () => ({ usage: 2_048_000, quota: 50_000_000 })),
      };
      const onStateChanged = vi.fn(async () => {
        // Reload latest state from Dexie
      });

      const { rerender } = render(
        <SettingsBackupScreen
          backupState={state}
          storageAdapter={storageAdapter}
          onStateChanged={onStateChanged}
        />,
      );

      expect(await screen.findByText(/Best-Effort/i)).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: /Request Persistent Storage/i }));
      await waitFor(async () => {
        const updated = await getOrCreateBackupState(db);
        expect(updated.storagePersisted).toBe(true);
        expect(onStateChanged).toHaveBeenCalledTimes(1);
      });

      const keepOriginalSwitch = screen.getByRole('switch', {
        name: /Keep original uncompressed images/i,
      }) as HTMLButtonElement;
      await waitFor(() => expect(keepOriginalSwitch.disabled).toBe(false));
      fireEvent.click(keepOriginalSwitch);
      await waitFor(async () => {
        const updated = await getOrCreateBackupState(db);
        expect(updated.keepOriginalImages).toBe(true);
        expect(onStateChanged).toHaveBeenCalledTimes(2);
      });

      const appLockSwitch = screen.getByRole('switch', {
        name: /Enable App Lock/i,
      }) as HTMLButtonElement;
      await waitFor(() => expect(appLockSwitch.disabled).toBe(false));
      fireEvent.click(appLockSwitch);
      fireEvent.change(await screen.findByLabelText(/New PIN/i), {
        target: { value: '1357' },
      });
      fireEvent.change(screen.getByLabelText(/Confirm PIN/i), {
        target: { value: '1357' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Save PIN & Enable Lock/i }));

      await waitFor(async () => {
        const updated = await getOrCreateBackupState(db);
        expect(updated.appLockEnabled).toBe(true);
        expect(updated.appLockPinHash).toBeTruthy();
        expect(updated.appLockPinHash).not.toContain('1357');
      });

      const lockedState = await getOrCreateBackupState(db);
      rerender(
        <SettingsBackupScreen
          backupState={lockedState}
          storageAdapter={storageAdapter}
          onStateChanged={onStateChanged}
        />,
      );
      expect(await screen.findByText(/PIN Active/i)).toBeTruthy();
    });
  });
});
