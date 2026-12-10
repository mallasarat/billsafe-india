import { describe, expect, it } from 'vitest';
import {
  computeGstinCheckDigit,
  evaluatePakkaBill,
  validateGstinChecksum,
} from '../src/features/pakkabill/validator';

describe('Pakka Bill GSTIN & Invoice Validator', () => {
  it('validates a genuine 15-character GSTIN with mod-36 checksum', () => {
    const prefix = '27AAACR5055K1Z';
    const check = computeGstinCheckDigit(prefix);
    const validGstin = `${prefix}${check}`;

    const res = validateGstinChecksum(validGstin);
    expect(res.validFormat).toBe(true);
    expect(res.validChecksum).toBe(true);
  });

  it('rejects a GSTIN with tampered checksum digit', () => {
    const prefix = '27AAACR5055K1Z';
    const check = computeGstinCheckDigit(prefix);
    const wrongCheck = check === '5' ? '6' : '5';
    const res = validateGstinChecksum(`${prefix}${wrongCheck}`);

    expect(res.validFormat).toBe(true);
    expect(res.validChecksum).toBe(false);
  });

  it('rejects malformed GSTIN formats', () => {
    expect(validateGstinChecksum('12345').validFormat).toBe(false);
    expect(validateGstinChecksum('27AAACR5055K0Z5').validFormat).toBe(false); // 13th char cannot be 0
  });

  it('returns verified for complete invoice details', () => {
    const gstin = `29AABCU9603R1Z${computeGstinCheckDigit('29AABCU9603R1Z')}`;
    const result = evaluatePakkaBill({
      amountMinor: 42000_00,
      sellerGstin: gstin,
      invoiceNumber: 'INV-2026-991',
      storeName: 'Croma Koramangala',
      purchaseDate: '2026-11-15',
      hasTaxMention: true,
    });

    expect(result.status).toBe('verified');
    expect(result.canSave).toBe(true);
    expect(result.missingFields).toHaveLength(0);
  });

  it('returns calm kacha note on >= ₹5,000 purchase missing GSTIN or invoice number without blocking save', () => {
    const result = evaluatePakkaBill({
      amountMinor: 18500_00,
      storeName: 'Local Mobile Junction',
      purchaseDate: '2026-11-20',
    });

    expect(result.status).toBe('kacha_warning');
    expect(result.canSave).toBe(true);
    expect(result.highValueThresholdTriggered).toBe(true);
    expect(result.guidanceTitle).toBe('Note: Possible Kacha Bill');
    expect(result.guidanceMessage).toContain('Missing GSTIN');
  });

  it('supports exempt/secondhand override so users are never falsely blocked', () => {
    const result = evaluatePakkaBill({
      amountMinor: 25000_00,
      storeName: 'OLX Seller',
      purchaseDate: '2026-11-20',
      isExemptOrSecondhand: true,
    });

    expect(result.status).toBe('exempt');
    expect(result.canSave).toBe(true);
  });
});
