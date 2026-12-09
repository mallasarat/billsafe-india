import React, { useState } from 'react';
import { Copy, Check, ExternalLink, FileDown } from 'lucide-react';
import type { AttachmentBlob, BrandSupport, PurchaseRecord, RepairHandover } from '../../db/types';
import {
  CONSUMER_RIGHTS_CHEAT_CARD,
  evaluateEscalationReadiness,
  generateNodalOfficerNoticeText,
} from './escalationEngine';
import { generateEscalationKitPdf } from './pdfGenerator';
import { copyTextToClipboard, shareOrDownloadBytes } from '../../lib/download';
import { formatDisplayDate } from '../../lib/date';
import { BackHeader, GlassCard, StatusTag } from '../../components';
import { t } from '../../i18n';

interface EscalationWizardProps {
  purchase: PurchaseRecord;
  handover?: RepairHandover;
  brandSupport?: BrandSupport;
  attachments: AttachmentBlob[];
  onClose: () => void;
}

export const EscalationWizard: React.FC<EscalationWizardProps> = ({
  purchase,
  handover,
  brandSupport,
  attachments,
  onClose,
}) => {
  const [buyerName, setBuyerName] = useState('');
  const [buyerContact, setBuyerContact] = useState('');
  const [relief, setRelief] = useState<'Free Warranty Repair' | 'Product Replacement' | 'Full Refund'>(
    'Free Warranty Repair',
  );
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const readiness = evaluateEscalationReadiness(purchase, handover);
  const noticeText = generateNodalOfficerNoticeText({
    buyerName,
    buyerPhoneOrEmail: buyerContact,
    purchase,
    handover,
    requestedRelief: relief,
    nodalEmail: brandSupport?.nodalOfficerEmail,
  });

  const handleCopyNotice = async () => {
    const ok = await copyTextToClipboard(noticeText);
    if (ok) {
      setCopied(true);
      setStatusError(null);
      setTimeout(() => setCopied(false), 1800);
    } else {
      setStatusError('Clipboard unavailable — please select and copy the notice text manually.');
    }
  };

  const handleExportPdf = async () => {
    setExporting(true);
    setStatusError(null);
    try {
      const pdfBytes = await generateEscalationKitPdf({
        purchase,
        handover,
        attachments,
        buyerName,
        buyerPhoneOrEmail: buyerContact,
        requestedRelief: relief,
        nodalEmail: brandSupport?.nodalOfficerEmail,
      });
      await shareOrDownloadBytes({
        bytes: pdfBytes,
        fileName: `BillSafe-Escalation-${purchase.brandName.replace(/\s+/g, '-')}.pdf`,
        mimeType: 'application/pdf',
        title: `Escalation Bundle — ${purchase.productName}`,
      });
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to generate escalation PDF.');
    } finally {
      setExporting(false);
    }
  };

  const daysElapsed = readiness.elapsedDaysSinceDropOff;

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <BackHeader
        eyebrow={`Escalation Kit · ${purchase.brandName}`}
        title="Claim rejected? Push back."
        backLabel="Back to item"
        onBack={onClose}
      />

      {statusError && <div className="toast-banner">{statusError}</div>}

      {/* Tilted Lime Days Badge Card (Escalation.dc.html) */}
      <GlassCard style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: 22,
            background: 'var(--lime)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            flex: 'none',
            transform: 'rotate(-4deg)',
          }}
        >
          <span className="h" style={{ fontSize: 24, fontWeight: 700, lineHeight: 1 }}>
            {daysElapsed}
          </span>
          <span style={{ fontSize: 10, fontWeight: 700 }}>DAYS</span>
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>
            {handover ? 'Since drop-off / dispute' : 'Section 69 statutory window'}
          </div>
          <div className="muted" style={{ marginTop: 2 }}>
            {handover
              ? `15-day brand reply window (${Math.max(0, 15 - daysElapsed)}d left). `
              : ''}
            2-year limit until {formatDisplayDate(readiness.limitationDeadline)} (
            {readiness.limitationDaysRemaining}d left).
          </div>
        </div>
      </GlassCard>

      {/* Numbered 2-Step Escalation Card */}
      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          <div
            style={{
              flex: 'none',
              width: 32,
              height: 32,
              borderRadius: 16,
              background: 'var(--ink-primary)',
              color: 'var(--lime)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            1
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>Nodal officer notice</div>
            <div className="muted" style={{ marginTop: 2 }}>
              Polite, firm email with your invoice, serial, ticket and timeline filled in.
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <StatusTag tone="mint">Ready to send</StatusTag>
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="esc-buyer">Your Full Name</label>
            <input
              id="esc-buyer"
              placeholder="e.g. Ananya Rao"
              value={buyerName}
              onChange={(e) => setBuyerName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="esc-contact">Phone / Email</label>
            <input
              id="esc-contact"
              placeholder="Phone or Email"
              value={buyerContact}
              onChange={(e) => setBuyerContact(e.target.value)}
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="esc-relief">Requested Relief</label>
          <select
            id="esc-relief"
            value={relief}
            onChange={(e) =>
              setRelief(
                e.target.value as 'Free Warranty Repair' | 'Product Replacement' | 'Full Refund',
              )
            }
          >
            <option value="Free Warranty Repair">Free Warranty Repair</option>
            <option value="Product Replacement">Product Replacement</option>
            <option value="Full Refund">Full Refund</option>
          </select>
        </div>

        <textarea
          readOnly
          rows={6}
          value={noticeText}
          className="mono"
          style={{
            width: '100%',
            fontSize: 11.5,
            lineHeight: 1.45,
            padding: 12,
            borderRadius: 16,
            border: '1px solid var(--border-glass-strong)',
            background: 'rgba(255, 255, 255, 0.78)',
            color: 'var(--ink-primary)',
          }}
        />

        <div className="row-wrap">
          <button type="button" className="pill-btn pill-btn-sm" onClick={handleCopyNotice}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? 'Copied Notice' : 'Copy Notice'}
          </button>
          {brandSupport?.nodalOfficerEmail && (
            <a
              className="pill-btn pill-btn-sm"
              href={`mailto:${brandSupport.nodalOfficerEmail}?subject=${encodeURIComponent(`15-Day Formal Grievance Notice — ${purchase.productName}`)}&body=${encodeURIComponent(noticeText)}`}
            >
              <ExternalLink size={14} /> Email Nodal Officer
            </a>
          )}
        </div>

        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', paddingTop: 4 }}>
          <div
            style={{
              flex: 'none',
              width: 32,
              height: 32,
              borderRadius: 16,
              background: '#fff',
              border: '2px solid var(--ink-primary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: 14,
            }}
          >
            2
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>1915 and e-Jagriti bundle</div>
            <div className="muted" style={{ marginTop: 2 }}>
              Indexed PDF: synopsis, memo of details, invoice, job card and photos as annexures.
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <StatusTag tone="amber">{readiness.feeSlab.forumName}</StatusTag>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* Your Rights, On One Card (Escalation.dc.html) */}
      <GlassCard style={{ padding: '14px 16px' }}>
        <div className="h" style={{ fontSize: 15, fontWeight: 700 }}>
          Your rights, on one card
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 10 }}>
          <div style={{ background: 'rgba(255,255,255,0.8)', borderRadius: 18, padding: '10px 12px' }}>
            <div className="h" style={{ fontSize: 20, fontWeight: 700 }}>
              {readiness.feeSlab.feeLabel.split(' ')[0]}
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              {readiness.feeSlab.feeLabel}
            </div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.8)', borderRadius: 18, padding: '10px 12px' }}>
            <div className="h" style={{ fontSize: 20, fontWeight: 700 }}>No lawyer</div>
            <div className="muted" style={{ fontSize: 12 }}>
              file online where you live
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 10, fontSize: 12 }}>
          <a
            href={CONSUMER_RIGHTS_CHEAT_CARD.nchUrl}
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--violet-link)', fontWeight: 700 }}
          >
            NCH 1915
          </a>
          <a
            href={CONSUMER_RIGHTS_CHEAT_CARD.eJagritiUrl}
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--violet-link)', fontWeight: 700 }}
          >
            e-Jagriti Portal
          </a>
        </div>
      </GlassCard>

      <button type="button" className="cta-primary" disabled={exporting} onClick={handleExportPdf}>
        <FileDown size={17} />
        {exporting ? 'Generating PDF bundle...' : 'Export escalation bundle'}
      </button>

      <div className="muted" style={{ textAlign: 'center', fontSize: 11.5 }}>
        {t('claims.disclaimer')}
      </div>
    </div>
  );
};
