import React, { useEffect, useState } from 'react';
import {
  PhoneCall,
  MessageCircle,
  MapPin,
  FileDown,
  CheckCircle2,
  Upload,
  Trash2,
  Pencil,
  X,
} from 'lucide-react';
import { db, getOrCreateBackupState, getOrCreateDeviceId } from '../../db/schema';
import type {
  AttachmentBlob,
  Deadline,
  PurchaseRecord,
  RepairHandover,
  ServiceLog,
} from '../../db/types';
import { formatDisplayDate, todayIstDateString } from '../../lib/date';
import { createUuid, formatInrFromPaise, paiseFromRupees } from '../../lib/inr';
import { CATEGORY_PRESETS, applyMarkServiced, getDeadlineUrgency } from '../deadlines/engine';
import { buildOfficialSupportFallbackUrl, findBrandInCatalog } from '../claims/brandCatalog';
import { generateClaimKitPdf } from '../claims/pdfGenerator';
import { shareOrDownloadBytes } from '../../lib/download';
import { prepareFileForVault } from '../capture/imageCompression';
import { CaptureVerifyScreen } from '../capture/CaptureVerifyScreen';
import { ResalePassportModal } from '../resale/ResalePassportModal';
import { backgroundDeletePurchaseFromSupabase } from '../supabase/supabaseSync';
import { getCurrentSupabaseUser } from '../supabase/supabaseAuth';
import {
  enqueueOutboxMutations,
  softDeletePurchaseCascade,
  stampSyncMetadata,
} from '../supabase/syncEngine';
import { rescheduleAllLocalReminders } from '../reminders/notificationScheduler';
import { BackHeader, GlassCard, StatusTag } from '../../components';

export type ItemHubSubView = 'overview' | 'resale' | 'edit';

interface ItemHubScreenProps {
  purchase: PurchaseRecord;
  userName?: string;
  deadlines: Deadline[];
  attachments: AttachmentBlob[];
  handovers: RepairHandover[];
  serviceLogs: ServiceLog[];
  initialSubView?: ItemHubSubView;
  enableCloudVaultSync?: boolean;
  onSubViewChange?: (subView: ItemHubSubView) => void;
  onBack: () => void;
  onDeleted: () => void;
  onChanged?: () => Promise<void> | void;
}

export const ItemHubScreen: React.FC<ItemHubScreenProps> = ({
  purchase,
  userName,
  deadlines,
  attachments,
  handovers: _handovers,
  serviceLogs,
  initialSubView = 'overview',
  enableCloudVaultSync = true,
  onSubViewChange,
  onBack,
  onDeleted,
  onChanged,
}) => {
  const [subView, setSubView] = useState<ItemHubSubView>(initialSubView);
  const [servicingDeadline, setServicingDeadline] = useState<Deadline | null>(null);
  const [serviceProvider, setServiceProvider] = useState('');
  const [serviceCostRupees, setServiceCostRupees] = useState('');
  const [generatingClaim, setGeneratingClaim] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    setSubView(initialSubView);
  }, [initialSubView]);

  const navigateSubView = (next: ItemHubSubView) => {
    setSubView(next);
    onSubViewChange?.(next);
  };

  const brandSupport = findBrandInCatalog(purchase.brandId || purchase.brandName);
  const preset = CATEGORY_PRESETS[purchase.category] ?? CATEGORY_PRESETS.other;
  const hasInstallationReport = attachments.some((a) => a.kind === 'installation_report');
  const invoiceImage = attachments.find(
    (a) => a.kind === 'invoice' && a.mimeType.startsWith('image/'),
  );
  const today = todayIstDateString();

  if (subView === 'edit') {
    return (
      <div className="view-enter">
        <CaptureVerifyScreen
          userName={userName}
          editingPurchase={purchase}
          existingAttachments={attachments}
          existingDeadlines={deadlines}
          onClose={() => navigateSubView('overview')}
          onSaved={async () => {
            setStatusMessage('Bill details updated.');
            navigateSubView('overview');
            await onChanged?.();
          }}
        />
      </div>
    );
  }

  if (subView === 'resale') {
    return (
      <div className="view-enter">
        <ResalePassportModal
          purchase={purchase}
          deadlines={deadlines}
          serviceLogs={serviceLogs}
          invoiceImage={invoiceImage}
          onChanged={onChanged}
          onClose={() => navigateSubView('overview')}
        />
      </div>
    );
  }

  const handleAttachInstallationReport = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    try {
      const state = await getOrCreateBackupState(db);
      const prep = await prepareFileForVault(f, {
        userName,
        existingNames: attachments.map((a) => a.fileName || ''),
        keepOriginal: Boolean(state.keepOriginalImages),
      });
      const nowIso = new Date().toISOString();
      const deviceId = await getOrCreateDeviceId(db);
      const userId = getCurrentSupabaseUser()?.uid;
      const att = stampSyncMetadata<AttachmentBlob>(
        {
          id: createUuid(),
          purchaseId: purchase.id,
          kind: 'installation_report',
          mimeType: prep.mimeType,
          fileName: prep.fileName,
          width: prep.width,
          height: prep.height,
          byteSize: prep.byteSize,
          blob: prep.buffer,
          capturedAt: nowIso,
        },
        { deviceId, userId, nowIso, deletedAt: null, fallbackCreatedAt: nowIso },
      );
      await db.transaction('rw', [db.attachments, db.syncOutbox], async () => {
        await db.attachments.put(att);
        await enqueueOutboxMutations(
          [
            {
              table: 'attachments',
              recordId: att.id,
              operation: 'upsert',
              updatedAt: att.updatedAt!,
            },
          ],
          db,
          nowIso,
        );
      });
      setStatusMessage('Installation report attached.');
      await onChanged?.();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to attach report.');
    }
  };

  const handleMarkServicedSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!servicingDeadline) return;
    const nowIso = new Date().toISOString();
    const deviceId = await getOrCreateDeviceId(db);
    const userId = getCurrentSupabaseUser()?.uid;

    const { serviceLog, updatedDeadline, nextDeadline } = applyMarkServiced(servicingDeadline, {
      servicedDate: today,
      providerName: serviceProvider.trim() || undefined,
      costMinor: serviceCostRupees ? paiseFromRupees(serviceCostRupees) : undefined,
    });

    const stampedLog = stampSyncMetadata(serviceLog, {
      deviceId,
      userId,
      nowIso,
      deletedAt: null,
    });
    const stampedUpdatedDeadline = stampSyncMetadata(updatedDeadline, {
      deviceId,
      userId,
      nowIso,
      deletedAt: null,
    });
    const stampedNextDeadline = nextDeadline
      ? stampSyncMetadata(nextDeadline, { deviceId, userId, nowIso, deletedAt: null })
      : undefined;

    await db.transaction('rw', [db.serviceLogs, db.deadlines, db.syncOutbox], async () => {
      await db.serviceLogs.put(stampedLog);
      await db.deadlines.put(stampedUpdatedDeadline);
      if (stampedNextDeadline) await db.deadlines.put(stampedNextDeadline);
      await enqueueOutboxMutations(
        [
          {
            table: 'serviceLogs',
            recordId: stampedLog.id,
            operation: 'upsert',
            updatedAt: stampedLog.updatedAt!,
          },
          {
            table: 'deadlines',
            recordId: stampedUpdatedDeadline.id,
            operation: 'upsert',
            updatedAt: stampedUpdatedDeadline.updatedAt!,
          },
          ...(stampedNextDeadline
            ? [
                {
                  table: 'deadlines' as const,
                  recordId: stampedNextDeadline.id,
                  operation: 'upsert' as const,
                  updatedAt: stampedNextDeadline.updatedAt!,
                },
              ]
            : []),
        ],
        db,
        nowIso,
      );
    });

    setServicingDeadline(null);
    setServiceProvider('');
    setServiceCostRupees('');
    void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
    await onChanged?.();
  };

  const handleGenerateClaimKit = async () => {
    setGeneratingClaim(true);
    setStatusMessage(null);
    try {
      const pdfBytes = await generateClaimKitPdf(purchase, deadlines, attachments);
      const outcome = await shareOrDownloadBytes({
        bytes: pdfBytes,
        fileName: `BillSafe-Claim-Kit-${purchase.productName.replace(/\s+/g, '-')}.pdf`,
        mimeType: 'application/pdf',
        title: `Claim Kit — ${purchase.productName}`,
      });
      setStatusMessage(
        outcome === 'shared'
          ? 'Claim Kit PDF opened in Android Share.'
          : 'Claim Kit PDF downloaded.',
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to build Claim Kit PDF.');
    } finally {
      setGeneratingClaim(false);
    }
  };

  const handleDeletePurchase = async () => {
    if (!window.confirm(`Delete "${purchase.productName}" and its attachments from this device?`)) {
      return;
    }
    const deleted = await softDeletePurchaseCascade(purchase.id, { database: db });
    if (enableCloudVaultSync) {
      backgroundDeletePurchaseFromSupabase(
        purchase.id,
        deleted.deadlineIds,
        deleted.handoverIds,
        deleted.serviceLogIds,
        deleted.attachmentIds,
      );
    }
    void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
    onDeleted();
  };

  const primaryUnitDeadline =
    deadlines.find((d) => d.type === 'warranty') || deadlines.find((d) => d.status === 'active');

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <BackHeader
        eyebrow="Item hub"
        title={purchase.productName}
        backLabel="Back to vault"
        onBack={onBack}
        rightSlot={
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className="glass icon-circle glass-interactive"
              aria-label="Edit purchase"
              title="Edit bill"
              onClick={() => navigateSubView('edit')}
            >
              <Pencil size={18} />
            </button>
            <button
              type="button"
              className="glass icon-circle glass-interactive"
              aria-label="Delete purchase"
              title="Delete purchase"
              onClick={handleDeletePurchase}
            >
              <Trash2 size={18} color="#be123c" />
            </button>
          </div>
        }
      />

      {statusMessage && (
        <div role="status" className="toast-banner toast-floating">
          <span className="text-wrap" style={{ flex: 1 }}>
            {statusMessage}
          </span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setStatusMessage(null)}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--lime)',
              padding: 2,
              cursor: 'pointer',
              display: 'inline-flex',
              flex: 'none',
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Purchase & Expiry Summary Glass Card */}
      <GlassCard>
        <div className="row-between" style={{ flexWrap: 'wrap' }}>
          <StatusTag
            tone={
              purchase.pakkaBillStatus === 'verified'
                ? 'mint'
                : purchase.pakkaBillStatus === 'kacha_warning'
                  ? 'lavender'
                  : purchase.pakkaBillStatus === 'exempt'
                    ? 'lavender'
                    : 'amber'
            }
          >
            {purchase.pakkaBillStatus === 'verified'
              ? 'Pakka Bill verified'
              : purchase.pakkaBillStatus === 'kacha_warning'
                ? 'Note: Possible kacha bill'
                : purchase.pakkaBillStatus.replace(/_/g, ' ')}
          </StatusTag>
          <span className="muted text-truncate" style={{ fontWeight: 600, maxWidth: '100%' }}>
            {purchase.storeName} · {formatInrFromPaise(purchase.amountMinor)}
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 10,
            marginTop: 14,
          }}
        >
          <div
            style={{
              background: 'rgba(255, 255, 255, 0.72)',
              borderRadius: 16,
              padding: '10px 12px',
            }}
          >
            <div className="lab" style={{ fontSize: 11 }}>
              Bought
            </div>
            <div className="h" style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
              {formatDisplayDate(purchase.purchaseDate)}
            </div>
          </div>

          <div
            style={{
              background: 'rgba(255, 255, 255, 0.72)',
              borderRadius: 16,
              padding: '10px 12px',
            }}
          >
            <div className="lab" style={{ fontSize: 11 }}>
              Expires
            </div>
            <div className="h" style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
              {primaryUnitDeadline ? formatDisplayDate(primaryUnitDeadline.dueDate) : '—'}
            </div>
          </div>
        </div>

        {purchase.bisRegistrationNumber && (
          <div className="muted" style={{ marginTop: 10, fontSize: 12 }}>
            Reg No: {purchase.bisRegistrationNumber}
          </div>
        )}
      </GlassCard>

      {/* Split Warranties & Progress Bars (Item.dc.html) */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {deadlines.map((d, idx) => {
          const u = getDeadlineUrgency(d, today);
          const pct =
            u.tier === 'expired'
              ? 100
              : Math.max(8, Math.min(92, Math.round(100 - (u.daysRemaining / 365) * 60)));
          return (
            <div key={d.id} style={{ minWidth: 0 }}>
              <div className="row-between" style={{ fontSize: 14, fontWeight: 700, minWidth: 0 }}>
                <span className="text-truncate" style={{ flex: 1 }}>
                  {d.componentLabel}
                </span>
                <span style={{ color: 'var(--ink-secondary)', fontWeight: 600, fontSize: 13, flex: 'none' }}>
                  {u.tier === 'expired'
                    ? 'Expired'
                    : d.status === 'completed'
                      ? 'Completed'
                      : `${u.daysRemaining} d left`}
                </span>
              </div>
              <div
                style={{
                  height: 10,
                  borderRadius: 5,
                  background: 'rgba(22, 19, 31, 0.1)',
                  overflow: 'hidden',
                  marginTop: 6,
                }}
              >
                <div
                  style={{
                    width: `${pct}%`,
                    height: '100%',
                    background: idx % 2 === 0 ? 'var(--ink-primary)' : 'var(--violet)',
                    borderRadius: 5,
                    transition: 'width 0.35s var(--ease-spring)',
                  }}
                />
              </div>
              {d.status === 'active' &&
                (d.type === 'amc' || d.type === 'service' || d.type === 'renewal') && (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="pill-btn pill-btn-sm"
                      onClick={() => setServicingDeadline(d)}
                    >
                      <CheckCircle2 size={13} /> Mark Serviced
                    </button>
                  </div>
                )}
            </div>
          );
        })}

        <div className={`collapsible ${servicingDeadline ? 'open' : ''}`}>
          <div>
            {servicingDeadline && (
              <form
                onSubmit={handleMarkServicedSubmit}
                style={{
                  background: 'rgba(255, 255, 255, 0.72)',
                  borderRadius: 18,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 13 }}>
                  Log Service: {servicingDeadline.componentLabel}
                </div>
                <div className="form-grid-2">
                  <div className="field">
                    <input
                      placeholder="Technician / Center"
                      value={serviceProvider}
                      onChange={(e) => setServiceProvider(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <input
                      type="number"
                      placeholder="Cost (₹)"
                      value={serviceCostRupees}
                      onChange={(e) => setServiceCostRupees(e.target.value)}
                    />
                  </div>
                </div>
                <div className="row-wrap">
                  <button type="submit" className="pill-btn pill-btn-dark pill-btn-sm">
                    Confirm &amp; Schedule Next
                  </button>
                  <button
                    type="button"
                    className="pill-btn pill-btn-sm"
                    onClick={() => setServicingDeadline(null)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>

        {/* Installation Report Row */}
        <div className="row-between" style={{ paddingTop: 2 }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>
            {hasInstallationReport
              ? 'Installation report attached'
              : preset.requiresInstallationReport
                ? 'Installation report missing'
                : 'Installation report (optional)'}
          </span>
          {hasInstallationReport ? (
            <StatusTag tone="mint">Done</StatusTag>
          ) : (
            <label className="pill-btn pill-btn-sm" style={{ cursor: 'pointer' }}>
              <Upload size={12} /> Attach
              <input
                type="file"
                accept="image/*,application/pdf"
                style={{ display: 'none' }}
                onChange={(e) => {
                  handleAttachInstallationReport(e.target.files);
                  e.currentTarget.value = '';
                }}
              />
            </label>
          )}
        </div>
      </GlassCard>

      {/* Verified Brand Support Card (Item.dc.html) */}
      <GlassCard>
        <div className="row-between">
          <div className="h" style={{ fontSize: 16, fontWeight: 700 }}>
            Verified {brandSupport?.displayName || purchase.brandName} support
          </div>
          {brandSupport && <StatusTag tone="lavender">Checked {brandSupport.verifiedAt}</StatusTag>}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          {brandSupport?.tollFreeNumber && (
            <a className="pill-btn" style={{ flex: 1 }} href={`tel:${brandSupport.tollFreeNumber}`}>
              <PhoneCall size={13} /> Call
            </a>
          )}
          {brandSupport?.whatsappSupportUrl && (
            <a
              className="pill-btn"
              style={{ flex: 1 }}
              href={brandSupport.whatsappSupportUrl}
              target="_blank"
              rel="noreferrer"
            >
              <MessageCircle size={13} /> WhatsApp
            </a>
          )}
          {brandSupport?.serviceLocatorUrl ? (
            <a
              className="pill-btn"
              style={{ flex: 1.2 }}
              href={brandSupport.serviceLocatorUrl}
              target="_blank"
              rel="noreferrer"
            >
              <MapPin size={13} /> Service centres
            </a>
          ) : (
            <a
              className="pill-btn"
              style={{ flex: 1.2 }}
              href={buildOfficialSupportFallbackUrl(purchase.brandName)}
              target="_blank"
              rel="noreferrer"
            >
              <MapPin size={13} /> Official support
            </a>
          )}
        </div>

        <div className="muted" style={{ marginTop: 10, fontSize: 12 }}>
          Never Google service numbers. Check the technician ID and the official SMS job code before
          any service visit.
        </div>
      </GlassCard>

      {/* Primary Action Pair + Claim Kit PDF */}
      <div style={{ display: 'flex', gap: 10 }}>
        <button
          type="button"
          className="cta-primary"
          style={{ flex: 1.3 }}
          onClick={() => navigateSubView('edit')}
        >
          <Pencil size={16} /> Edit bill
        </button>
        <button
          type="button"
          className="cta-lime"
          style={{ flex: 1 }}
          onClick={() => navigateSubView('resale')}
        >
          Resale pass
        </button>
      </div>

      <button
        type="button"
        className="pill-btn"
        style={{ width: '100%' }}
        disabled={generatingClaim}
        onClick={handleGenerateClaimKit}
      >
        <FileDown size={14} /> {generatingClaim ? 'Building...' : '1-Tap Claim Kit PDF'}
      </button>

      {/* Stored Proof Summary */}
      <GlassCard style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="lab">
          Stored proof ({attachments.length} {attachments.length === 1 ? 'file' : 'files'} ·{' '}
          {serviceLogs.length} {serviceLogs.length === 1 ? 'service' : 'services'} logged)
        </div>
        {attachments.length > 0 && (
          <div className="row-wrap" style={{ gap: 6 }}>
            {attachments.map((att) => (
              <StatusTag key={att.id} tone="lavender">
                {att.fileName || att.kind.replace(/_/g, ' ')}
              </StatusTag>
            ))}
          </div>
        )}
      </GlassCard>
    </div>
  );
};
