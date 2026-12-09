import type {
  Deadline,
  DeadlineStatus,
  DeadlineType,
  ItemCategory,
  PurchaseRecord,
  ServiceLog,
} from '../../db/types';
import { addDays, addMonths, daysBetween, todayIstDateString } from '../../lib/date';
import { createUuid } from '../../lib/inr';

export interface CategoryPresetSpec {
  label: string;
  requiresInstallationReport: boolean;
  returnDays?: number;
  unitWarrantyMonths?: number;
  componentWarranty?: { label: string; months: number };
  recurringService?: { label: string; months: number; type: DeadlineType };
  extraDeadlines?: Array<{ label: string; months: number; type: DeadlineType }>;
  expectedLifespanYears: number;
}

export const CATEGORY_PRESETS: Record<ItemCategory, CategoryPresetSpec> = {
  major_appliance: {
    label: 'Major Home Appliance (AC / Fridge / Washing Machine / TV)',
    requiresInstallationReport: true,
    returnDays: 7,
    unitWarrantyMonths: 12,
    componentWarranty: { label: 'Compressor / Motor Warranty', months: 120 },
    recurringService: { label: 'Periodic AC / Appliance Service', months: 6, type: 'service' },
    expectedLifespanYears: 9,
  },
  mobile_laptop: {
    label: 'Mobile / Laptop / Tablet',
    requiresInstallationReport: false,
    returnDays: 7,
    unitWarrantyMonths: 12,
    componentWarranty: { label: 'In-Box Accessories / Charger Warranty', months: 6 },
    expectedLifespanYears: 4,
  },
  water_purifier_kitchen: {
    label: 'Water Purifier (RO) & Kitchen Appliance',
    requiresInstallationReport: true,
    returnDays: 7,
    unitWarrantyMonths: 12,
    recurringService: { label: 'RO Filter / AMC Service Cycle', months: 12, type: 'amc' },
    expectedLifespanYears: 7,
  },
  power_backup_audio: {
    label: 'Inverter Battery / UPS / Audio',
    requiresInstallationReport: false,
    unitWarrantyMonths: 24,
    componentWarranty: { label: 'Pro-Rata Battery Warranty', months: 60 },
    expectedLifespanYears: 4,
  },
  vehicle: {
    label: 'Two-Wheeler / Car',
    requiresInstallationReport: false,
    unitWarrantyMonths: 24,
    recurringService: { label: '6-Month PUC Renewal', months: 6, type: 'renewal' },
    extraDeadlines: [
      { label: '12-Month Vehicle Insurance Renewal', months: 12, type: 'renewal' },
      { label: 'Periodic Authorized Service', months: 6, type: 'service' },
    ],
    expectedLifespanYears: 10,
  },
  furniture_mattress: {
    label: 'Furniture & Mattress',
    requiresInstallationReport: false,
    unitWarrantyMonths: 60,
    expectedLifespanYears: 8,
  },
  other: {
    label: 'Other High-Value Household Item',
    requiresInstallationReport: false,
    unitWarrantyMonths: 12,
    expectedLifespanYears: 5,
  },
};

export function resolveDeadlineStatus(
  dueDate: string,
  currentStatus: DeadlineStatus,
  today: string = todayIstDateString(),
): DeadlineStatus {
  if (currentStatus === 'completed') return 'completed';
  return daysBetween(today, dueDate) < 0 ? 'expired' : 'active';
}

/**
 * Generates split warranties, return window, AMC/PUC cycles, and protection plan deadlines
 * strictly anchored to purchaseDate (Indian warranties begin from the Tax Invoice date).
 */
export function buildDefaultDeadlines(
  purchase: Pick<PurchaseRecord, 'id' | 'category' | 'purchaseDate' | 'protectionPlan'>,
  today: string = todayIstDateString(),
): Deadline[] {
  const preset = CATEGORY_PRESETS[purchase.category] ?? CATEGORY_PRESETS.other;
  const result: Deadline[] = [];

  if (preset.returnDays) {
    const dueDate = addDays(purchase.purchaseDate, preset.returnDays);
    result.push({
      id: createUuid(),
      purchaseId: purchase.id,
      type: 'return',
      componentLabel: `${preset.returnDays}-Day Return / Replacement Window`,
      dueDate,
      source: 'preset',
      manuallyOverridden: false,
      status: resolveDeadlineStatus(dueDate, 'active', today),
    });
  }

  if (preset.unitWarrantyMonths) {
    const dueDate = addMonths(purchase.purchaseDate, preset.unitWarrantyMonths);
    result.push({
      id: createUuid(),
      purchaseId: purchase.id,
      type: 'warranty',
      componentLabel:
        purchase.category === 'power_backup_audio'
          ? `Flat Replacement Warranty (${preset.unitWarrantyMonths}m)`
          : `Comprehensive Unit Warranty (${preset.unitWarrantyMonths}m)`,
      dueDate,
      source: 'preset',
      manuallyOverridden: false,
      status: resolveDeadlineStatus(dueDate, 'active', today),
    });
  }

  if (preset.componentWarranty) {
    const dueDate = addMonths(purchase.purchaseDate, preset.componentWarranty.months);
    result.push({
      id: createUuid(),
      purchaseId: purchase.id,
      type: 'warranty',
      componentLabel: preset.componentWarranty.label,
      dueDate,
      source: 'preset',
      manuallyOverridden: false,
      status: resolveDeadlineStatus(dueDate, 'active', today),
    });
  }

  if (preset.recurringService) {
    const dueDate = addMonths(purchase.purchaseDate, preset.recurringService.months);
    result.push({
      id: createUuid(),
      purchaseId: purchase.id,
      type: preset.recurringService.type,
      componentLabel: preset.recurringService.label,
      dueDate,
      recurrenceMonths: preset.recurringService.months,
      source: 'preset',
      manuallyOverridden: false,
      status: resolveDeadlineStatus(dueDate, 'active', today),
    });
  }

  if (preset.extraDeadlines) {
    for (const extra of preset.extraDeadlines) {
      const dueDate = addMonths(purchase.purchaseDate, extra.months);
      result.push({
        id: createUuid(),
        purchaseId: purchase.id,
        type: extra.type,
        componentLabel: extra.label,
        dueDate,
        recurrenceMonths: extra.months,
        source: 'preset',
        manuallyOverridden: false,
        status: resolveDeadlineStatus(dueDate, 'active', today),
      });
    }
  }

  if (purchase.protectionPlan && purchase.protectionPlan.endDate) {
    result.push({
      id: createUuid(),
      purchaseId: purchase.id,
      type: 'extended_warranty',
      componentLabel: `${purchase.protectionPlan.providerName} Protection Plan`,
      dueDate: purchase.protectionPlan.endDate,
      source: 'manual',
      manuallyOverridden: false,
      status: resolveDeadlineStatus(purchase.protectionPlan.endDate, 'active', today),
    });
  }

  return result;
}

/**
 * Logs a service completion and schedules the next recurring cycle from servicedDate.
 */
export function applyMarkServiced(
  deadline: Deadline,
  input: {
    servicedDate: string;
    providerName?: string;
    costMinor?: number;
    notes?: string;
    attachmentId?: string;
  },
  today: string = todayIstDateString(),
): {
  serviceLog: ServiceLog;
  updatedDeadline: Deadline;
  nextDeadline?: Deadline;
} {
  const serviceLog: ServiceLog = {
    id: createUuid(),
    purchaseId: deadline.purchaseId,
    deadlineId: deadline.id,
    servicedDate: input.servicedDate,
    providerName: input.providerName,
    costMinor: input.costMinor,
    notes: input.notes,
    attachmentId: input.attachmentId,
  };

  const updatedDeadline: Deadline = {
    ...deadline,
    status: 'completed',
  };

  let nextDeadline: Deadline | undefined;
  if (deadline.recurrenceMonths && deadline.recurrenceMonths > 0) {
    const nextDue = addMonths(input.servicedDate, deadline.recurrenceMonths);
    nextDeadline = {
      id: createUuid(),
      purchaseId: deadline.purchaseId,
      type: deadline.type,
      componentLabel: deadline.componentLabel,
      dueDate: nextDue,
      recurrenceMonths: deadline.recurrenceMonths,
      source: 'service_cycle',
      manuallyOverridden: false,
      status: resolveDeadlineStatus(nextDue, 'active', today),
    };
  }

  return { serviceLog, updatedDeadline, nextDeadline };
}

export type UrgencyTier = 'overdue' | 'critical' | 'upcoming' | 'normal' | 'completed' | 'expired';

export function getDeadlineUrgency(
  deadline: Deadline,
  today: string = todayIstDateString(),
): { tier: UrgencyTier; daysRemaining: number } {
  const diff = daysBetween(today, deadline.dueDate);
  if (deadline.status === 'completed') return { tier: 'completed', daysRemaining: diff };
  if (diff < 0) return { tier: 'expired', daysRemaining: diff };
  if (diff <= 7) return { tier: 'critical', daysRemaining: diff };
  if (diff <= 30) return { tier: 'upcoming', daysRemaining: diff };
  return { tier: 'normal', daysRemaining: diff };
}
