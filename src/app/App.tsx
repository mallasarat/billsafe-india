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
import { ItemHubScreen } from '../features/vault/ItemHubScreen';
import { SettingsBackupScreen } from '../features/backup/SettingsBackupScreen';
import { subscribeSupabaseAuth } from '../features/supabase/supabaseAuth';
import {
  backgroundSyncPurchaseToSupabase,
  restoreVaultFromSupabase,
  subscribeToCloudVaultChanges,
} from '../features/supabase/supabaseSync';
import {
  DEFAULT_APP_CONFIG,
  refreshSupabaseAppConfig,
  type BillSafeAppConfig,
} from '../features/supabase/supabaseConfig';
import { BottomNav, GlassBackdrop, GlassCard, StatusTag, type NavTabId } from '../components';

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
  const [itemInitialSubView, setItemInitialSubView] = useState<
    'overview' | 'handover' | 'escalation' | 'resale'
  >('overview');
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
  const autoRestoredUidRef = React.useRef<string | null>(null);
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
      setPurchases(p);
      setDeadlines(d);
      setAttachments(a);
      setHandovers(h);
      setServiceLogs(s);
      setBackupState(b);
      if (!b.onboardingCompleted && p.length === 0) {
        setShowOnboarding(true);
      }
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
      }
      setSupabaseUid(nextUid);
    });
  }, [supabaseConfigVersion]);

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
    if (!supabaseUid || initialLoading || !appConfig.enableCloudVaultSync) return;
    if (purchases.length > 0 || autoRestoredUidRef.current === supabaseUid) return;
    autoRestoredUidRef.current = supabaseUid;
    void restoreVaultFromSupabase(supabaseUid, {
      includeAttachments: appConfig.enableStorageAttachmentSync,
    })
      .then((res) => {
        if (
          res.purchasesRestored > 0 ||
          res.deadlinesRestored > 0 ||
          res.handoversRestored > 0 ||
          res.serviceLogsRestored > 0
        ) {
          return loadAll();
        }
        return undefined;
      })
      .catch(() => {
        // Non-fatal on offline start
      });
  }, [
    supabaseUid,
    initialLoading,
    purchases.length,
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
    initialView: 'overview' | 'handover' | 'escalation' | 'resale' = 'overview',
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
    } else if (target === 'repair') {
      if (selectedPurchase) {
        openItem(selectedPurchase.id, 'handover');
      } else {
        setSelectedPurchaseId(null);
        setVaultFilter('repair');
        setTab('vault');
      }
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
        : tab === 'vault' && vaultFilter === 'repair'
          ? 'repair'
          : tab === 'vault' || Boolean(selectedPurchase)
            ? 'vault'
            : 'home';

  const viewKey = showLanding
    ? 'landing'
    : initialLoading
      ? 'loading'
      : showOnboarding
        ? 'onboarding'
        : selectedPurchase
          ? `item-${selectedPurchase.id}-${itemInitialSubView}`
          : `${tab}-${vaultFilter}`;

  if (showLanding) {
    return (
      <div className="app-frame">
        <SplashLandingScreen
          autoAdvanceMs={landingDurationMs}
          onComplete={() => setShowLanding(false)}
        />
      </div>
    );
  }

  return (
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
              handovers={handovers}
              isOnline={isOnline}
              noticeBannerText={appConfig.appNoticeBannerText}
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
              handovers={handovers}
              activeFilter={vaultFilter}
              onChangeFilter={setVaultFilter}
              onSelectItem={(id) => openItem(id, 'overview')}
            />
          ) : tab === 'capture' ? (
            <CaptureVerifyScreen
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
                <div className="lab">Escalation &amp; Consumer Rights</div>
                <div className="h" style={{ fontSize: 28, fontWeight: 700 }}>
                  Claims
                </div>
              </div>
              <GlassCard>
                <div className="h" style={{ fontSize: 16, fontWeight: 700 }}>
                  1-Tap Nodal Officer, NCH 1915 &amp; e-Jagriti
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  Pick any protected item below to generate its formal 15-day notice and indexed PDF
                  bundle. Claims up to ₹5 lakh carry ₹0 filing fee.
                </div>
              </GlassCard>
              {purchases.length === 0 ? (
                <GlassCard className="muted">
                  No items in your vault yet. Tap + below to scan or add a purchase first.
                </GlassCard>
              ) : (
                purchases.map((p) => {
                  const activeHandover = handovers.find(
                    (h) => h.purchaseId === p.id && h.status !== 'resolved',
                  );
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className="glass glass-card glass-interactive"
                      onClick={() => openItem(p.id, 'escalation')}
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 15 }}>{p.productName}</div>
                        <div className="muted">
                          {p.brandName} · {p.storeName}
                        </div>
                      </div>
                      <StatusTag tone={activeHandover ? 'coral' : 'lime'}>
                        {activeHandover ? 'Dispute active' : 'Open kit'}
                      </StatusTag>
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            <SettingsBackupScreen
              backupState={backupState}
              enableCloudVaultSync={appConfig.enableCloudVaultSync}
              enableStorageAttachmentSync={appConfig.enableStorageAttachmentSync}
              onStateChanged={loadAll}
              onBack={() => setTab('shield')}
            />
          )}
        </div>
      </main>

      <BottomNav active={navActive} onNavigate={handleNav} />
    </div>
  );
};
