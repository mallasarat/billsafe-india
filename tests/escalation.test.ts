import { describe, expect, it } from 'vitest';
import {
  computeConsumerFeeSlab,
  evaluateEscalationReadiness,
  generateNodalOfficerNoticeText,
} from '../src/features/claims/escalationEngine';

describe('Service Tier & 2-Year Record Escalation Engine', () => {
  it('assigns Standard Care Tier and <= ₹5L bracket for claims up to ₹5 lakh', () => {
    const slab = computeConsumerFeeSlab(499_999_00);
    expect(slab.forumName).toBe('Standard Care Tier');
    expect(slab.feeRupeesRange).toBe('≤ ₹5L');
  });

  it('assigns ₹5L–₹50L tiers at Standard Care Tier for ₹5L to ₹50L claims', () => {
    const slab1 = computeConsumerFeeSlab(650_000_00);
    expect(slab1.forumName).toBe('Standard Care Tier');
    expect(slab1.feeRupeesRange).toBe('₹5L–₹10L');

    const slab2 = computeConsumerFeeSlab(3_500_000_00);
    expect(slab2.forumName).toBe('Standard Care Tier');
    expect(slab2.feeRupeesRange).toBe('₹20L–₹50L');
  });

  it('computes elapsed days and 2-year record window deadline', () => {
    const readiness = evaluateEscalationReadiness(
      { amountMinor: 55_000_00, purchaseDate: '2026-01-15' },
      { dropOffDate: '2026-11-01', rejectionDate: '2026-11-10' },
      '2026-12-02',
    );

    expect(readiness.elapsedDaysSinceDropOff).toBe(31);
    expect(readiness.elapsedDaysSinceRejection).toBe(22);
    expect(readiness.limitationDeadline).toBe('2028-11-10');
    expect(readiness.limitationExpired).toBe(false);
    expect(readiness.feeSlab.feeRupeesRange).toBe('≤ ₹5L');
  });

  it('generates formal 15-day Nodal Officer notice containing invoice, ticket & relief', () => {
    const notice = generateNodalOfficerNoticeText({
      buyerName: 'Aarav Sharma',
      buyerPhoneOrEmail: 'aarav@example.com',
      requestedRelief: 'Free Warranty Repair',
      nodalEmail: 'serviceindia@lge.com',
      today: '2026-12-02',
      purchase: {
        id: 'p-1',
        productName: '1.5T Dual Inverter Split AC',
        brandName: 'LG',
        category: 'major_appliance',
        storeName: 'Reliance Digital',
        normalizedStoreName: 'reliance digital',
        storeType: 'offline',
        purchaseDate: '2026-04-10',
        amountMinor: 42_000_00,
        currency: 'INR',
        invoiceNumber: 'RD-8812',
        pakkaBillStatus: 'verified',
        tags: [],
        duplicateFlag: false,
        createdAt: '2026-04-10T10:00:00Z',
        updatedAt: '2026-04-10T10:00:00Z',
      },
      handover: {
        id: 'h-1',
        purchaseId: 'p-1',
        ticketNumber: 'RNP261101001',
        serviceCenterName: 'LG Authorized Care',
        dropOffDate: '2026-11-12',
        status: 'claim_rejected',
        preHandoverPhotoIds: ['ph-1', 'ph-2'],
        rejectionReason: 'Claimed external liquid ingress without evidence',
        createdAt: '2026-11-12T10:00:00Z',
        updatedAt: '2026-11-12T10:00:00Z',
      },
    });

    expect(notice).toContain('RD-8812');
    expect(notice).toContain('RNP261101001');
    expect(notice).toContain('Free Warranty Repair');
    expect(notice).toContain('15 calendar days');
  });
});
