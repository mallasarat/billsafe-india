import { db, getOrCreateBackupState } from '../../db/schema';
import { exportVaultToZip, importVaultFromZip } from './zipBackup';

const DRIVE_BACKUP_FILENAME = 'billsafe-india-vault.zip';

export interface DriveSyncStatus {
  configured: boolean;
  connected: boolean;
  lastSyncAt?: string;
  fileId?: string;
  message: string;
}

/**
 * Google Drive (drive.file scope) zero-loss sync adapter.
 * Uses user-authorized OAuth access token when VITE_GOOGLE_CLIENT_ID is configured.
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

export async function syncVaultToGoogleDrive(accessToken: string): Promise<DriveSyncStatus> {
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
    throw new Error(`Google Drive upload failed (${resp.status})`);
  }

  const result = (await resp.json()) as { id: string };
  const now = new Date().toISOString();
  await db.reminderBackupState.put({
    ...state,
    driveConnected: true,
    driveFileId: result.id,
    lastDriveSyncAt: now,
  });

  return {
    configured: true,
    connected: true,
    fileId: result.id,
    lastSyncAt: now,
    message: 'Synced encrypted vault archive to Google Drive (drive.file).',
  };
}

export async function restoreVaultFromGoogleDrive(accessToken: string): Promise<number> {
  const listResp = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=name='${DRIVE_BACKUP_FILENAME}' and trashed=false&fields=files(id,name,modifiedTime)`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!listResp.ok) throw new Error('Unable to list Drive backup files');

  const data = (await listResp.json()) as { files?: Array<{ id: string }> };
  const fileId = data.files?.[0]?.id;
  if (!fileId) throw new Error('No BillSafe backup found in Google Drive');

  const dlResp = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!dlResp.ok) throw new Error('Failed to download Drive backup');

  const zipBytes = new Uint8Array(await dlResp.arrayBuffer());
  const summary = await importVaultFromZip(zipBytes, db);
  return summary.purchasesRestored;
}
