import React, { useEffect, useState } from 'react';
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  LogOut,
  Settings2,
  Shield,
  Trash2,
  Upload,
  UserCheck,
} from 'lucide-react';
import { db, getOrCreateBackupState, wipeAllLocalData } from '../../db/schema';
import type { ReminderBackupState } from '../../db/types';
import { exportVaultToZip, importVaultFromZip } from './zipBackup';
import {
  isGoogleDriveConfigured,
  requestGoogleDriveToken,
  restoreVaultFromGoogleDrive,
  syncVaultToGoogleDrive,
} from './googleDriveSync';
import {
  clearRuntimeSupabaseConfig,
  getSupabaseConfig,
  isSupabaseConfigured,
  saveRuntimeSupabaseConfig,
} from '../supabase/supabaseClient';
import {
  fetchSupabaseAuthCapabilities,
  getCurrentSupabaseUser,
  isNativeGoogleBridgeAvailable,
  resendSignupConfirmation,
  signInWithEmail,
  signInWithGoogle,
  signOutSupabase,
  signUpWithEmail,
  subscribeSupabaseAuth,
  type SupabaseAccountInfo,
  type SupabaseAuthCapabilities,
} from '../supabase/supabaseAuth';
import {
  deleteAllCloudVaultData,
  fetchCloudVaultSummary,
  restoreVaultFromSupabase,
  syncVaultToSupabase,
  type CloudVaultSummary,
} from '../supabase/supabaseSync';
import { formatInrFromPaise } from '../../lib/inr';
import { triggerBlobDownload } from '../../lib/download';
import { BackHeader, GlassCard, StatusTag } from '../../components';
import { t } from '../../i18n';

interface SettingsBackupScreenProps {
  backupState: ReminderBackupState;
  enableCloudVaultSync?: boolean;
  enableStorageAttachmentSync?: boolean;
  onStateChanged: () => void | Promise<void>;
  onBack?: () => void;
}

function formatStorageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SettingsBackupScreen: React.FC<SettingsBackupScreenProps> = ({
  backupState,
  enableCloudVaultSync = true,
  enableStorageAttachmentSync = true,
  onStateChanged,
  onBack,
}) => {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [supabaseReady, setSupabaseReady] = useState<boolean>(() => isSupabaseConfigured());
  const [showConfigForm, setShowConfigForm] = useState<boolean>(() => !isSupabaseConfigured());
  const [cfgUrl, setCfgUrl] = useState<string>(() => getSupabaseConfig().url);
  const [cfgAnonKey, setCfgAnonKey] = useState<string>(() => getSupabaseConfig().anonKey);
  const [cfgGoogleClientId, setCfgGoogleClientId] = useState<string>(
    () => getSupabaseConfig().googleWebClientId || '',
  );

  const [supabaseUser, setSupabaseUser] = useState<SupabaseAccountInfo | null>(() =>
    getCurrentSupabaseUser(),
  );
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [pendingConfirmationEmail, setPendingConfirmationEmail] = useState<string | null>(null);
  const [cloudSummary, setCloudSummary] = useState<CloudVaultSummary | null>(null);
  const [authCapabilities, setAuthCapabilities] = useState<SupabaseAuthCapabilities | null>(null);

  useEffect(() => {
    if (!supabaseReady) {
      setSupabaseUser(null);
      setCloudSummary(null);
      setAuthCapabilities(null);
      return;
    }
    let cancelled = false;
    void fetchSupabaseAuthCapabilities().then((caps) => {
      if (!cancelled) setAuthCapabilities(caps);
    });
    const unsub = subscribeSupabaseAuth((user) => {
      setSupabaseUser(user);
      if (!user) {
        setCloudSummary(null);
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [supabaseReady]);

  useEffect(() => {
    if (!supabaseUser || !supabaseReady) return;
    let cancelled = false;
    void fetchCloudVaultSummary(supabaseUser.uid)
      .then((summary) => {
        if (!cancelled) setCloudSummary(summary);
      })
      .catch(() => {
        // Ignore offline/initial summary fetch errors
      });
    return () => {
      cancelled = true;
    };
  }, [supabaseUser, supabaseReady]);

  const handleSaveSupabaseConfig = () => {
    if (!/^https?:\/\/.+/i.test(cfgUrl.trim()) || cfgAnonKey.trim().length < 20) {
      setStatusMessage('Enter a valid Supabase Project URL (https://...) and Anon Public Key.');
      return;
    }
    saveRuntimeSupabaseConfig({
      url: cfgUrl,
      anonKey: cfgAnonKey,
      googleWebClientId: cfgGoogleClientId,
    });
    setSupabaseReady(isSupabaseConfigured());
    setShowConfigForm(false);
    setStatusMessage('Supabase connection saved. Sign in below to sync your vault and receipts.');
  };

  const handleResetSupabaseConfig = () => {
    clearRuntimeSupabaseConfig();
    const envCfg = getSupabaseConfig();
    setCfgUrl(envCfg.url);
    setCfgAnonKey(envCfg.anonKey);
    setCfgGoogleClientId(envCfg.googleWebClientId || '');
    const configured = isSupabaseConfigured();
    setSupabaseReady(configured);
    setShowConfigForm(!configured);
    setSupabaseUser(null);
    setCloudSummary(null);
    setStatusMessage('Cleared custom Supabase project settings.');
  };

  const handleSupabaseSignIn = async (mode: 'signin' | 'signup') => {
    if (!authEmail.trim() || authPassword.length < 6) {
      setStatusMessage('Enter a valid email and a password of at least 6 characters.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'signup') {
        const res = await signUpWithEmail(authEmail, authPassword);
        setAuthPassword('');
        if (res.needsEmailConfirmation) {
          setPendingConfirmationEmail(authEmail.trim());
          setStatusMessage(
            'Account created! Check your inbox to confirm your email, then sign in.',
          );
        } else if (res.account) {
          setPendingConfirmationEmail(null);
          setSupabaseUser(res.account);
          setStatusMessage(`Signed in to Supabase as ${res.account.email || res.account.uid}.`);
        }
      } else {
        const account = await signInWithEmail(authEmail, authPassword);
        setPendingConfirmationEmail(null);
        setSupabaseUser(account);
        setAuthPassword('');
        setStatusMessage(`Signed in to Supabase as ${account.email || account.uid}.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Supabase sign-in failed';
      if (/confirm/i.test(msg) && authEmail.trim()) {
        setPendingConfirmationEmail(authEmail.trim());
      }
      setStatusMessage(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleResendConfirmation = async () => {
    const email = (pendingConfirmationEmail || authEmail).trim();
    if (!email) return;
    setBusy(true);
    try {
      await resendSignupConfirmation(email);
      setStatusMessage(`Confirmation link resent to ${email}.`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to resend confirmation email');
    } finally {
      setBusy(false);
    }
  };

  const handleSupabaseGoogleSignIn = async () => {
    if (authCapabilities && !authCapabilities.googleEnabled) {
      setStatusMessage(
        'Google provider is currently disabled in Supabase Dashboard -> Authentication -> Sign In / Providers. Enable Google there (or use Email + Password above).',
      );
      return;
    }
    if (isNativeGoogleBridgeAvailable() && !getSupabaseConfig().googleWebClientId) {
      setShowConfigForm(true);
      setStatusMessage(
        'Enter your Google OAuth Web Client ID in the Supabase setup form above (or .env VITE_GOOGLE_WEB_CLIENT_ID) to use 1-tap Android Google Sign-In.',
      );
      return;
    }
    setBusy(true);
    try {
      const account = await signInWithGoogle();
      if (account) {
        setSupabaseUser(account);
        setStatusMessage(`Signed in with Google as ${account.email || account.uid}.`);
      } else {
        setStatusMessage('Redirecting to Google Sign-In...');
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Google Sign-In failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSupabaseSync = async () => {
    if (!supabaseUser) return;
    setBusy(true);
    try {
      const res = await syncVaultToSupabase(supabaseUser.uid, {
        includeAttachments: enableStorageAttachmentSync,
      });
      const summary = await fetchCloudVaultSummary(supabaseUser.uid).catch(() => null);
      if (summary) setCloudSummary(summary);
      setStatusMessage(
        `Synced ${res.purchasesSynced} purchases, ${res.deadlinesSynced} deadlines, and ${res.attachmentsSynced} receipt files to Supabase.`,
      );
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Supabase cloud sync failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSupabaseRestore = async () => {
    if (!supabaseUser) return;
    setBusy(true);
    try {
      const res = await restoreVaultFromSupabase(supabaseUser.uid, {
        includeAttachments: enableStorageAttachmentSync,
      });
      const summary = await fetchCloudVaultSummary(supabaseUser.uid).catch(() => null);
      if (summary) setCloudSummary(summary);
      setStatusMessage(
        `Restored ${res.purchasesRestored} purchases, ${res.deadlinesRestored} deadlines, and ${res.attachmentsRestored} receipt files from Supabase.`,
      );
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Supabase cloud restore failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSupabaseSignOut = async () => {
    setBusy(true);
    try {
      await signOutSupabase();
      setSupabaseUser(null);
      setCloudSummary(null);
      setStatusMessage('Signed out of Supabase. Local offline vault remains intact.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Sign-out failed');
    } finally {
      setBusy(false);
    }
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
    setBusy(true);
    try {
      if (supabaseUser && supabaseReady) {
        await deleteAllCloudVaultData(supabaseUser.uid).catch(() => {});
      }
      await wipeAllLocalData(db);
      await getOrCreateBackupState(db);
      setCloudSummary(null);
      setStatusMessage(
        supabaseUser
          ? 'All local IndexedDB, Supabase Postgres rows, and receipt storage files wiped.'
          : 'All local IndexedDB records, photos, and Drive sync metadata wiped.',
      );
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {onBack ? (
        <BackHeader eyebrow="Settings & Privacy" title="Backup & DPDP Vault" onBack={onBack} />
      ) : (
        <div>
          <div className="lab">Settings &amp; Privacy</div>
          <div className="h" style={{ fontSize: 28, fontWeight: 700 }}>
            Backup &amp; DPDP Vault
          </div>
        </div>
      )}

      {statusMessage && <div className="toast-banner">{statusMessage}</div>}

      {/* Supabase Postgres + Storage + Realtime Sync */}
      {enableCloudVaultSync && (
        <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="row-between">
            <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
              Supabase Cloud Vault Sync
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <StatusTag tone={supabaseUser ? 'lime' : supabaseReady ? 'lavender' : 'amber'}>
                {supabaseUser
                  ? 'Live sync active'
                  : supabaseReady
                    ? 'Ready to sign in'
                    : 'Setup needed'}
              </StatusTag>
              <button
                type="button"
                className="pill-btn pill-btn-sm"
                aria-label="Configure Supabase project"
                onClick={() => setShowConfigForm((v) => !v)}
              >
                <Settings2 size={13} />
              </button>
            </div>
          </div>

          <div className="muted">
            Sync structured bills, warranty deadlines, repair history (Postgres), and receipt photos
            / PDFs (<code>receipt-vault</code> Storage · 1 GB free tier) with Row Level Security.
          </div>

          {showConfigForm && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 16,
                background: 'rgba(255, 255, 255, 0.72)',
                border: '1px solid var(--border-glass-strong)',
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 13 }}>
                Connect Supabase Project
              </div>
              <div className="field">
                <label htmlFor="supabase-url">Supabase Project URL</label>
                <input
                  id="supabase-url"
                  type="url"
                  placeholder="https://xyzcompany.supabase.co"
                  value={cfgUrl}
                  onChange={(e) => setCfgUrl(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="supabase-anon-key">Supabase Publishable / Anon Key</label>
                <input
                  id="supabase-anon-key"
                  type="password"
                  placeholder="sb_publishable_... or eyJhbGciOi..."
                  value={cfgAnonKey}
                  onChange={(e) => setCfgAnonKey(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="supabase-google-client">
                  Google OAuth Web Client ID (optional, for 1-tap Android Sign-In)
                </label>
                <input
                  id="supabase-google-client"
                  type="text"
                  placeholder="12345-abc.apps.googleusercontent.com"
                  value={cfgGoogleClientId}
                  onChange={(e) => setCfgGoogleClientId(e.target.value)}
                />
              </div>
              <div className="row-wrap">
                <button
                  type="button"
                  className="pill-btn pill-btn-dark pill-btn-sm"
                  onClick={handleSaveSupabaseConfig}
                >
                  Save Connection
                </button>
                <button
                  type="button"
                  className="pill-btn pill-btn-sm"
                  onClick={handleResetSupabaseConfig}
                >
                  Reset
                </button>
              </div>
            </div>
          )}

          {supabaseReady &&
            (supabaseUser ? (
              <>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '10px 12px',
                    borderRadius: 16,
                    background: 'rgba(255, 255, 255, 0.7)',
                    border: '1px solid var(--border-glass-strong)',
                  }}
                >
                  <UserCheck size={16} color="var(--ink-primary)" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      {supabaseUser.email || supabaseUser.displayName || 'Authenticated User'}
                    </div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {cloudSummary
                        ? `Cloud vault: ${cloudSummary.itemCount} items · ${formatInrFromPaise(cloudSummary.totalAmountMinor)} · ${cloudSummary.attachmentCount} files (${formatStorageSize(cloudSummary.totalStorageBytes)})`
                        : backupState.supabaseLastSyncAt
                          ? `Last synced ${new Date(backupState.supabaseLastSyncAt).toLocaleString()}`
                          : 'Ready to sync'}
                    </div>
                  </div>
                </div>

                <div className="row-wrap">
                  <button
                    type="button"
                    className="pill-btn pill-btn-dark"
                    disabled={busy}
                    onClick={handleSupabaseSync}
                  >
                    <CloudUpload size={14} /> Sync Vault &amp; Receipts
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={busy}
                    onClick={handleSupabaseRestore}
                  >
                    <CloudDownload size={14} /> Restore from Cloud
                  </button>
                  <button
                    type="button"
                    className="pill-btn pill-btn-sm"
                    disabled={busy}
                    onClick={handleSupabaseSignOut}
                  >
                    <LogOut size={13} /> Sign Out
                  </button>
                </div>
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="field">
                  <label htmlFor="supabase-email">Account Email</label>
                  <input
                    id="supabase-email"
                    type="email"
                    placeholder="you@example.com"
                    value={authEmail}
                    onChange={(e) => setAuthEmail(e.target.value)}
                    autoComplete="email"
                  />
                </div>
                <div className="field">
                  <label htmlFor="supabase-password">Password (min 6 chars)</label>
                  <input
                    id="supabase-password"
                    type="password"
                    placeholder="••••••••"
                    value={authPassword}
                    onChange={(e) => setAuthPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                </div>
                <div className="row-wrap">
                  <button
                    type="button"
                    className="pill-btn pill-btn-dark"
                    disabled={busy}
                    onClick={() => handleSupabaseSignIn('signin')}
                  >
                    Sign In to Sync
                  </button>
                  <button
                    type="button"
                    className="pill-btn pill-btn-lime"
                    disabled={busy}
                    onClick={() => handleSupabaseSignIn('signup')}
                  >
                    Create Account
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={busy}
                    onClick={handleSupabaseGoogleSignIn}
                  >
                    Google Sign-In
                  </button>
                  {pendingConfirmationEmail && (
                    <button
                      type="button"
                      className="pill-btn pill-btn-sm"
                      disabled={busy}
                      onClick={handleResendConfirmation}
                    >
                      Resend Confirmation Email
                    </button>
                  )}
                </div>
                {authCapabilities && !authCapabilities.googleEnabled && (
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    Email/Password sign-in is active. To enable Google Sign-In, turn on Google in
                    Supabase Dashboard -&gt; Authentication -&gt; Providers.
                  </div>
                )}
              </div>
            ))}
        </GlassCard>
      )}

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

      {/* DPDP Act Compliance */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 15 }}>
          <Shield size={16} color="var(--ink-primary)" /> Privacy &amp; India DPDP Act Compliance
        </div>
        <div className="muted">
          Local-first by default: bills and receipts stay on your device unless you sign in to sync
          to your private Supabase Postgres &amp; Storage vault.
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
