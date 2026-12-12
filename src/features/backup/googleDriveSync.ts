import { db, getOrCreateBackupState } from '../../db/schema';
import { exportVaultToZip, importVaultFromZip, type ZipImportResult } from './zipBackup';

const DRIVE_BACKUP_FILENAME = 'billsafe-vault.zip';

export interface DriveBackupStatus {
  configured: boolean;
  connected: boolean;
  lastBackupAt?: string;
  fileId?: string;
  message: string;
}

/**
 * Manual Google Drive (drive.file scope) archive backup & restore adapter.
 * Supabase is the live multi-device sync source of truth; Drive never overwrites
 * live records automatically and only runs on explicit user trigger.
 */
export function isGoogleDriveConfigured(): boolean {
  return Boolean(import.meta.env.VITE_GOOGLE_CLIENT_ID);
}

export async function requestGoogleDriveToken(): Promise<string> {
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
  if (!clientId) {
    throw new Error(
      'Google OAuth Client ID (VITE_GOOGLE_CLIENT_ID) is not configured in this local build. Use Local ZIP Backup for instant offline backup/restore.',
    );
  }

  const googleObj = (window as unknown as {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (cfg: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; error?: string }) => void;
          }) => { requestAccessToken: () => void };
        };
      };
    };
  }).google;

  const oauth2 = googleObj?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services script not loaded (requires online connection).');
  }

  return new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/drive.file',
      callback: (resp) => {
        if (resp.access_token) {
          resolve(resp.access_token);
        } else {
          reject(new Error(resp.error || 'Google Drive authorization cancelled'));
        }
      },
    });
    client.requestAccessToken();
  });
}

export async function backupVaultToGoogleDrive(
  accessToken: string,
): Promise<DriveBackupStatus> {
  const state = await getOrCreateBackupState(db);
  const zipBytes = await exportVaultToZip(db);
  const zipBuffer = new ArrayBuffer(zipBytes.byteLength);
  new Uint8Array(zipBuffer).set(zipBytes);
  const blob = new Blob([zipBuffer], { type: 'application/zip' });

  const boundary = '-------billsafe314159';
  const metadata = JSON.stringify({
    name: DRIVE_BACKUP_FILENAME,
    mimeType: 'application/zip',
  });

  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    `--${boundary}\r\nContent-Type: application/zip\r\n\r\n`,
    blob,
    `\r\n--${boundary}--`,
  ]);

  const url = state.driveFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${state.driveFileId}?uploadType=multipart`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

  const resp = await fetch(url, {
    method: state.driveFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (!resp.ok) {
    throw new Error(`Google Drive backup upload failed (${resp.status})`);
  }

  const result = (await resp.json()) as { id: string };
  const now = new Date().toISOString();
  const latestState = await getOrCreateBackupState(db);
  await db.reminderBackupState.put({
    ...latestState,
    driveConnected: true,
    driveFileId: result.id,
    lastDriveSyncAt: now,
  });

  return {
    configured: true,
    connected: true,
    fileId: result.id,
    lastBackupAt: now,
    message: 'Manual vault archive backed up to Google Drive (drive.file).',
  };
}

export async function restoreManualBackupFromGoogleDrive(
  accessToken: string,
): Promise<ZipImportResult> {
  const listResp = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=name='${DRIVE_BACKUP_FILENAME}' and trashed=false&fields=files(id,name,modifiedTime)`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!listResp.ok) throw new Error('Unable to list Drive backup files');

  const data = (await listResp.json()) as { files?: Array<{ id: string }> };
  const fileId = data.files?.[0]?.id;
  if (!fileId) throw new Error('No BillSafe manual backup found in Google Drive');

  const dlResp = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!dlResp.ok) throw new Error('Failed to download Drive backup');

  const zipBytes = new Uint8Array(await dlResp.arrayBuffer());
  return importVaultFromZip(zipBytes, db, { mode: 'merge' });
}
