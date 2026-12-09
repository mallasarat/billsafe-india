import React, { useState } from 'react';
import { Cloud, Download, Upload, RefreshCw, Trash2, Mail, Shield } from 'lucide-react';
import {
  createForwardingEmail,
  db,
  wipeAllLocalData,
  getOrCreateBackupState,
} from '../../db/schema';
import type { ReminderBackupState } from '../../db/types';
import { exportVaultToZip, importVaultFromZip } from './zipBackup';
import {
  isGoogleDriveConfigured,
  requestGoogleDriveToken,
  restoreVaultFromGoogleDrive,
  syncVaultToGoogleDrive,
} from './googleDriveSync';
import { triggerBlobDownload } from '../../lib/download';
import { BackHeader, GlassCard } from '../../components';
import { t } from '../../i18n';

interface SettingsBackupScreenProps {
  backupState: ReminderBackupState;
  onStateChanged: () => void | Promise<void>;
  onBack?: () => void;
}

export const SettingsBackupScreen: React.FC<SettingsBackupScreenProps> = ({
  backupState,
  onStateChanged,
  onBack,
}) => {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleRotateEmail = async () => {
    const nextEmail = createForwardingEmail();
    await db.reminderBackupState.put({ ...backupState, forwardingEmail: nextEmail });
    setStatusMessage(`Rotated private intake address to ${nextEmail}`);
    await onStateChanged();
  };

  const handleExportZip = async () => {
    setBusy(true);
    try {
      const zipBytes = await exportVaultToZip(db);
      triggerBlobDownload(zipBytes, 'billsafe-india-backup.zip', 'application/zip');
      setStatusMessage('Local ZIP backup exported with all bills, Job Cards, and photos.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'ZIP export failed');
    } finally {
      setBusy(false);
    }
  };

  const handleImportZip = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await importVaultFromZip(bytes, db);
      setStatusMessage(
        `Restored ${res.purchasesRestored} purchases and ${res.attachmentsRestored} attachments.`,
      );
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDriveSync = async () => {
    setBusy(true);
    try {
      const token = await requestGoogleDriveToken();
      const res = await syncVaultToGoogleDrive(token);
      setStatusMessage(res.message);
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Google Drive sync error');
    } finally {
      setBusy(false);
    }
  };

  const handleDriveRestore = async () => {
    setBusy(true);
    try {
      const token = await requestGoogleDriveToken();
      const restoredCount = await restoreVaultFromGoogleDrive(token);
      setStatusMessage(`Restored ${restoredCount} items from Google Drive.`);
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Google Drive restore error');
    } finally {
      setBusy(false);
    }
  };

  const handleDpdpDeleteAll = async () => {
    if (!window.confirm(t('settings.dpdpConfirm'))) return;
    await wipeAllLocalData(db);
    await getOrCreateBackupState(db);
    setStatusMessage('All local IndexedDB records, photos, and Drive sync metadata wiped.');
    await onStateChanged();
  };

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {onBack ? (
        <BackHeader eyebrow="Settings & Privacy" title="Backup & DPDP Vault" onBack={onBack} />
      ) : (
        <div>
          <div className="lab">Settings & Privacy</div>
          <div className="h" style={{ fontSize: 28, fontWeight: 700 }}>
            Backup &amp; DPDP Vault
          </div>
        </div>
      )}

      {statusMessage && <div className="toast-banner">{statusMessage}</div>}

      {/* Zero-Loss Backup */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
          {t('settings.backupTitle')}
        </div>
        <div className="muted">
          Prevents Android Chrome cache clearing from deleting multi-year warranties and Job Cards.
        </div>

        <div className="row-wrap">
          <button
            type="button"
            className="pill-btn pill-btn-dark"
            disabled={busy}
            onClick={handleDriveSync}
          >
            <Cloud size={14} />{' '}
            {backupState.driveConnected ? t('settings.driveSyncNow') : t('settings.driveConnect')}
          </button>
          <button
            type="button"
            className="pill-btn"
            disabled={busy}
            onClick={handleDriveRestore}
          >
            Restore from Drive
          </button>
        </div>

        {!isGoogleDriveConfigured() && (
          <div className="muted">
            Note: Set <code>VITE_GOOGLE_CLIENT_ID</code> to enable live Google OAuth{' '}
            <code>drive.file</code> sync. Local ZIP export/restore works 100% offline right now.
          </div>
        )}

        <div className="row-wrap">
          <button
            type="button"
            className="pill-btn"
            disabled={busy}
            onClick={handleExportZip}
          >
            <Download size={14} /> {t('settings.zipExport')}
          </button>
          <label className="pill-btn" style={{ cursor: 'pointer' }}>
            <Upload size={14} /> {t('settings.zipImport')}
            <input
              type="file"
              accept=".zip,application/zip"
              style={{ display: 'none' }}
              onChange={(e) => {
                handleImportZip(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </label>
        </div>
      </GlassCard>

      {/* Forward-to-Email Manager */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 15 }}>
          <Mail size={16} color="var(--violet-link)" /> Private Forward-to-Email Intake
        </div>
        <div className="mono" style={{ fontSize: 13.5, fontWeight: 700 }}>
          {backupState.forwardingEmail}
        </div>
        <button
          type="button"
          className="pill-btn pill-btn-sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={handleRotateEmail}
        >
          <RefreshCw size={13} /> Rotate Private Address
        </button>
      </GlassCard>

      {/* DPDP Act Compliance */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 15 }}>
          <Shield size={16} color="var(--ink-primary)" /> Privacy &amp; India DPDP Act Compliance
        </div>
        <div className="muted">
          Tier-1 Core keeps zero permanent receipt text, images, or personal data on BillSafe
          servers.
        </div>
        <div style={{ fontSize: 12.5 }}>
          <strong>{t('settings.grievanceLabel')}:</strong> grievance@billsafe.in
        </div>
        <button
          type="button"
          className="pill-btn pill-btn-coral pill-btn-sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={handleDpdpDeleteAll}
        >
          <Trash2 size={13} /> {t('settings.dpdpDelete')}
        </button>
      </GlassCard>
    </div>
  );
};
