import React, { useState } from 'react';
import { Camera, FileCheck, Save } from 'lucide-react';
import { db, getOrCreateBackupState, getOrCreateDeviceId } from '../../db/schema';
import type {
  AttachmentBlob,
  RepairHandover,
  RepairHandoverStatus,
  SyncableTableName,
} from '../../db/types';
import { createUuid } from '../../lib/inr';
import { todayIstDateString } from '../../lib/date';
import { getCurrentSupabaseUser } from '../supabase/supabaseAuth';
import { enqueueOutboxMutations, stampSyncMetadata } from '../supabase/syncEngine';
import { prepareFileForVault } from '../capture/imageCompression';
import { BackHeader, GlassCard } from '../../components';

interface HandoverShieldModalProps {
  purchaseId: string;
  productLabel?: string;
  existingHandover?: RepairHandover;
  onClose: () => void;
  onSaved: () => void;
}

const PHOTO_SLOT_LABELS = ['Front panel', 'Corners', 'Ports', 'Stickers'];

export const HandoverShieldModal: React.FC<HandoverShieldModalProps> = ({
  purchaseId,
  productLabel = 'Device',
  existingHandover,
  onClose,
  onSaved,
}) => {
  const [step, setStep] = useState<'photos' | 'jobcard' | 'rejected'>('photos');
  const [serviceCenterName, setServiceCenterName] = useState(
    existingHandover?.serviceCenterName || '',
  );
  const [ticketNumber, setTicketNumber] = useState(existingHandover?.ticketNumber || '');
  const [dropOffDate, setDropOffDate] = useState(
    existingHandover?.dropOffDate || todayIstDateString(),
  );
  const [promisedDate, setPromisedDate] = useState(existingHandover?.promisedDate || '');
  const [status, setStatus] = useState<RepairHandoverStatus>(
    existingHandover?.status || 'in_repair',
  );
  const [rejectionReason, setRejectionReason] = useState(existingHandover?.rejectionReason || '');
  const [rejectionDate, setRejectionDate] = useState(existingHandover?.rejectionDate || '');
  const [nchDocket, setNchDocket] = useState(existingHandover?.nchDocketNumber || '');

  const [conditionPhotos, setConditionPhotos] = useState<AttachmentBlob[]>([]);
  const [jobCardBlob, setJobCardBlob] = useState<AttachmentBlob | null>(null);
  const [saving, setSaving] = useState(false);

  const existingPhotoCount = existingHandover?.preHandoverPhotoIds.length || 0;
  const totalPhotosCount = existingPhotoCount + conditionPhotos.length;

  const handleConditionPhotos = async (files: FileList | null) => {
    if (!files) return;
    const remaining = Math.max(0, 4 - totalPhotosCount);
    if (remaining === 0) return;
    const now = new Date().toISOString();
    const list = Array.from(files).slice(0, remaining);
    const state = await getOrCreateBackupState(db);
    const keepOriginal = Boolean(state.keepOriginalImages);
    const created: AttachmentBlob[] = [];
    for (const f of list) {
      const prep = await prepareFileForVault(f, { keepOriginal });
      created.push({
        id: createUuid(),
        purchaseId,
        kind: 'handover_photo',
        mimeType: prep.mimeType,
        fileName: prep.fileName,
        width: prep.width,
        height: prep.height,
        byteSize: prep.byteSize,
        blob: prep.buffer,
        capturedAt: now,
      });
    }
    setConditionPhotos((prev) => [...prev, ...created]);
  };

  const handleJobCardFile = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    const state = await getOrCreateBackupState(db);
    const prep = await prepareFileForVault(f, {
      keepOriginal: Boolean(state.keepOriginalImages),
    });
    setJobCardBlob({
      id: createUuid(),
      purchaseId,
      kind: 'job_card',
      mimeType: prep.mimeType,
      fileName: prep.fileName,
      width: prep.width,
      height: prep.height,
      byteSize: prep.byteSize,
      blob: prep.buffer,
      capturedAt: new Date().toISOString(),
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serviceCenterName.trim()) return;
    setSaving(true);

    try {
      const now = new Date().toISOString();
      const deviceId = await getOrCreateDeviceId(db);
      const userId = getCurrentSupabaseUser()?.uid ?? existingHandover?.userId;
      const photoIds = [
        ...(existingHandover?.preHandoverPhotoIds || []),
        ...conditionPhotos.map((p) => p.id),
      ];

      const stampedPhotos = conditionPhotos.map((p) =>
        stampSyncMetadata(p, {
          deviceId,
          userId,
          nowIso: now,
          deletedAt: null,
          fallbackCreatedAt: p.capturedAt,
        }),
      );
      const stampedJobCard = jobCardBlob
        ? stampSyncMetadata(jobCardBlob, {
            deviceId,
            userId,
            nowIso: now,
            deletedAt: null,
            fallbackCreatedAt: jobCardBlob.capturedAt,
          })
        : null;

      const record = stampSyncMetadata<RepairHandover>(
        {
          id: existingHandover?.id || createUuid(),
          userId,
          deviceId,
          purchaseId,
          ticketNumber: ticketNumber.trim() || undefined,
          serviceCenterName: serviceCenterName.trim(),
          dropOffDate,
          promisedDate: promisedDate || undefined,
          rejectionDate:
            status === 'claim_rejected'
              ? rejectionDate || todayIstDateString()
              : rejectionDate || undefined,
          status,
          preHandoverPhotoIds: photoIds,
          jobCardAttachmentId: stampedJobCard?.id || existingHandover?.jobCardAttachmentId,
          rejectionReason: rejectionReason.trim() || undefined,
          nchDocketNumber: nchDocket.trim() || undefined,
          createdAt: existingHandover?.createdAt || now,
          updatedAt: existingHandover?.updatedAt || now,
          deletedAt: null,
          version: existingHandover?.version ?? 0,
        },
        {
          deviceId,
          userId,
          nowIso: now,
          deletedAt: null,
          fallbackCreatedAt: existingHandover?.createdAt || now,
        },
      );

      const outboxItems: Array<{
        table: SyncableTableName;
        recordId: string;
        operation: 'upsert';
        updatedAt: string;
      }> = [
        {
          table: 'handovers',
          recordId: record.id,
          operation: 'upsert',
          updatedAt: record.updatedAt,
        },
      ];
      for (const p of stampedPhotos) {
        outboxItems.push({
          table: 'attachments',
          recordId: p.id,
          operation: 'upsert',
          updatedAt: p.updatedAt!,
        });
      }
      if (stampedJobCard) {
        outboxItems.push({
          table: 'attachments',
          recordId: stampedJobCard.id,
          operation: 'upsert',
          updatedAt: stampedJobCard.updatedAt!,
        });
      }

      await db.transaction('rw', [db.handovers, db.attachments, db.syncOutbox], async () => {
        if (stampedPhotos.length > 0) await db.attachments.bulkPut(stampedPhotos);
        if (stampedJobCard) await db.attachments.put(stampedJobCard);
        await db.handovers.put(record);
        await enqueueOutboxMutations(outboxItems, db, now);
      });

      onSaved();
    } finally {
      setSaving(false);
    }
  };

  const timeStampLabel = `${todayIstDateString().slice(5)} · Logged`;

  return (
    <form onSubmit={handleSave} className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <BackHeader
        eyebrow={`Handover Shield · ${productLabel}`}
        title="Before you hand it over"
        backLabel="Back to item"
        onBack={onClose}
      />

      {/* 3-Step Pills (Handover.dc.html) */}
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className={`chip ${step === 'photos' ? 'active' : ''}`}
          style={{ flex: 1, padding: '0 10px' }}
          onClick={() => setStep('photos')}
        >
          1 Photos
        </button>
        <button
          type="button"
          className={`chip ${step === 'jobcard' ? 'active' : ''}`}
          style={{ flex: 1, padding: '0 10px' }}
          onClick={() => setStep('jobcard')}
        >
          2 Job card
        </button>
        <button
          type="button"
          className={`chip ${step === 'rejected' ? 'active' : ''}`}
          style={{ flex: 1, padding: '0 10px' }}
          onClick={() => setStep('rejected')}
        >
          3 If rejected
        </button>
      </div>

      {/* Step 1: 2x2 Condition Photo Grid */}
      <GlassCard style={{ padding: 14 }}>
        <div className="row-between" style={{ margin: '0 2px 10px' }}>
          <span style={{ fontWeight: 700, fontSize: 15 }}>Show it is undamaged</span>
          <span className="lab">{Math.min(4, totalPhotosCount)} of 4 photos</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
          {PHOTO_SLOT_LABELS.map((slotLabel, idx) => {
            const filled = idx < totalPhotosCount;
            return (
              <label
                key={slotLabel}
                className={`photo-slot ${filled ? 'full' : 'empty'}`}
              >
                {filled ? (
                  <>
                    <span className="photo-label">{slotLabel}</span>
                    <span className="photo-stamp">{timeStampLabel}</span>
                  </>
                ) : (
                  <>
                    <Camera size={24} strokeWidth={2.2} color="var(--ink-primary)" />
                    <span>{slotLabel}</span>
                  </>
                )}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    handleConditionPhotos(e.target.files);
                    e.currentTarget.value = '';
                  }}
                />
              </label>
            );
          })}
        </div>
        {totalPhotosCount < 4 && (
          <div style={{ marginTop: 10 }}>
            <label className="pill-btn pill-btn-sm" style={{ cursor: 'pointer' }}>
              <Camera size={13} /> Take photo with camera
              <input
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: 'none' }}
                onChange={(e) => {
                  handleConditionPhotos(e.target.files);
                  e.currentTarget.value = '';
                }}
              />
            </label>
          </div>
        )}
      </GlassCard>

      {/* Step 2: Job Card & Service Center Details */}
      <GlassCard style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="field">
          <label htmlFor="sc-name">Service centre *</label>
          <input
            id="sc-name"
            required
            placeholder="e.g. Authorised · Madhapur"
            value={serviceCenterName}
            onChange={(e) => setServiceCenterName(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="ticket-no">Ticket no.</label>
            <input
              id="ticket-no"
              placeholder="Add from job card"
              value={ticketNumber}
              onChange={(e) => setTicketNumber(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="repair-status">Status</label>
            <select
              id="repair-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as RepairHandoverStatus)}
            >
              <option value="in_repair">In Repair</option>
              <option value="resolved">Resolved</option>
              <option value="claim_rejected">Claim Rejected</option>
              <option value="escalated_nodal">Escalated to Brand Head Office</option>
              <option value="escalated_nch">Formal Written Escalation</option>
              <option value="escalated_ejagriti">Dispute Under Review</option>
            </select>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div className="field">
            <label htmlFor="drop-date">Drop-off date</label>
            <input
              id="drop-date"
              type="date"
              value={dropOffDate}
              onChange={(e) => setDropOffDate(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="prom-date">Promised by</label>
            <input
              id="prom-date"
              type="date"
              value={promisedDate}
              onChange={(e) => setPromisedDate(e.target.value)}
            />
          </div>
        </div>

        <label className="pill-btn" style={{ cursor: 'pointer' }}>
          <FileCheck size={14} />{' '}
          {jobCardBlob ? `Job Card Attached (${jobCardBlob.fileName})` : 'Scan / Attach Signed Job Card'}
          <input
            type="file"
            accept="image/*,application/pdf"
            style={{ display: 'none' }}
            onChange={(e) => {
              handleJobCardFile(e.target.files);
              e.currentTarget.value = '';
            }}
          />
        </label>
      </GlassCard>

      {/* Step 3: Rejection / Dispute Log (Always accessible, highlighted on Step 3 or Claim Rejected) */}
      {(step === 'rejected' || status === 'claim_rejected' || rejectionReason) && (
        <GlassCard className="view-enter" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="h" style={{ fontWeight: 700, fontSize: 15 }}>
            If rejected — dispute log
          </div>
          <div className="field">
            <label htmlFor="rej-reason">Written rejection reason / remarks</label>
            <textarea
              id="rej-reason"
              rows={2}
              placeholder="Always demand a written inspection report before leaving."
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div className="field">
              <label htmlFor="rej-date">Rejection date</label>
              <input
                id="rej-date"
                type="date"
                value={rejectionDate}
                onChange={(e) => setRejectionDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="nch-docket">Escalation reference #</label>
              <input
                id="nch-docket"
                placeholder="Docket #"
                value={nchDocket}
                onChange={(e) => setNchDocket(e.target.value)}
              />
            </div>
          </div>
        </GlassCard>
      )}

      <button type="submit" className="cta-primary" disabled={saving}>
        <Save size={17} /> {saving ? 'Saving...' : 'Save handover proof'}
      </button>
      <div className="muted" style={{ textAlign: 'center', fontSize: 12 }}>
        Photograph the signed job card before you leave the centre.
      </div>
    </form>
  );
};
