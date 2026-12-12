import React, { useState } from 'react';
import { CheckCircle2, Cloud, PlusCircle } from 'lucide-react';
import { db, getOrCreateDeviceId } from '../../db/schema';
import type { Deadline, ItemCategory, PurchaseRecord, SyncableTableName } from '../../db/types';
import { createUuid, formatInrFromPaise, paiseFromRupees } from '../../lib/inr';
import { todayIstDateString } from '../../lib/date';
import { buildDefaultDeadlines } from '../deadlines/engine';
import { findBrandInCatalog } from '../claims/brandCatalog';
import { getCurrentSupabaseUser } from '../supabase/supabaseAuth';
import { enqueueOutboxMutations, stampSyncMetadata } from '../supabase/syncEngine';
import { rescheduleAllLocalReminders } from '../reminders/notificationScheduler';
import { BillSafeLogo, GlassCard, StatusTag } from '../../components';
import { t } from '../../i18n';

interface QuickHouseholdTemplate {
  key: string;
  label: string;
  defaultProduct: string;
  defaultBrand: string;
  category: ItemCategory;
  defaultRupees: number;
}

const QUICK_HOUSEHOLD_TEMPLATES: QuickHouseholdTemplate[] = [
  {
    key: 'phone',
    label: 'Primary Smartphone',
    defaultProduct: 'Smartphone',
    defaultBrand: 'Samsung',
    category: 'mobile_laptop',
    defaultRupees: 28000,
  },
  {
    key: 'laptop',
    label: 'Work / Home Laptop',
    defaultProduct: 'Laptop',
    defaultBrand: 'Apple',
    category: 'mobile_laptop',
    defaultRupees: 65000,
  },
  {
    key: 'ac',
    label: 'Split / Window AC',
    defaultProduct: '1.5T Inverter Split AC',
    defaultBrand: 'LG',
    category: 'major_appliance',
    defaultRupees: 40000,
  },
  {
    key: 'fridge',
    label: 'Refrigerator',
    defaultProduct: 'Double Door Refrigerator',
    defaultBrand: 'Whirlpool',
    category: 'major_appliance',
    defaultRupees: 32000,
  },
  {
    key: 'ro',
    label: 'Water Purifier (RO)',
    defaultProduct: 'RO + UV Water Purifier',
    defaultBrand: 'Kent RO',
    category: 'water_purifier_kitchen',
    defaultRupees: 16500,
  },
  {
    key: 'vehicle',
    label: 'Two-Wheeler / Car',
    defaultProduct: 'Activa / Two-Wheeler',
    defaultBrand: 'Honda 2Wheelers / Cars',
    category: 'vehicle',
    defaultRupees: 92000,
  },
];

interface OnboardingWizardProps {
  onComplete: () => void;
  onConnectDriveClick: () => void;
  driveConnected: boolean;
}

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  onComplete,
  onConnectDriveClick,
  driveConnected,
}) => {
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [purchaseDate, setPurchaseDate] = useState<string>(todayIstDateString());
  const [saving, setSaving] = useState(false);

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const selectedTemplates = QUICK_HOUSEHOLD_TEMPLATES.filter((tpl) =>
    selectedKeys.includes(tpl.key),
  );
  const totalValuePaise = selectedTemplates.reduce(
    (sum, tpl) => sum + paiseFromRupees(tpl.defaultRupees),
    0,
  );

  const handleQuickSetup = async () => {
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const deviceId = await getOrCreateDeviceId(db);
      const userId = getCurrentSupabaseUser()?.uid;
      const purchases: PurchaseRecord[] = [];
      const deadlines: Deadline[] = [];

      for (const tpl of selectedTemplates) {
        const brand = findBrandInCatalog(tpl.defaultBrand);
        const purchase = stampSyncMetadata<PurchaseRecord>(
          {
            id: createUuid(),
            productName: tpl.defaultProduct,
            brandId: brand?.brandId,
            brandName: brand?.displayName || tpl.defaultBrand,
            category: tpl.category,
            storeName: 'Day-1 Quick Setup',
            normalizedStoreName: 'day-1 quick setup',
            storeType: 'offline',
            purchaseDate,
            amountMinor: paiseFromRupees(tpl.defaultRupees),
            currency: 'INR',
            pakkaBillStatus: 'incomplete',
            notes: 'Added during 5-minute Home Vault Setup. Attach bill or rating plate later.',
            tags: ['day1-setup'],
            duplicateFlag: false,
            createdAt: now,
            updatedAt: now,
          },
          { deviceId, userId, nowIso: now, deletedAt: null, fallbackCreatedAt: now },
        );
        purchases.push(purchase);
        const built = buildDefaultDeadlines(purchase, todayIstDateString()).map((d) =>
          stampSyncMetadata(d, { deviceId, userId, nowIso: now, deletedAt: null }),
        );
        deadlines.push(...built);
      }

      const outboxItems: Array<{
        table: SyncableTableName;
        recordId: string;
        operation: 'upsert';
        updatedAt: string;
      }> = [
        ...purchases.map((p) => ({
          table: 'purchases' as const,
          recordId: p.id,
          operation: 'upsert' as const,
          updatedAt: p.updatedAt,
        })),
        ...deadlines.map((d) => ({
          table: 'deadlines' as const,
          recordId: d.id,
          operation: 'upsert' as const,
          updatedAt: d.updatedAt!,
        })),
      ];

      await db.transaction(
        'rw',
        [db.purchases, db.deadlines, db.reminderBackupState, db.syncOutbox],
        async () => {
          if (purchases.length > 0) await db.purchases.bulkPut(purchases);
          if (deadlines.length > 0) await db.deadlines.bulkPut(deadlines);
          await enqueueOutboxMutations(outboxItems, db, now);
          const state = await db.reminderBackupState.get('singleton');
          if (state) {
            await db.reminderBackupState.put({ ...state, onboardingCompleted: true });
          }
        },
      );

      onComplete();
      void rescheduleAllLocalReminders({ database: db }).catch(() => undefined);
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    const state = await db.reminderBackupState.get('singleton');
    if (state) {
      await db.reminderBackupState.put({ ...state, onboardingCompleted: true });
    }
    onComplete();
  };

  return (
    <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <GlassCard variant="hero">
        <div
          style={{
            position: 'absolute',
            right: 16,
            top: 14,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <BillSafeLogo size={54} />
        </div>

        <StatusTag tone="ink">Free Consumer Shield</StatusTag>
        <h2 className="h" style={{ margin: '10px 0 8px', fontSize: 23, lineHeight: 1.15, paddingRight: 54 }}>
          {t('onboarding.headline')}
        </h2>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          {t('onboarding.subhead')}
        </p>
      </GlassCard>

      <GlassCard>
        <div className="row-between">
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>{t('onboarding.connectDrive')}</div>
            <div className="muted">{t('onboarding.connectDriveHint')}</div>
          </div>
          <button
            type="button"
            className={`pill-btn pill-btn-sm ${driveConnected ? 'pill-btn-lime' : ''}`}
            onClick={onConnectDriveClick}
          >
            <Cloud size={14} /> {driveConnected ? 'Connected' : 'Connect'}
          </button>
        </div>
      </GlassCard>

      <GlassCard style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row-between">
          <div>
            <div className="h" style={{ fontWeight: 700, fontSize: 17 }}>
              {t('onboarding.checklistTitle')}
            </div>
            <div className="muted">{t('onboarding.checklistHint')}</div>
          </div>
          <StatusTag tone="lilac">{selectedKeys.length} selected</StatusTag>
        </div>

        <div className="field">
          <label htmlFor="day1-date">Default Purchase Date (editable per item later)</label>
          <input
            id="day1-date"
            type="date"
            value={purchaseDate}
            onChange={(e) => setPurchaseDate(e.target.value)}
          />
        </div>

        <div className="stagger-list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {QUICK_HOUSEHOLD_TEMPLATES.map((tpl) => {
            const active = selectedKeys.includes(tpl.key);
            return (
              <button
                key={tpl.key}
                type="button"
                onClick={() => toggleKey(tpl.key)}
                className="row-between"
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: 20,
                  cursor: 'pointer',
                  border: active ? '2px solid var(--ink-primary)' : '1px solid var(--border-glass-strong)',
                  background: active ? 'rgba(212, 242, 90, 0.35)' : 'rgba(255, 255, 255, 0.72)',
                  transition: 'all 0.2s var(--ease-spring)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--ink-primary)' }}>
                    {tpl.label}
                  </div>
                  <div className="muted">
                    {tpl.defaultBrand} · Est. {formatInrFromPaise(paiseFromRupees(tpl.defaultRupees))}
                  </div>
                </div>
                <CheckCircle2
                  size={20}
                  color={active ? 'var(--ink-primary)' : 'var(--ink-secondary)'}
                />
              </button>
            );
          })}
        </div>

        <div
          className="row-between"
          style={{
            background: 'rgba(255,255,255,0.8)',
            borderRadius: 18,
            padding: '10px 14px',
          }}
        >
          <span className="lab">Immediate Protection Value</span>
          <span className="h" style={{ fontSize: 18, fontWeight: 700 }}>
            {formatInrFromPaise(totalValuePaise)}
          </span>
        </div>

        <button
          type="button"
          className="cta-primary"
          disabled={saving || selectedKeys.length === 0}
          onClick={handleQuickSetup}
        >
          <PlusCircle size={18} />
          {saving ? 'Setting up Vault...' : `${t('onboarding.ctaPrimary')} (${selectedKeys.length})`}
        </button>

        <button type="button" className="pill-btn" onClick={handleSkip}>
          {t('onboarding.ctaSkip')}
        </button>
      </GlassCard>
    </div>
  );
};
