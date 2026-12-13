import React, { useCallback, useEffect, useState } from 'react';
import { db, getOrCreateBackupState } from '../db/schema';
import type {
  AttachmentBlob,
  Deadline,
  PurchaseRecord,
  ReminderBackupState,
  RepairHandover,
  ServiceLog,
} from '../db/types';
import {
  applyRemoteBrandCatalogOverrides,
  ensureBrandCatalogSeeded,
} from '../features/claims/brandCatalog';
import { consumeWebShareTargetPayload } from '../features/capture/imageCompression';
import { OnboardingWizard } from '../features/vault/OnboardingWizard';
import { SplashLandingScreen } from '../features/vault/SplashLandingScreen';
import { DashboardScreen } from '../features/vault/DashboardScreen';
import { VaultListScreen, type VaultFilter } from '../features/vault/VaultListScreen';
import { CaptureVerifyScreen } from '../features/capture/CaptureVerifyScreen';
import { ItemHubScreen, type ItemHubSubView } from '../features/vault/ItemHubScreen';
import { SettingsBackupScreen } from '../features/backup/SettingsBackupScreen';
import { LoginScreen } from '../features/auth/LoginScreen';
import { subscribeSupabaseAuth } from '../features/supabase/supabaseAuth';
import {
  enqueueUnsyncedLocalRecords,
  runBidirectionalSync,
} from '../features/supabase/syncEngine';
import {
  backgroundSyncPurchaseToSupabase,
  subscribeToCloudVaultChanges,
} from '../features/supabase/supabaseSync';
import {
  DEFAULT_APP_CONFIG,
  refreshSupabaseAppConfig,
  type BillSafeAppConfig,
} from '../features/supabase/supabaseConfig';
import { App as CapacitorApp } from '@capacitor/app';
import {
  APP_REMINDER_BUILD_VERSION,
  rescheduleAllLocalReminders,
} from '../features/reminders/notificationScheduler';
import { NotificationPermissionModal } from '../features/reminders/NotificationPermissionModal';
import {
  computeBackupReminderStatus,
  dismissBackupReminderForNow,
  getOldestPurchaseCreatedAt,
  requestPersistentStorage,
} from '../features/backup/storageSafety';
import {
  hasAppLockCredentials,
  shouldLockOnResume,
} from '../features/security/appLock';
import { AppLockGateModal } from '../features/security/AppLockGateModal';
import {
  CrashErrorBoundary,
  syncCrashReportingPreference,
} from '../features/telemetry/crashReporting';
import {
  BottomNav,
  CategoryTile,
  GlassBackdrop,
  GlassCard,
  StatusTag,
  type NavTabId,
} from '../components';

type ActiveTab = 'shield' | 'vault' | 'capture' | 'claims' | 'settings';

interface NativeSharedPayload {
  title?: string;
  text?: string;
  files?: Array<{ name: string; type: string; base64: string }>;
}

function filesFromNativePayload(payload: NativeSharedPayload): File[] {
  const out: File[] = [];
  for (const item of payload.files || []) {
    try {
      const bin = atob(item.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      out.push(
        new File([bytes], item.name || 'shared-bill', {
          type: item.type || 'application/octet-stream',
        }),
      );
    } catch {
      // Skip malformed entry safely
    }
  }
  return out;
}

interface AppProps {
  landingDurationMs?: number;
}

export const App: React.FC<AppProps> = ({ landingDurationMs }) => {
  const [tab, setTab] = useState<ActiveTab>('shield');
  const [vaultFilter, setVaultFilter] = useState<VaultFilter>('all');
  const [selectedPurchaseId, setSelectedPurchaseId] = useState<string | null>(null);
  const [itemInitialSubView, setItemInitialSubView] = useState<ItemHubSubView>('overview');
  const [showLanding, setShowLanding] = useState(true);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);

  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [deadlines, setDeadlines] = useState<Deadline[]>([]);
  const [attachments, setAttachments] = useState<AttachmentBlob[]>([]);
  const [handovers, setHandovers] = useState<RepairHandover[]>([]);
  const [serviceLogs, setServiceLogs] = useState<ServiceLog[]>([]);
  const [backupState, setBackupState] = useState<ReminderBackupState>({
    id: 'singleton',
    driveConnected: false,
    forwardingEmail: 'vault-loading@billsafe.in',
    onboardingCompleted: true,
  });

  const [sharedFiles, setSharedFiles] = useState<File[] | undefined>(undefined);
  const [sharedNote, setSharedNote] = useState<string | undefined>(undefined);
  const [supabaseUid, setSupabaseUid] = useState<string | null>(null);
  const [supabaseConfigVersion, setSupabaseConfigVersion] = useState(0);
  const [appConfig, setAppConfig] = useState<BillSafeAppConfig>(DEFAULT_APP_CONFIG);
  const [showNotificationModal, setShowNotificationModal] = useState(false);
  const [isVaultLocked, setIsVaultLocked] = useState(false);
  const autoRestoredUidRef = React.useRef<string | null>(null);
  const startupRescheduledRef = React.useRef(false);
  const startupLockCheckedRef = React.useRef(false);
  const startupStorageRequestedRef = React.useRef(false);
  const storageRequestedForUidRef = React.useRef<string | null>(null);
  const backgroundedAtRef = React.useRef<number | null>(null);
  const biometricPromptActiveRef = React.useRef(false);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const loadAll = useCallback(async () => {
    try {
      await ensureBrandCatalogSeeded();
      const [p, d, a, h, s, b] = await Promise.all([
        db.purchases.orderBy('createdAt').reverse().toArray(),
        db.deadlines.toArray(),
        db.attachments.toArray(),
        db.handovers.orderBy('createdAt').reverse().toArray(),
        db.serviceLogs.toArray(),
        getOrCreateBackupState(db),
      ]);
      setPurchases(p.filter((item) => !item.deletedAt));
      setDeadlines(d.filter((item) => !item.deletedAt));
      setAttachments(a.filter((item) => !item.deletedAt));
      setHandovers(h.filter((item) => !item.deletedAt));
      setServiceLogs(s.filter((item) => !item.deletedAt));
      setBackupState(b);
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    // Check Android TWA / PWA Web Share Target payload
    if (window.location.search.includes('share-target=1')) {
      consumeWebShareTargetPayload().then((payload) => {
        if (payload) {
          setSharedFiles(payload.files);
          setSharedNote(payload.title || payload.text);
          setShowLanding(false);
          setShowOnboarding(false);
          setTab('capture');
          window.history.replaceState({}, '', '/');
        }
      });
    }

    // Check Capacitor native Android Share Sheet payload
    const applyNativeShare = (payload: NativeSharedPayload | undefined) => {
      if (!payload || !payload.files?.length) return;
      const files = filesFromNativePayload(payload);
      if (files.length === 0) return;
      setSharedFiles(files);
      setSharedNote(payload.title || payload.text);
      setSelectedPurchaseId(null);
      setShowLanding(false);
      setShowOnboarding(false);
      setTab('capture');
      (window as unknown as { __BILLSAFE_PENDING_SHARE__?: NativeSharedPayload }).__BILLSAFE_PENDING_SHARE__ =
        undefined;
    };

    const pendingShare = (window as unknown as { __BILLSAFE_PENDING_SHARE__?: NativeSharedPayload })
      .__BILLSAFE_PENDING_SHARE__;
    if (pendingShare) {
      applyNativeShare(pendingShare);
    }

    const onNativeShare = (ev: Event) => {
      applyNativeShare((ev as CustomEvent<NativeSharedPayload>).detail);
    };
    const onConfigChanged = () => {
      setSupabaseConfigVersion((v) => v + 1);
    };
    window.addEventListener('billsafeShareReceived', onNativeShare);
    window.addEventListener('billsafeSupabaseConfigChanged', onConfigChanged);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('billsafeShareReceived', onNativeShare);
      window.removeEventListener('billsafeSupabaseConfigChanged', onConfigChanged);
    };
  }, [loadAll]);

  useEffect(() => {
    return subscribeSupabaseAuth((user) => {
      const nextUid = user?.uid ?? null;
      if (!nextUid) {
        autoRestoredUidRef.current = null;
        storageRequestedForUidRef.current = null;
      } else if (storageRequestedForUidRef.current !== nextUid) {
        storageRequestedForUidRef.current = nextUid;
        void requestPersistentStorage({ database: db })
          .then(() => loadAll())
          .catch(() => undefined);
      }
      setSupabaseUid(nextUid);
    });
  }, [supabaseConfigVersion, loadAll]);

  useEffect(() => {
    let cancelled = false;
    void refreshSupabaseAppConfig().then(async (cfg) => {
      if (cancelled) return;
      setAppConfig(cfg);
      if (cfg.brandCatalogOverrides.length > 0) {
        await applyRemoteBrandCatalogOverrides(cfg.brandCatalogOverrides);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [supabaseConfigVersion]);

  useEffect(() => {
    if (!supabaseUid || initialLoading || !appConfig.enableCloudVaultSync || !isOnline) return;
    if (autoRestoredUidRef.current === supabaseUid) return;
    autoRestoredUidRef.current = supabaseUid;
    void (async () => {
      try {
        await enqueueUnsyncedLocalRecords(db);
        const res = await runBidirectionalSync(supabaseUid, {
          includeAttachments: appConfig.enableStorageAttachmentSync,
        });
        if (!res.skippedOffline && (res.pull.applied > 0 || res.push.pushed > 0)) {
          await loadAll();
          if (res.pull.applied > 0) {
            void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
          }
        }
      } catch {
        // Non-fatal on offline start; outbox keeps pending mutations queued
      }
    })();
  }, [
    supabaseUid,
    initialLoading,
    isOnline,
    appConfig.enableCloudVaultSync,
    appConfig.enableStorageAttachmentSync,
    loadAll,
  ]);

  // Replay offline syncOutbox automatically whenever connectivity returns
  useEffect(() => {
    if (!isOnline || !supabaseUid || initialLoading || !appConfig.enableCloudVaultSync) return;
    void (async () => {
      try {
        const pendingCount = await db.syncOutbox.count();
        if (pendingCount === 0) return;
        const res = await runBidirectionalSync(supabaseUid, {
          includeAttachments: appConfig.enableStorageAttachmentSync,
          forceRetry: true,
        });
        if (!res.skippedOffline && (res.pull.applied > 0 || res.push.pushed > 0)) {
          await loadAll();
          if (res.pull.applied > 0) {
            void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
          }
        }
      } catch {
        // Keep queued with backoff for next retry
      }
    })();
  }, [
    isOnline,
    supabaseUid,
    initialLoading,
    appConfig.enableCloudVaultSync,
    appConfig.enableStorageAttachmentSync,
    loadAll,
  ]);

  useEffect(() => {
    if (!supabaseUid || !appConfig.enableCloudVaultSync || !appConfig.enableRealtimeCloudSync) {
      return undefined;
    }
    return subscribeToCloudVaultChanges(supabaseUid, () => {
      void loadAll();
      void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
    });
  }, [
    supabaseUid,
    supabaseConfigVersion,
    appConfig.enableCloudVaultSync,
    appConfig.enableRealtimeCloudSync,
    loadAll,
  ]);

  const selectedPurchase = selectedPurchaseId
    ? purchases.find((p) => p.id === selectedPurchaseId)
    : undefined;

  const openItem = (
    purchaseId: string,
    initialView: ItemHubSubView = 'overview',
  ) => {
    setItemInitialSubView(initialView);
    setSelectedPurchaseId(purchaseId);
    setShowOnboarding(false);
  };

  const handleNav = (target: NavTabId) => {
    setShowOnboarding(false);
    if (target === 'home') {
      setSelectedPurchaseId(null);
      setTab('shield');
    } else if (target === 'vault') {
      setSelectedPurchaseId(null);
      setVaultFilter('all');
      setTab('vault');
    } else if (target === 'scan') {
      setSelectedPurchaseId(null);
      setTab('capture');
    } else if (target === 'claims') {
      setSelectedPurchaseId(null);
      setTab('claims');
    }
  };

  const navActive: NavTabId =
    tab === 'capture'
      ? 'scan'
      : tab === 'claims'
        ? 'claims'
        : tab === 'vault' || Boolean(selectedPurchase)
          ? 'vault'
          : 'home';

  const isAuthenticated = Boolean(
    backupState.userName?.trim() && backupState.userPhone?.trim(),
  );

  // Request persistent storage on first run
  useEffect(() => {
    if (initialLoading || startupStorageRequestedRef.current) return;
    startupStorageRequestedRef.current = true;
    if (!backupState.storageCheckedAt) {
      void requestPersistentStorage({ database: db })
        .then(() => loadAll())
        .catch(() => undefined);
    }
  }, [initialLoading, backupState.storageCheckedAt, loadAll]);

  // Enforce App Lock on cold launch when already enabled
  useEffect(() => {
    if (initialLoading || !isAuthenticated || startupLockCheckedRef.current) return;
    startupLockCheckedRef.current = true;
    if (hasAppLockCredentials(backupState)) {
      setIsVaultLocked(true);
    }
  }, [initialLoading, isAuthenticated, backupState]);

  // Lock on app resume after configurable background timeout (Capacitor + Web visibility)
  useEffect(() => {
    if (!isAuthenticated || !backupState.appLockEnabled || !hasAppLockCredentials(backupState)) {
      backgroundedAtRef.current = null;
      return undefined;
    }

    const handleBackground = () => {
      if (biometricPromptActiveRef.current) return;
      if (backgroundedAtRef.current === null) {
        backgroundedAtRef.current = Date.now();
      }
    };

    const handleForeground = () => {
      if (biometricPromptActiveRef.current) {
        backgroundedAtRef.current = null;
        return;
      }
      const bgAt = backgroundedAtRef.current;
      backgroundedAtRef.current = null;
      if (
        shouldLockOnResume({
          appLockEnabled: backupState.appLockEnabled,
          hasCredentialsConfigured: hasAppLockCredentials(backupState),
          backgroundedAtMs: bgAt,
          resumedAtMs: Date.now(),
          timeoutSeconds: backupState.appLockTimeoutSeconds,
        })
      ) {
        setIsVaultLocked(true);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleBackground();
      } else if (document.visibilityState === 'visible') {
        handleForeground();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    let cancelled = false;
    let listenerHandle: { remove: () => Promise<void> } | null = null;
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        handleForeground();
      } else {
        handleBackground();
      }
    })
      .then((handle) => {
        if (cancelled) {
          void handle.remove();
        } else {
          listenerHandle = handle;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (listenerHandle) {
        void listenerHandle.remove();
      }
    };
  }, [isAuthenticated, backupState]);

  // Reschedule local warranty & consumable reminders on startup and after app updates
  useEffect(() => {
    if (initialLoading || !isAuthenticated) return;
    const appUpdated = backupState.lastRescheduledAppVersion !== APP_REMINDER_BUILD_VERSION;
    if (startupRescheduledRef.current && !appUpdated) return;
    startupRescheduledRef.current = true;
    void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
  }, [initialLoading, isAuthenticated, backupState.lastRescheduledAppVersion]);

  // Strict opt-in crash reporting: only initialize Sentry when user enables it
  useEffect(() => {
    if (initialLoading) return;
    void syncCrashReportingPreference({
      enabled: Boolean(backupState.crashReportingEnabled),
    }).catch(() => undefined);
  }, [initialLoading, backupState.crashReportingEnabled]);

  const backupReminder = React.useMemo(
    () =>
      computeBackupReminderStatus({
        backupState,
        purchaseCount: purchases.length,
        oldestPurchaseCreatedAt: getOldestPurchaseCreatedAt(purchases),
      }),
    [backupState, purchases],
  );

  const viewKey = showLanding
    ? 'landing'
    : initialLoading
      ? 'loading'
      : !isAuthenticated
        ? 'login'
        : showOnboarding
          ? 'onboarding'
          : selectedPurchase
            ? `item-${selectedPurchase.id}-${itemInitialSubView}`
            : `${tab}-${vaultFilter}`;

  if (showLanding) {
    return (
      <CrashErrorBoundary>
        <div className="app-frame">
          <SplashLandingScreen
            autoAdvanceMs={landingDurationMs}
            onComplete={() => setShowLanding(false)}
          />
        </div>
      </CrashErrorBoundary>
    );
  }

  return (
    <CrashErrorBoundary>
      <div className="app-frame">
      <GlassBackdrop />

      <main className="app-main">
        <div
          key={viewKey}
          className="view-enter"
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          {initialLoading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="skeleton" style={{ height: 150 }} />
              <div className="skeleton" style={{ height: 110 }} />
              <div className="skeleton" style={{ height: 170 }} />
            </div>
          ) : !isAuthenticated ? (
            <LoginScreen
              initialName={backupState.userName}
              initialPhone={backupState.userPhone}
              onLoggedIn={async (updatedState) => {
                setBackupState(updatedState);
                await requestPersistentStorage({ database: db }).catch(() => undefined);
                await loadAll();
              }}
            />
          ) : showOnboarding ? (
            <OnboardingWizard
              driveConnected={backupState.driveConnected}
              onConnectDriveClick={() => {
                setShowOnboarding(false);
                setTab('settings');
              }}
              onComplete={async () => {
                setShowOnboarding(false);
                await loadAll();
                setTab('shield');
              }}
            />
          ) : selectedPurchase ? (
            <ItemHubScreen
              purchase={selectedPurchase}
              userName={backupState.userName}
              deadlines={deadlines.filter((d) => d.purchaseId === selectedPurchase.id)}
              attachments={attachments.filter((a) => a.purchaseId === selectedPurchase.id)}
              handovers={handovers.filter((h) => h.purchaseId === selectedPurchase.id)}
              serviceLogs={serviceLogs.filter((s) => s.purchaseId === selectedPurchase.id)}
              initialSubView={itemInitialSubView}
              enableCloudVaultSync={appConfig.enableCloudVaultSync}
              onSubViewChange={setItemInitialSubView}
              onChanged={async () => {
                if (appConfig.enableCloudVaultSync) {
                  backgroundSyncPurchaseToSupabase(selectedPurchase.id, {
                    includeAttachments: appConfig.enableStorageAttachmentSync,
                  });
                }
                await loadAll();
              }}
              onBack={async () => {
                setSelectedPurchaseId(null);
                setItemInitialSubView('overview');
                await loadAll();
              }}
              onDeleted={async () => {
                setSelectedPurchaseId(null);
                setItemInitialSubView('overview');
                await loadAll();
              }}
            />
          ) : tab === 'shield' ? (
            <DashboardScreen
              purchases={purchases}
              deadlines={deadlines}
              userName={backupState.userName}
              isOnline={isOnline}
              noticeBannerText={appConfig.appNoticeBannerText}
              remindersEnabled={backupState.remindersEnabled}
              reminderPermissionStatus={backupState.reminderPermissionStatus}
              backupReminder={backupReminder}
              onOpenReminderSetup={() => setShowNotificationModal(true)}
              onOpenBackupSettings={() => setTab('settings')}
              onDismissBackupReminder={async () => {
                await dismissBackupReminderForNow(db);
                await loadAll();
              }}
              onAddBill={() => setTab('capture')}
              onSelectItem={(id) => openItem(id, 'overview')}
              onOpenVaultFilter={(filter) => {
                setVaultFilter(filter);
                setTab('vault');
              }}
              onOpenSettings={() => setTab('settings')}
            />
          ) : tab === 'vault' ? (
            <VaultListScreen
              purchases={purchases}
              deadlines={deadlines}
              activeFilter={vaultFilter}
              onChangeFilter={setVaultFilter}
              onSelectItem={(id) => openItem(id, 'overview')}
            />
          ) : tab === 'capture' ? (
            <CaptureVerifyScreen
              userName={backupState.userName}
              autoStartCamera={!sharedFiles?.length}
              initialSharedFiles={sharedFiles}
              initialSharedNote={sharedNote}
              onClearSharedFiles={() => {
                setSharedFiles(undefined);
                setSharedNote(undefined);
              }}
              onClose={() => setTab('shield')}
              onSaved={async (purchaseId) => {
                if (appConfig.enableCloudVaultSync) {
                  backgroundSyncPurchaseToSupabase(purchaseId, {
                    includeAttachments: appConfig.enableStorageAttachmentSync,
                  });
                }
                await loadAll();
                openItem(purchaseId, 'overview');
                setTab('vault');
              }}
            />
          ) : tab === 'claims' ? (
            <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <div className="lab">Warranty &amp; Service Support</div>
                <div className="h" style={{ fontSize: 28, fontWeight: 700 }}>
                  Claims
                </div>
              </div>
              <GlassCard>
                <div className="h" style={{ fontSize: 16, fontWeight: 700 }}>
                  1-Tap Warranty &amp; Claim Kit
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  Pick any protected item below to view warranty details, verified brand support,
                  or export a 1-Tap Claim Kit PDF.
                </div>
              </GlassCard>
              {purchases.length === 0 ? (
                <GlassCard className="muted">
                  No items in your vault yet. Tap + below to scan or add a purchase first.
                </GlassCard>
              ) : (
                purchases.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="glass glass-card glass-interactive"
                    onClick={() => openItem(p.id, 'overview')}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                      padding: '12px 14px',
                    }}
                  >
                    <CategoryTile category={p.category} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="text-truncate" style={{ fontWeight: 700, fontSize: 15 }}>
                        {p.productName}
                      </div>
                      <div className="muted text-truncate">
                        {p.brandName ? `${p.brandName} · ` : ''}
                        {p.storeName}
                      </div>
                    </div>
                    <StatusTag tone="lime" style={{ flex: 'none' }}>
                      Open kit
                    </StatusTag>
                  </button>
                ))
              )}
            </div>
          ) : (
            <SettingsBackupScreen
              backupState={backupState}
              enableCloudVaultSync={appConfig.enableCloudVaultSync}
              enableStorageAttachmentSync={appConfig.enableStorageAttachmentSync}
              onStateChanged={loadAll}
              onBack={() => setTab('shield')}
              onOpenNotificationPermission={() => setShowNotificationModal(true)}
              onLockNow={() => setIsVaultLocked(true)}
            />
          )}
        </div>
      </main>

      {isAuthenticated && !initialLoading && (
        <NotificationPermissionModal
          open={showNotificationModal}
          leadDays={backupState.reminderLeadDays}
          onClose={() => setShowNotificationModal(false)}
          onCompleted={async () => {
            await loadAll();
          }}
        />
      )}

      {isAuthenticated && !initialLoading && (
        <AppLockGateModal
          open={isVaultLocked && hasAppLockCredentials(backupState)}
          backupState={backupState}
          onUnlock={() => {
            backgroundedAtRef.current = null;
            setIsVaultLocked(false);
          }}
          onBiometricPromptActive={(active) => {
            biometricPromptActiveRef.current = active;
          }}
        />
      )}

      {isAuthenticated && !initialLoading && (
        <BottomNav active={navActive} onNavigate={handleNav} />
      )}
      </div>
    </CrashErrorBoundary>
  );
};
