import { describe, expect, it } from 'vitest';
import {
  computeConsumerFeeSlab,
  evaluateEscalationReadiness,
  generateNodalOfficerNoticeText,
} from '../src/features/claims/escalationEngine';

describe('e-Jagriti Fee Slab & Section 69 Escalation Engine', () => {
  it('assigns ₹0 (Nil) filing fee at District Commission for claims up to ₹5 lakh', () => {
    const slab = computeConsumerFeeSlab(499_999_00);
    expect(slab.forumName).toBe('District Commission');
    expect(slab.feeRupeesRange).toBe('₹0');
  });

  it('assigns ₹200–₹1,000 slab at District Commission for ₹5L to ₹50L claims', () => {
    const slab1 = computeConsumerFeeSlab(650_000_00);
    expect(slab1.forumName).toBe('District Commission');
    expect(slab1.feeRupeesRange).toBe('₹200');

    const slab2 = computeConsumerFeeSlab(3_500_000_00);
    expect(slab2.forumName).toBe('District Commission');
    expect(slab2.feeRupeesRange).toBe('₹1,000');
  });

  it('computes elapsed days and 2-year Section 69 limitation deadline', () => {
    const readiness = evaluateEscalationReadiness(
      { amountMinor: 55_000_00, purchaseDate: '2026-01-15' },
      { dropOffDate: '2026-11-01', rejectionDate: '2026-11-10' },
      '2026-12-02',
    );

    expect(readiness.elapsedDaysSinceDropOff).toBe(31);
    expect(readiness.elapsedDaysSinceRejection).toBe(22);
    expect(readiness.limitationDeadline).toBe('2028-11-10');
    expect(readiness.limitationExpired).toBe(false);
    expect(readiness.feeSlab.feeRupeesRange).toBe('₹0');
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
        brandName: 'LG India',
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
