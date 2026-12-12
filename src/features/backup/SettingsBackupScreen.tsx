import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  HardDrive,
  Lock,
  LogOut,
  Mail,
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
  backupVaultToGoogleDrive,
  isGoogleDriveConfigured,
  requestGoogleDriveToken,
  restoreManualBackupFromGoogleDrive,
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
import { normalizeIndianPhone } from '../auth/LoginScreen';
import {
  deleteAllCloudVaultData,
  fetchCloudVaultSummary,
  restoreVaultFromSupabase,
  syncVaultToSupabase,
  type CloudVaultSummary,
} from '../supabase/supabaseSync';
import { formatInrFromPaise } from '../../lib/inr';
import {
  openBatteryOptimizationSettings,
  sendFeedbackViaGmail,
  triggerBlobDownload,
} from '../../lib/download';
import {
  AVAILABLE_LEAD_DAY_OPTIONS,
  normalizeLeadDays,
  rescheduleAllLocalReminders,
  triggerCalendarFallbackForDeadlines,
  type LocalNotificationsAdapter,
} from '../reminders/notificationScheduler';
import { NotificationPermissionModal } from '../reminders/NotificationPermissionModal';
import {
  inspectStorageStatus,
  requestPersistentStorage,
  type StorageManagerAdapter,
  type StorageStatusSnapshot,
} from './storageSafety';
import {
  APP_LOCK_TIMEOUT_OPTIONS,
  checkBiometricCapability,
  configureAppLock,
  disableAppLock,
  hasAppLockCredentials,
  isValidAppLockPin,
  type BiometricAdapter,
  type BiometricCapability,
} from '../security/appLock';
import {
  getConfiguredSentryDsn,
  syncCrashReportingPreference,
} from '../telemetry/crashReporting';
import { BackHeader, GlassCard, StatusTag } from '../../components';
import { t } from '../../i18n';

interface SettingsBackupScreenProps {
  backupState: ReminderBackupState;
  enableCloudVaultSync?: boolean;
  enableStorageAttachmentSync?: boolean;
  onStateChanged: () => void | Promise<void>;
  onBack?: () => void;
  onOpenNotificationPermission?: () => void;
  onLockNow?: () => void;
  notificationAdapter?: LocalNotificationsAdapter;
  storageAdapter?: StorageManagerAdapter;
  biometricAdapter?: BiometricAdapter;
}

const DEFAULT_FEEDBACK_GMAIL =
  (import.meta.env.VITE_FEEDBACK_GMAIL as string | undefined)?.trim() ||
  'mallasarat200@gmail.com';

const FEEDBACK_CATEGORIES = [
  'App Bug / Not Working',
  'Bill Scan / OCR Extraction',
  'Camera / File Upload',
  'Warranty / Claim Kit PDF',
  'Backup / Cloud Sync',
  'Other Feedback',
] as const;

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
  onOpenNotificationPermission,
  onLockNow,
  notificationAdapter,
  storageAdapter,
  biometricAdapter,
}) => {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showInternalNotifModal, setShowInternalNotifModal] = useState(false);
  const [storageStatus, setStorageStatus] = useState<StorageStatusSnapshot | null>(null);
  const [biometricCap, setBiometricCap] = useState<BiometricCapability | null>(null);
  const [showPinSetup, setShowPinSetup] = useState(false);
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirmDraft, setPinConfirmDraft] = useState('');
  const [pendingLockMode, setPendingLockMode] = useState<'pin' | 'biometric'>(
    backupState.appLockMode ?? 'pin',
  );
  const [pendingLockTimeout, setPendingLockTimeout] = useState<number>(
    backupState.appLockTimeoutSeconds ?? 60,
  );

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
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileName, setProfileName] = useState(backupState.userName ?? '');
  const [profilePhone, setProfilePhone] = useState(backupState.userPhone ?? '');
  const [feedbackCategory, setFeedbackCategory] = useState<string>(FEEDBACK_CATEGORIES[0]);
  const [feedbackProblem, setFeedbackProblem] = useState('');
  const [feedbackIncludeContext, setFeedbackIncludeContext] = useState(true);

  useEffect(() => {
    setProfileName(backupState.userName ?? '');
    setProfilePhone(backupState.userPhone ?? '');
    setPendingLockMode(backupState.appLockMode ?? 'pin');
    setPendingLockTimeout(backupState.appLockTimeoutSeconds ?? 60);
  }, [
    backupState.userName,
    backupState.userPhone,
    backupState.appLockMode,
    backupState.appLockTimeoutSeconds,
  ]);

  useEffect(() => {
    let cancelled = false;
    void inspectStorageStatus(storageAdapter).then((snap) => {
      if (!cancelled) setStorageStatus(snap);
    });
    void checkBiometricCapability(biometricAdapter).then((cap) => {
      if (!cancelled) setBiometricCap(cap);
    });
    return () => {
      cancelled = true;
    };
  }, [storageAdapter, biometricAdapter, backupState.storageCheckedAt]);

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
      triggerBlobDownload(zipBytes, 'billsafe-backup.zip', 'application/zip');
      setStatusMessage('Local ZIP backup exported with all bills, Job Cards, and photos.');
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'ZIP export failed');
    } finally {
      setBusy(false);
    }
  };

  const handleImportZip = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const activeCount = await db.purchases.filter((p) => !p.deletedAt).count();
    if (
      activeCount > 0 &&
      !window.confirm(
        'Supabase is your live sync source of truth. Manual ZIP restore will merge archived items without overwriting newer live records. Continue?',
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await importVaultFromZip(bytes, db, { mode: 'merge' });
      await rescheduleAllLocalReminders({ database: db, adapter: notificationAdapter }).catch(
        () => undefined,
      );
      setStatusMessage(
        `Restored ${res.purchasesRestored} purchases and ${res.attachmentsRestored} attachments${res.skippedOlder > 0 ? ` (${res.skippedOlder} older snapshot record(s) kept at newer live version)` : ''}.`,
      );
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDriveBackup = async () => {
    setBusy(true);
    try {
      const token = await requestGoogleDriveToken();
      const res = await backupVaultToGoogleDrive(token);
      setStatusMessage(res.message);
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Google Drive backup error');
    } finally {
      setBusy(false);
    }
  };

  const handleDriveRestore = async () => {
    const activeCount = await db.purchases.filter((p) => !p.deletedAt).count();
    if (
      activeCount > 0 &&
      !window.confirm(
        'Supabase is your live sync source of truth. Manual Drive restore will merge archived items without overwriting newer live records. Continue?',
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const token = await requestGoogleDriveToken();
      const res = await restoreManualBackupFromGoogleDrive(token);
      await rescheduleAllLocalReminders({ database: db, adapter: notificationAdapter }).catch(
        () => undefined,
      );
      setStatusMessage(
        `Restored ${res.purchasesRestored} items and ${res.attachmentsRestored} attachments from Google Drive manual backup.`,
      );
      await onStateChanged();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Google Drive restore error');
    } finally {
      setBusy(false);
    }
  };

  const handleDpdpDeleteAll = async () => {
    const confirmPrompt = supabaseUser
      ? `This permanently deletes ONLY your local device records and your cloud vault for ${supabaseUser.email || supabaseUser.uid}. Other users are never affected. Continue?`
      : t('settings.dpdpConfirm');
    if (!window.confirm(confirmPrompt)) return;
    setBusy(true);
    let cloudError: string | null = null;
    try {
      if (supabaseUser && supabaseReady) {
        try {
          await deleteAllCloudVaultData(supabaseUser.uid);
        } catch (err) {
          cloudError = err instanceof Error ? err.message : 'Unable to delete cloud data.';
        }
      }
      await wipeAllLocalData(db);
      await getOrCreateBackupState(db);
      setCloudSummary(
        supabaseUser && !cloudError
          ? { itemCount: 0, totalAmountMinor: 0, attachmentCount: 0, totalStorageBytes: 0 }
          : null,
      );
      if (cloudError) {
        setStatusMessage(
          `Your local device data was wiped, but your cloud vault could not be deleted: ${cloudError}`,
        );
      } else {
        setStatusMessage(
          supabaseUser
            ? `Deleted all local device data and cloud records/files for ${supabaseUser.email || supabaseUser.uid} only.`
            : 'All local IndexedDB records, photos, and sync metadata on this device were wiped.',
        );
      }
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = profileName.trim();
    if (trimmedName.length < 2) {
      setStatusMessage('Please enter a valid full name (at least 2 characters).');
      return;
    }
    const normalizedPhone = normalizeIndianPhone(profilePhone);
    if (!normalizedPhone) {
      setStatusMessage('Please enter a valid 10-digit phone number.');
      return;
    }
    setBusy(true);
    try {
      const latest = await getOrCreateBackupState(db);
      await db.reminderBackupState.put({
        ...latest,
        userName: trimmedName,
        userPhone: normalizedPhone,
        loggedInAt: latest.loggedInAt || new Date().toISOString(),
      });
      setEditingProfile(false);
      setStatusMessage('Account details updated.');
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleAppLogout = async () => {
    setBusy(true);
    try {
      const latest = await getOrCreateBackupState(db);
      await db.reminderBackupState.put({
        ...latest,
        userName: undefined,
        userPhone: undefined,
        loggedInAt: undefined,
      });
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleSendFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    const details = feedbackProblem.trim();
    if (details.length < 5) {
      setStatusMessage('Please describe what the problem is (at least 5 characters).');
      return;
    }
    const targetEmail = DEFAULT_FEEDBACK_GMAIL;
    const isAndroidNative = Boolean(
      (window as unknown as { BillSafeNative?: { sendFeedbackGmail?: unknown } }).BillSafeNative
        ?.sendFeedbackGmail,
    );
    const totalItems = await db.purchases.filter((p) => !p.deletedAt).count().catch(() => 0);

    const subject = `[BillSafe Feedback] ${feedbackCategory}`;
    const bodyLines = [
      `Problem Type: ${feedbackCategory}`,
      '',
      "What's the problem:",
      details,
    ];

    if (feedbackIncludeContext) {
      bodyLines.push(
        '',
        '--- App Details ---',
        'App: BillSafe',
        `User: ${backupState.userName || 'Not set'}`,
        `Phone: ${backupState.userPhone || 'Not provided'}`,
        `Platform: ${isAndroidNative ? 'Android App' : 'Web / PWA'}`,
        `Saved Items: ${totalItems}`,
        `Timestamp: ${new Date().toISOString()}`,
      );
    }

    const mode = sendFeedbackViaGmail({
      toEmail: targetEmail,
      subject,
      body: bodyLines.join('\n'),
    });
    setFeedbackProblem('');
    setStatusMessage(
      mode === 'native'
        ? `Opening Gmail to send your problem report to ${targetEmail}.`
        : `Opening Gmail compose for ${targetEmail}.`,
    );
  };

  const remindersEnabled = backupState.remindersEnabled !== false;
  const consumableNudgesEnabled = backupState.consumableNudgesEnabled !== false;
  const activeLeadDays = normalizeLeadDays(backupState.reminderLeadDays);
  const permStatus = backupState.reminderPermissionStatus ?? 'unknown';

  const handleToggleRemindersEnabled = async () => {
    setBusy(true);
    try {
      const latest = await getOrCreateBackupState(db);
      const nextEnabled = !(latest.remindersEnabled !== false);
      await db.reminderBackupState.put({
        ...latest,
        remindersEnabled: nextEnabled,
      });
      const res = await rescheduleAllLocalReminders({
        database: db,
        adapter: notificationAdapter,
      });
      if (!nextEnabled) {
        setStatusMessage('Local warranty & service reminders paused.');
      } else if (res.status === 'permission_required') {
        setStatusMessage(
          'Reminders turned on — grant notification permission or use Calendar fallback below.',
        );
      } else {
        setStatusMessage(
          `Reminders active — ${res.scheduledCount} local alert(s) scheduled.`,
        );
      }
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleConsumableNudges = async () => {
    setBusy(true);
    try {
      const latest = await getOrCreateBackupState(db);
      const nextValue = !(latest.consumableNudgesEnabled !== false);
      await db.reminderBackupState.put({
        ...latest,
        consumableNudgesEnabled: nextValue,
      });
      const res = await rescheduleAllLocalReminders({
        database: db,
        adapter: notificationAdapter,
      });
      setStatusMessage(
        nextValue
          ? `Consumable & service reorder nudges enabled (${res.scheduledCount} total alerts scheduled).`
          : 'Consumable & service reorder nudges disabled.',
      );
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLeadDay = async (day: number) => {
    const currentlySelected = activeLeadDays.includes(day);
    if (currentlySelected && activeLeadDays.length <= 1) {
      setStatusMessage('Keep at least one reminder lead time selected.');
      return;
    }
    const nextLeads = currentlySelected
      ? activeLeadDays.filter((d) => d !== day)
      : [...activeLeadDays, day].sort((a, b) => b - a);
    setBusy(true);
    try {
      const latest = await getOrCreateBackupState(db);
      await db.reminderBackupState.put({
        ...latest,
        reminderLeadDays: nextLeads,
      });
      const res = await rescheduleAllLocalReminders({
        database: db,
        adapter: notificationAdapter,
      });
      setStatusMessage(
        `Reminder lead times updated (${nextLeads.map((d) => `${d}d`).join(', ')}) · ${res.scheduledCount} alert(s) scheduled.`,
      );
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleCalendarFallbackExport = async () => {
    setBusy(true);
    try {
      const [purchases, deadlines] = await Promise.all([
        db.purchases.toArray(),
        db.deadlines.toArray(),
      ]);
      const mode = triggerCalendarFallbackForDeadlines(purchases, deadlines);
      setStatusMessage(
        mode === 'none'
          ? 'No active deadlines yet — add a purchase first to export calendar reminders.'
          : mode === 'ics'
            ? 'Exported billsafe-deadlines.ics to your device as a calendar reminder fallback.'
            : 'Opened your Calendar to save your upcoming deadline.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleOpenBatterySettings = () => {
    const opened = openBatteryOptimizationSettings();
    setStatusMessage(
      opened
        ? 'Opened Android battery optimization settings — set BillSafe to Unrestricted so alerts fire reliably.'
        : 'On Android devices, open Settings -> Apps -> BillSafe -> Battery -> Unrestricted to prevent missed alerts.',
    );
  };

  const keepOriginalImages = Boolean(backupState.keepOriginalImages);
  const appLockEnabled = Boolean(backupState.appLockEnabled) && hasAppLockCredentials(backupState);
  const crashReportingEnabled = Boolean(backupState.crashReportingEnabled);
  const sentryDsnConfigured = Boolean(getConfiguredSentryDsn());

  const handleToggleCrashReporting = async () => {
    setBusy(true);
    try {
      const latest = await getOrCreateBackupState(db);
      const nextEnabled = !latest.crashReportingEnabled;
      await db.reminderBackupState.put({
        ...latest,
        crashReportingEnabled: nextEnabled,
      });
      const syncResult = await syncCrashReportingPreference({
        enabled: nextEnabled,
      });
      if (!nextEnabled) {
        setStatusMessage('Anonymous crash reporting disabled.');
      } else if (syncResult.reason === 'missing_dsn') {
        setStatusMessage(
          'Crash reporting opt-in saved (no VITE_SENTRY_DSN configured in this build, so nothing is transmitted).',
        );
      } else {
        setStatusMessage(
          'Anonymous crash reporting enabled (PII, receipt images, GSTINs & personal data scrubbed).',
        );
      }
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleRequestPersistentStorage = async () => {
    setBusy(true);
    try {
      const snap = await requestPersistentStorage({
        database: db,
        storageAdapter,
      });
      setStorageStatus(snap);
      if (!snap.supported) {
        setStatusMessage(
          'Persistent Storage API is unavailable in this environment; keep regular ZIP backups.',
        );
      } else if (snap.persisted) {
        setStatusMessage(
          'Persistent storage granted — IndexedDB vault is protected from automatic eviction.',
        );
      } else {
        setStatusMessage(
          'Browser kept best-effort storage for now. Export ZIP backups or install BillSafe as an app.',
        );
      }
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleKeepOriginalImages = async () => {
    setBusy(true);
    try {
      const latest = await getOrCreateBackupState(db);
      const next = !latest.keepOriginalImages;
      await db.reminderBackupState.put({
        ...latest,
        keepOriginalImages: next,
      });
      setStatusMessage(
        next
          ? 'Retaining original uncompressed receipt photos on save & cloud upload.'
          : 'Client-side compression active (max 1600px JPEG 82%) before saving & cloud upload.',
      );
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAppLock = async () => {
    if (appLockEnabled) {
      setBusy(true);
      try {
        await disableAppLock(db);
        setShowPinSetup(false);
        setPinDraft('');
        setPinConfirmDraft('');
        setStatusMessage('App Lock turned off.');
        await onStateChanged();
      } finally {
        setBusy(false);
      }
      return;
    }

    if (backupState.appLockPinHash && backupState.appLockPinSalt) {
      setBusy(true);
      try {
        await configureAppLock({
          database: db,
          mode: pendingLockMode,
          timeoutSeconds: pendingLockTimeout,
        });
        setStatusMessage('App Lock enabled.');
        await onStateChanged();
      } finally {
        setBusy(false);
      }
      return;
    }

    setShowPinSetup(true);
  };

  const handleSaveAppLockPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidAppLockPin(pinDraft)) {
      setStatusMessage('App Lock PIN must be 4 to 8 numeric digits.');
      return;
    }
    if (pinDraft.trim() !== pinConfirmDraft.trim()) {
      setStatusMessage('PIN confirmation does not match.');
      return;
    }
    setBusy(true);
    try {
      await configureAppLock({
        database: db,
        pin: pinDraft,
        mode: pendingLockMode,
        timeoutSeconds: pendingLockTimeout,
      });
      setPinDraft('');
      setPinConfirmDraft('');
      setShowPinSetup(false);
      setStatusMessage(
        pendingLockMode === 'biometric'
          ? 'App Lock enabled with salted PIN hash & biometric unlock.'
          : 'App Lock enabled with salted PIN hash.',
      );
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleChangeAppLockMode = async (mode: 'pin' | 'biometric') => {
    setPendingLockMode(mode);
    if (!appLockEnabled) return;
    setBusy(true);
    try {
      await configureAppLock({
        database: db,
        mode,
        timeoutSeconds: pendingLockTimeout,
      });
      setStatusMessage(
        mode === 'biometric'
          ? 'App Lock updated to Biometric + PIN fallback.'
          : 'App Lock updated to PIN only.',
      );
      await onStateChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleChangeAppLockTimeout = async (seconds: number) => {
    setPendingLockTimeout(seconds);
    const latest = await getOrCreateBackupState(db);
    await db.reminderBackupState.put({
      ...latest,
      appLockTimeoutSeconds: seconds,
    });
    setStatusMessage(
      seconds === 0
        ? 'App Lock set to lock immediately on resume.'
        : `App Lock resume timeout set to ${seconds} seconds.`,
    );
    await onStateChanged();
  };

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {onBack ? (
        <BackHeader eyebrow="Settings & Privacy" title="Backup & Privacy Vault" onBack={onBack} />
      ) : (
        <div>
          <div className="lab">Settings &amp; Privacy</div>
          <div className="h" style={{ fontSize: 28, fontWeight: 700 }}>
            Backup &amp; Privacy Vault
          </div>
        </div>
      )}

      {statusMessage && <div className="toast-banner">{statusMessage}</div>}

      {/* Device Account Profile */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="row-between">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <UserCheck size={17} color="var(--ink-primary)" />
            <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
              Account Credentials
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="pill-btn pill-btn-sm"
              onClick={() => setEditingProfile((v) => !v)}
            >
              {editingProfile ? 'Cancel' : 'Edit'}
            </button>
            <button
              type="button"
              className="pill-btn pill-btn-sm"
              aria-label="Log out"
              disabled={busy}
              onClick={handleAppLogout}
            >
              <LogOut size={13} /> Log out
            </button>
          </div>
        </div>

        {editingProfile ? (
          <form onSubmit={handleSaveProfile} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="field">
              <label htmlFor="profile-name">Full Name</label>
              <input
                id="profile-name"
                type="text"
                required
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="profile-phone">Phone Number</label>
              <input
                id="profile-phone"
                type="tel"
                required
                value={profilePhone}
                onChange={(e) => setProfilePhone(e.target.value)}
              />
            </div>
            <button type="submit" className="pill-btn pill-btn-dark pill-btn-sm" disabled={busy}>
              Save Profile
            </button>
          </form>
        ) : (
          <div style={{ fontSize: 13.5 }}>
            <div style={{ fontWeight: 700 }}>{backupState.userName || 'Not set'}</div>
            <div className="muted">{backupState.userPhone || 'No phone number'}</div>
          </div>
        )}
      </GlassCard>

      {/* Warranty & Consumable Local Notifications */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row-between">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Bell size={17} color="var(--ink-primary)" />
            <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
              Warranty &amp; Reorder Reminders
            </div>
          </div>
          <StatusTag
            tone={
              !remindersEnabled
                ? 'amber'
                : permStatus === 'granted'
                  ? 'mint'
                  : permStatus === 'calendar_fallback'
                    ? 'lavender'
                    : permStatus === 'denied'
                      ? 'coral'
                      : 'amber'
            }
          >
            {!remindersEnabled
              ? 'Paused'
              : permStatus === 'granted'
                ? 'Active'
                : permStatus === 'calendar_fallback'
                  ? 'Calendar Fallback'
                  : permStatus === 'denied'
                    ? 'Denied'
                    : 'Setup Needed'}
          </StatusTag>
        </div>

        <div className="muted">
          Offline alerts before warranty expiry and nudges for RO filters, AC service, and renewals.
        </div>

        <div className="row-between" style={{ gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              Local Warranty &amp; Expiry Alerts
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Automatically rescheduled when bills change or after app updates
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={remindersEnabled}
            aria-label="Enable local warranty and expiry alerts"
            className="glass-switch"
            disabled={busy}
            onClick={handleToggleRemindersEnabled}
          >
            <span className="glass-switch-knob" />
          </button>
        </div>

        <div className="row-between" style={{ gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              Consumable &amp; Service Reorder Nudges
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Remind when periodic filter replacements or AMC services come due
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={consumableNudgesEnabled}
            aria-label="Enable consumable and service reorder nudges"
            className="glass-switch"
            disabled={busy || !remindersEnabled}
            onClick={handleToggleConsumableNudges}
          >
            <span className="glass-switch-knob" />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            Lead-time alerts (days before expiry)
          </div>
          <div className="row-wrap" style={{ gap: 8 }}>
            {AVAILABLE_LEAD_DAY_OPTIONS.map((day) => {
              const selected = activeLeadDays.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={selected}
                  disabled={busy || !remindersEnabled}
                  className={`chip ${selected ? 'active' : ''}`}
                  style={{ minHeight: 38, padding: '0 13px', fontSize: 12.5 }}
                  onClick={() => handleToggleLeadDay(day)}
                >
                  {day}d before
                </button>
              );
            })}
          </div>
        </div>

        <div className="row-wrap">
          <button
            type="button"
            className="pill-btn pill-btn-dark pill-btn-sm"
            disabled={busy}
            onClick={() => {
              if (onOpenNotificationPermission) {
                onOpenNotificationPermission();
              } else {
                setShowInternalNotifModal(true);
              }
            }}
          >
            <Bell size={13} />{' '}
            {permStatus === 'granted' ? 'Review Alert Permission' : 'Enable Alert Permission'}
          </button>
          <button
            type="button"
            className="pill-btn pill-btn-sm"
            disabled={busy}
            onClick={handleCalendarFallbackExport}
          >
            <Calendar size={13} /> Calendar Fallback
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 16,
            background: 'rgba(255, 224, 130, 0.32)',
            border: '1px solid rgba(180, 120, 0, 0.25)',
            fontSize: 12.5,
          }}
        >
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <AlertTriangle size={15} style={{ marginTop: 2, flex: 'none' }} color="#92400e" />
            <div>
              <strong>Battery-Saver Restriction Notice:</strong> On Xiaomi (MIUI/HyperOS), Samsung,
              OnePlus, Oppo/Realme, and Vivo phones, aggressive battery savers can delay background
              warranty alerts. Set BillSafe to <strong>Unrestricted</strong> in Android battery
              settings.
            </div>
          </div>
          <button
            type="button"
            className="pill-btn pill-btn-sm"
            style={{ alignSelf: 'flex-start' }}
            onClick={handleOpenBatterySettings}
          >
            Open Android Battery Settings
          </button>
        </div>
      </GlassCard>

      {/* Feedback & Problem Report connected to Gmail */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="row-between">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Mail size={17} color="var(--ink-primary)" />
            <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
              Send Feedback
            </div>
          </div>
          <StatusTag tone="lavender">Gmail</StatusTag>
        </div>

        <div className="muted">
          Let us know what problem you faced or what isn&apos;t working. Sends directly via Gmail.
        </div>

        <form onSubmit={handleSendFeedback} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="field">
            <label htmlFor="feedback-category">Problem Type</label>
            <select
              id="feedback-category"
              value={feedbackCategory}
              onChange={(e) => setFeedbackCategory(e.target.value)}
            >
              {FEEDBACK_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="feedback-problem">What&apos;s the problem?</label>
            <textarea
              id="feedback-problem"
              rows={3}
              placeholder="Describe what went wrong, which screen you were on, and what you expected..."
              value={feedbackProblem}
              onChange={(e) => setFeedbackProblem(e.target.value)}
            />
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12.5,
              color: 'var(--ink-secondary)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={feedbackIncludeContext}
              onChange={(e) => setFeedbackIncludeContext(e.target.checked)}
            />
            <span>Include account name, phone &amp; app diagnostics</span>
          </label>

          <div
            className="text-wrap"
            style={{
              fontSize: 12,
              color: 'var(--ink-secondary)',
            }}
          >
            Connected to Gmail: <strong>{DEFAULT_FEEDBACK_GMAIL}</strong>
          </div>

          <button type="submit" className="pill-btn pill-btn-dark">
            <Mail size={14} /> Send Feedback via Gmail
          </button>
        </form>
      </GlassCard>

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

      {/* Manual Backup & Restore (ZIP & Google Drive) */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
          {t('settings.backupTitle')}
        </div>
        <div className="muted">
          Manual archive snapshots for extra safety. Supabase handles live multi-device sync;
          manual restore merges older backups without overwriting newer live records.
        </div>

        <div className="row-wrap">
          <button
            type="button"
            className="pill-btn pill-btn-dark"
            disabled={busy}
            onClick={handleDriveBackup}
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
            Restore Manual Backup
          </button>
        </div>

        {!isGoogleDriveConfigured() && (
          <div className="muted">
            Note: Set <code>VITE_GOOGLE_CLIENT_ID</code> to enable manual Google Drive{' '}
            <code>drive.file</code> backup/restore. Local ZIP export/restore works 100% offline right now.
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

        {(backupState.lastZipExportAt || backupState.lastDriveSyncAt) && (
          <div className="muted" style={{ fontSize: 12 }}>
            {backupState.lastZipExportAt
              ? `Last ZIP export: ${new Date(backupState.lastZipExportAt).toLocaleString()}`
              : ''}
            {backupState.lastZipExportAt && backupState.lastDriveSyncAt ? ' · ' : ''}
            {backupState.lastDriveSyncAt
              ? `Last Drive backup: ${new Date(backupState.lastDriveSyncAt).toLocaleString()}`
              : ''}
          </div>
        )}
      </GlassCard>

      {/* Storage Safety & Client-Side Compression */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row-between">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <HardDrive size={17} color="var(--ink-primary)" />
            <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
              Storage Safety &amp; Image Compression
            </div>
          </div>
          <StatusTag
            tone={
              storageStatus?.persisted || backupState.storagePersisted
                ? 'mint'
                : storageStatus?.supported === false
                  ? 'lavender'
                  : 'amber'
            }
          >
            {storageStatus?.persisted || backupState.storagePersisted
              ? 'Persistent'
              : storageStatus?.supported === false
                ? 'Unavailable'
                : 'Best-Effort'}
          </StatusTag>
        </div>

        <div className="muted" style={{ fontSize: 12.5 }}>
          {storageStatus?.persisted || backupState.storagePersisted
            ? 'IndexedDB vault is marked persistent so the OS will not auto-evict your bills.'
            : 'Request persistent storage to prevent the browser or OS from clearing local IndexedDB under low-disk pressure.'}
          {storageStatus?.usageBytes !== undefined
            ? ` · ${formatStorageSize(storageStatus.usageBytes)}${
                storageStatus.quotaBytes
                  ? ` of ${formatStorageSize(storageStatus.quotaBytes)} used`
                  : ' used'
              }`
            : ''}
        </div>

        <div className="row-wrap">
          <button
            type="button"
            className="pill-btn pill-btn-sm"
            disabled={busy}
            onClick={handleRequestPersistentStorage}
          >
            <HardDrive size={13} /> Request Persistent Storage
          </button>
        </div>

        <div className="row-between" style={{ gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              Keep Original Uncompressed Images
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Off by default: photos are compressed (max 1600px, JPEG 82%) before saving and before
              Supabase upload. Turn on only to keep raw originals.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={keepOriginalImages}
            aria-label="Keep original uncompressed images"
            className="glass-switch"
            disabled={busy}
            onClick={handleToggleKeepOriginalImages}
          >
            <span className="glass-switch-knob" />
          </button>
        </div>
      </GlassCard>

      {/* Optional App Lock (Salted PIN Hash + Biometric) */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row-between">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Lock size={17} color="var(--ink-primary)" />
            <div className="h" style={{ fontWeight: 700, fontSize: 16 }}>
              App Lock (PIN &amp; Biometrics)
            </div>
          </div>
          <StatusTag tone={appLockEnabled ? 'mint' : 'lavender'}>
            {appLockEnabled
              ? backupState.appLockMode === 'biometric'
                ? 'Biometric + PIN'
                : 'PIN Active'
              : 'Off'}
          </StatusTag>
        </div>

        <div className="row-between" style={{ gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              Require Unlock on App Resume
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              PIN is stored only as a salted cryptographic hash — never plain text.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={appLockEnabled}
            aria-label="Enable App Lock"
            className="glass-switch"
            disabled={busy}
            onClick={handleToggleAppLock}
          >
            <span className="glass-switch-knob" />
          </button>
        </div>

        {(appLockEnabled || showPinSetup) && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontWeight: 700, fontSize: 13 }}>Unlock Method</div>
              <div className="row-wrap" style={{ gap: 8 }}>
                <button
                  type="button"
                  aria-pressed={pendingLockMode === 'pin'}
                  className={`chip ${pendingLockMode === 'pin' ? 'active' : ''}`}
                  style={{ minHeight: 38, padding: '0 13px', fontSize: 12.5 }}
                  disabled={busy}
                  onClick={() => handleChangeAppLockMode('pin')}
                >
                  PIN Only
                </button>
                <button
                  type="button"
                  aria-pressed={pendingLockMode === 'biometric'}
                  className={`chip ${pendingLockMode === 'biometric' ? 'active' : ''}`}
                  style={{ minHeight: 38, padding: '0 13px', fontSize: 12.5 }}
                  disabled={busy || (biometricCap !== null && !biometricCap.available)}
                  onClick={() => handleChangeAppLockMode('biometric')}
                >
                  Biometric + PIN
                </button>
              </div>
              {biometricCap && !biometricCap.available && biometricCap.reason && (
                <div className="muted" style={{ fontSize: 11.5 }}>
                  {biometricCap.reason}
                </div>
              )}
            </div>

            <div className="field">
              <label htmlFor="app-lock-timeout">Lock timeout on app resume</label>
              <select
                id="app-lock-timeout"
                value={String(pendingLockTimeout)}
                disabled={busy}
                onChange={(e) => handleChangeAppLockTimeout(Number(e.target.value))}
              >
                {APP_LOCK_TIMEOUT_OPTIONS.map((opt) => (
                  <option key={opt.seconds} value={opt.seconds}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}

        {showPinSetup && (
          <form
            onSubmit={handleSaveAppLockPin}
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
              {backupState.appLockPinHash ? 'Change App Lock PIN' : 'Set 4–8 Digit App Lock PIN'}
            </div>
            <div className="field">
              <label htmlFor="setup-pin">New PIN (4–8 digits)</label>
              <input
                id="setup-pin"
                type="password"
                inputMode="numeric"
                maxLength={8}
                placeholder="Enter 4–8 digit PIN"
                value={pinDraft}
                onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, ''))}
              />
            </div>
            <div className="field">
              <label htmlFor="setup-pin-confirm">Confirm PIN</label>
              <input
                id="setup-pin-confirm"
                type="password"
                inputMode="numeric"
                maxLength={8}
                placeholder="Re-enter PIN"
                value={pinConfirmDraft}
                onChange={(e) => setPinConfirmDraft(e.target.value.replace(/\D/g, ''))}
              />
            </div>
            <div className="row-wrap">
              <button type="submit" className="pill-btn pill-btn-dark pill-btn-sm" disabled={busy}>
                Save PIN &amp; Enable Lock
              </button>
              <button
                type="button"
                className="pill-btn pill-btn-sm"
                onClick={() => {
                  setShowPinSetup(false);
                  setPinDraft('');
                  setPinConfirmDraft('');
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {appLockEnabled && (
          <div className="row-wrap">
            <button
              type="button"
              className="pill-btn pill-btn-sm"
              disabled={busy}
              onClick={() => setShowPinSetup((v) => !v)}
            >
              Change PIN
            </button>
            {onLockNow && (
              <button
                type="button"
                className="pill-btn pill-btn-dark pill-btn-sm"
                disabled={busy}
                onClick={onLockNow}
              >
                <Lock size={13} /> Lock Vault Now
              </button>
            )}
          </div>
        )}
      </GlassCard>

      {/* Privacy & Data Controls */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row-between">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 15 }}>
            <Shield size={16} color="var(--ink-primary)" /> Privacy &amp; Data Controls
          </div>
          <StatusTag
            tone={
              !crashReportingEnabled
                ? 'lavender'
                : sentryDsnConfigured
                  ? 'mint'
                  : 'amber'
            }
          >
            {!crashReportingEnabled
              ? 'Diagnostics Off'
              : sentryDsnConfigured
                ? 'Diagnostics Active'
                : 'Opted In (No DSN)'}
          </StatusTag>
        </div>

        <div className="muted">
          Local-first by default: bills and receipts stay on your device unless you sign in to sync
          to your private Supabase Postgres &amp; Storage vault.
        </div>

        <div className="row-between" style={{ gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
              Anonymous Crash Reporting (Opt-in)
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Off by default. When enabled, sends app crash stack traces with receipt images, store/product
              names, GSTINs, emails, and phone numbers scrubbed.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={crashReportingEnabled}
            aria-label="Enable anonymous crash reporting"
            className="glass-switch"
            disabled={busy}
            onClick={handleToggleCrashReporting}
          >
            <span className="glass-switch-knob" />
          </button>
        </div>

        <div style={{ fontSize: 12.5 }}>
          <strong>{t('settings.grievanceLabel')}:</strong> grievance@billsafe.in
        </div>
        <button
          type="button"
          className="pill-btn pill-btn-coral pill-btn-sm"
          style={{ alignSelf: 'flex-start' }}
          disabled={busy}
          onClick={handleDpdpDeleteAll}
        >
          <Trash2 size={13} /> {t('settings.dpdpDelete')}
        </button>
      </GlassCard>

      <NotificationPermissionModal
        open={showInternalNotifModal}
        leadDays={activeLeadDays}
        adapter={notificationAdapter}
        onClose={() => setShowInternalNotifModal(false)}
        onCompleted={async (msg) => {
          setStatusMessage(msg);
          await onStateChanged();
        }}
      />
    </div>
  );
};
