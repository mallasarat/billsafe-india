import React, { useEffect, useState } from 'react';
import {
  PhoneCall,
  MessageCircle,
  MapPin,
  FileDown,
  Scale,
  CheckCircle2,
  Upload,
  Trash2,
} from 'lucide-react';
import { db } from '../../db/schema';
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
import { HandoverShieldModal } from '../handover/HandoverShieldModal';
import { EscalationWizard } from '../claims/EscalationWizard';
import { ResalePassportModal } from '../resale/ResalePassportModal';
import { backgroundDeletePurchaseFromSupabase } from '../supabase/supabaseSync';
import { BackHeader, GlassCard, StatusTag } from '../../components';

interface ItemHubScreenProps {
  purchase: PurchaseRecord;
  deadlines: Deadline[];
  attachments: AttachmentBlob[];
  handovers: RepairHandover[];
  serviceLogs: ServiceLog[];
  initialSubView?: 'overview' | 'handover' | 'escalation' | 'resale';
  enableCloudVaultSync?: boolean;
  onSubViewChange?: (subView: 'overview' | 'handover' | 'escalation' | 'resale') => void;
  onBack: () => void;
  onDeleted: () => void;
  onChanged?: () => Promise<void> | void;
}

export const ItemHubScreen: React.FC<ItemHubScreenProps> = ({
  purchase,
  deadlines,
  attachments,
  handovers,
  serviceLogs,
  initialSubView = 'overview',
  enableCloudVaultSync = true,
  onSubViewChange,
  onBack,
  onDeleted,
  onChanged,
}) => {
  const [subView, setSubView] = useState<'overview' | 'handover' | 'escalation' | 'resale'>(
    initialSubView,
  );
  const [servicingDeadline, setServicingDeadline] = useState<Deadline | null>(null);
  const [serviceProvider, setServiceProvider] = useState('');
  const [serviceCostRupees, setServiceCostRupees] = useState('');
  const [generatingClaim, setGeneratingClaim] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    setSubView(initialSubView);
  }, [initialSubView]);

  const navigateSubView = (next: 'overview' | 'handover' | 'escalation' | 'resale') => {
    setSubView(next);
    onSubViewChange?.(next);
  };

  const brandSupport = findBrandInCatalog(purchase.brandId || purchase.brandName);
  const preset = CATEGORY_PRESETS[purchase.category] ?? CATEGORY_PRESETS.other;
  const hasInstallationReport = attachments.some((a) => a.kind === 'installation_report');
  const latestHandover = handovers[0];
  const invoiceImage = attachments.find(
    (a) => a.kind === 'invoice' && a.mimeType.startsWith('image/'),
  );
  const today = todayIstDateString();

  if (subView === 'handover') {
    return (
      <div className="view-enter">
        <HandoverShieldModal
          purchaseId={purchase.id}
          productLabel={`${purchase.brandName} ${purchase.productName}`}
          existingHandover={latestHandover}
          onClose={() => navigateSubView('overview')}
          onSaved={async () => {
            navigateSubView('overview');
            await onChanged?.();
          }}
        />
      </div>
    );
  }

  if (subView === 'escalation') {
    return (
      <div className="view-enter">
        <EscalationWizard
          purchase={purchase}
          handover={latestHandover}
          brandSupport={brandSupport}
          attachments={attachments}
          onClose={() => navigateSubView('overview')}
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
      const prep = await prepareFileForVault(f);
      await db.attachments.put({
        id: createUuid(),
        purchaseId: purchase.id,
        kind: 'installation_report',
        mimeType: prep.mimeType,
        fileName: prep.fileName,
        width: prep.width,
        height: prep.height,
        byteSize: prep.byteSize,
        blob: prep.buffer,
        capturedAt: new Date().toISOString(),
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
    const { serviceLog, updatedDeadline, nextDeadline } = applyMarkServiced(servicingDeadline, {
      servicedDate: today,
      providerName: serviceProvider.trim() || undefined,
      costMinor: serviceCostRupees ? paiseFromRupees(serviceCostRupees) : undefined,
    });

    await db.transaction('rw', [db.serviceLogs, db.deadlines], async () => {
      await db.serviceLogs.put(serviceLog);
      await db.deadlines.put(updatedDeadline);
      if (nextDeadline) await db.deadlines.put(nextDeadline);
    });

    setServicingDeadline(null);
    setServiceProvider('');
    setServiceCostRupees('');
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
    const deadlineIds = deadlines.map((d) => d.id);
    const handoverIds = handovers.map((h) => h.id);
    const serviceLogIds = serviceLogs.map((s) => s.id);
    const attachmentIds = attachments.map((a) => a.id);
    await db.transaction(
      'rw',
      [db.purchases, db.attachments, db.deadlines, db.handovers, db.serviceLogs],
      async () => {
        await db.purchases.delete(purchase.id);
        await db.attachments.where('purchaseId').equals(purchase.id).delete();
        await db.deadlines.where('purchaseId').equals(purchase.id).delete();
        await db.handovers.where('purchaseId').equals(purchase.id).delete();
        await db.serviceLogs.where('purchaseId').equals(purchase.id).delete();
      },
    );
    if (enableCloudVaultSync) {
      backgroundDeletePurchaseFromSupabase(
        purchase.id,
        deadlineIds,
        handoverIds,
        serviceLogIds,
        attachmentIds,
      );
    }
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
          <button
            type="button"
            className="glass icon-circle glass-interactive"
            aria-label="Delete purchase"
            onClick={handleDeletePurchase}
          >
            <Trash2 size={18} color="#be123c" />
          </button>
        }
      />

      {statusMessage && <div className="toast-banner">{statusMessage}</div>}

      {/* Lifecycle Timeline Glass Card (Item.dc.html) */}
      <GlassCard>
        <div className="row-between">
          <StatusTag
            tone={
              purchase.pakkaBillStatus === 'verified'
                ? 'mint'
                : purchase.pakkaBillStatus === 'kacha_warning'
                  ? 'coral'
                  : purchase.pakkaBillStatus === 'exempt'
                    ? 'lavender'
                    : 'amber'
            }
          >
            {purchase.pakkaBillStatus === 'verified'
              ? 'Pakka Bill verified'
              : purchase.pakkaBillStatus === 'kacha_warning'
                ? 'Possible kacha bill'
                : purchase.pakkaBillStatus.replace(/_/g, ' ')}
          </StatusTag>
          <span className="muted" style={{ fontWeight: 600 }}>
            {purchase.storeName} · {formatInrFromPaise(purchase.amountMinor)}
          </span>
        </div>

        {/* 4-Node Timeline */}
        <div style={{ display: 'flex', alignItems: 'flex-start', marginTop: 16, position: 'relative' }}>
          <div
            style={{
              position: 'absolute',
              left: 24,
              right: 24,
              top: 9,
              height: 4,
              borderRadius: 2,
              background: 'rgba(22, 19, 31, 0.14)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: 24,
              width: purchase.mfgDate ? '34%' : '18%',
              top: 9,
              height: 4,
              borderRadius: 2,
              background: 'var(--ink-primary)',
            }}
          />

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative' }}>
            <span
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                background: '#fff',
                border: '3px solid var(--ink-primary)',
              }}
            />
            <span className="lab" style={{ textAlign: 'center', fontSize: 11 }}>
              Made
              <br />
              {purchase.mfgDate || '—'}
            </span>
          </div>

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative' }}>
            <span
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                background: 'var(--lime)',
                border: '3px solid var(--ink-primary)',
              }}
            />
            <span className="lab" style={{ textAlign: 'center', fontSize: 11, color: 'var(--ink-primary)' }}>
              Bought
              <br />
              {formatDisplayDate(purchase.purchaseDate)}
            </span>
          </div>

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative' }}>
            <span
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                background: '#fff',
                border: '3px solid rgba(22, 19, 31, 0.35)',
              }}
            />
            <span className="lab" style={{ textAlign: 'center', fontSize: 11 }}>
              Ends
              <br />
              {primaryUnitDeadline ? formatDisplayDate(primaryUnitDeadline.dueDate) : '—'}
            </span>
          </div>

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative' }}>
            <span
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                background: '#fff',
                border: '3px dashed rgba(22, 19, 31, 0.35)',
              }}
            />
            <span className="lab" style={{ textAlign: 'center', fontSize: 11 }}>
              End of life
              <br />
              {purchase.expectedEndOfLife ? `~${purchase.expectedEndOfLife.slice(0, 4)}` : '—'}
            </span>
          </div>
        </div>

        <div className="muted" style={{ marginTop: 10, fontSize: 12 }}>
          Warranty runs from the tax invoice date, not the made date.
          {purchase.bisRegistrationNumber ? ` • BIS: ${purchase.bisRegistrationNumber}` : ''}
        </div>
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
            <div key={d.id}>
              <div className="row-between" style={{ fontSize: 14, fontWeight: 700 }}>
                <span>{d.componentLabel}</span>
                <span style={{ color: 'var(--ink-secondary)', fontWeight: 600, fontSize: 13 }}>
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
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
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
          any repair.
        </div>
      </GlassCard>

      {/* Primary Action Pair (Item.dc.html) + Claim & Escalation Pills */}
      <div style={{ display: 'flex', gap: 10 }}>
        <button
          type="button"
          className="cta-primary"
          style={{ flex: 1.3 }}
          onClick={() => navigateSubView('handover')}
        >
          Going for repair?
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

      <div className="row-wrap">
        <button
          type="button"
          className="pill-btn"
          style={{ flex: 1 }}
          disabled={generatingClaim}
          onClick={handleGenerateClaimKit}
        >
          <FileDown size={14} /> {generatingClaim ? 'Building...' : '1-Tap Claim Kit PDF'}
        </button>
        <button
          type="button"
          className="pill-btn"
          style={{ flex: 1 }}
          onClick={() => navigateSubView('escalation')}
        >
          <Scale size={14} /> 1-Tap Escalation Kit
        </button>
      </div>

      {/* Stored Proof Summary */}
      <GlassCard style={{ padding: '12px 16px' }}>
        <div className="lab">
          Stored proof ({attachments.length} files · {serviceLogs.length} services logged
          {latestHandover ? ` · ${latestHandover.status.replace(/_/g, ' ')}` : ''})
        </div>
      </GlassCard>
    </div>
  );
};
