import type { PakkaBillStatus } from '../../db/types';

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const GSTIN_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Validates standard Indian 15-character GSTIN format and mod-36 checksum digit.
 */
export function validateGstinChecksum(rawGstin: string): {
  validFormat: boolean;
  validChecksum: boolean;
  normalized: string;
} {
  const normalized = rawGstin.trim().toUpperCase();
  const validFormat = GSTIN_REGEX.test(normalized);
  if (!validFormat) {
    return { validFormat: false, validChecksum: false, normalized };
  }

  let factor = 1;
  let sum = 0;
  const mod = GSTIN_CHARSET.length; // 36

  for (let i = 0; i < 14; i += 1) {
    const codePoint = GSTIN_CHARSET.indexOf(normalized[i]);
    if (codePoint < 0) {
      return { validFormat: false, validChecksum: false, normalized };
    }
    const product = codePoint * factor;
    factor = factor === 2 ? 1 : 2;
    const hash = Math.floor(product / mod) + (product % mod);
    sum += hash;
  }

  const checkCodePoint = (mod - (sum % mod)) % mod;
  const expectedChar = GSTIN_CHARSET[checkCodePoint];
  return {
    validFormat: true,
    validChecksum: normalized[14] === expectedChar,
    normalized,
  };
}

/**
 * Computes the valid 15th check digit for a 14-character GSTIN prefix (useful in tests & tooling).
 */
export function computeGstinCheckDigit(prefix14: string): string {
  const upper = prefix14.trim().toUpperCase();
  if (upper.length !== 14) {
    throw new Error('GSTIN prefix must be 14 characters');
  }
  let factor = 1;
  let sum = 0;
  const mod = GSTIN_CHARSET.length;
  for (let i = 0; i < 14; i += 1) {
    const cp = GSTIN_CHARSET.indexOf(upper[i]);
    if (cp < 0) throw new Error(`Invalid GSTIN character "${upper[i]}"`);
    const product = cp * factor;
    factor = factor === 2 ? 1 : 2;
    sum += Math.floor(product / mod) + (product % mod);
  }
  return GSTIN_CHARSET[(mod - (sum % mod)) % mod];
}

export interface PakkaBillInput {
  amountMinor: number;
  sellerGstin?: string;
  invoiceNumber?: string;
  storeName?: string;
  purchaseDate?: string;
  hasTaxMention?: boolean;
  rawText?: string;
  isExemptOrSecondhand?: boolean;
}

export interface PakkaBillAssessment {
  status: PakkaBillStatus;
  canSave: true; // Gate C: never block saving a bill
  gstinValid: boolean;
  missingFields: string[];
  guidanceTitle: string;
  guidanceMessage: string;
  highValueThresholdTriggered: boolean;
}

const HIGH_VALUE_THRESHOLD_PAISE = 500_000; // ₹5,000

export function detectTaxMention(rawText?: string): boolean {
  if (!rawText) return false;
  return /\b(CGST|SGST|IGST|UTGST|GSTIN|TAX INVOICE|GST\s*@|HSN|SAC)\b/i.test(rawText);
}

/**
 * Evaluates a purchase against GST Rule 46 essentials for Indian consumer protection.
 * Never blocks saving; warns clearly on purchases >= ₹5,000 with missing GSTIN/invoice number.
 */
export function evaluatePakkaBill(input: PakkaBillInput): PakkaBillAssessment {
  const highValue = input.amountMinor >= HIGH_VALUE_THRESHOLD_PAISE;

  if (input.isExemptOrSecondhand) {
    return {
      status: 'exempt',
      canSave: true,
      gstinValid: false,
      missingFields: [],
      guidanceTitle: 'Exempt / Secondhand Purchase',
      guidanceMessage:
        'Marked as composition-scheme, non-GST exempt seller, or secondhand purchase.',
      highValueThresholdTriggered: highValue,
    };
  }

  const gstinCheck = input.sellerGstin ? validateGstinChecksum(input.sellerGstin) : null;
  const gstinValid = Boolean(gstinCheck && gstinCheck.validFormat && gstinCheck.validChecksum);
  const hasInvoice = Boolean(input.invoiceNumber && input.invoiceNumber.trim().length > 0);
  const hasSeller = Boolean(input.storeName && input.storeName.trim().length > 0);
  const hasDate = Boolean(input.purchaseDate && /^\d{4}-\d{2}-\d{2}$/.test(input.purchaseDate));
  const hasTax = Boolean(input.hasTaxMention || detectTaxMention(input.rawText) || gstinValid);

  const missingFields: string[] = [];
  if (!gstinValid) missingFields.push('Valid 15-char GSTIN');
  if (!hasInvoice) missingFields.push('Invoice / Bill Number');
  if (!hasSeller) missingFields.push('Seller Name');
  if (!hasDate) missingFields.push('Purchase Date');
  if (!hasTax) missingFields.push('CGST/SGST/IGST Tax Breakup');

  if (gstinValid && hasInvoice && hasSeller && hasDate && hasTax) {
    return {
      status: 'verified',
      canSave: true,
      gstinValid: true,
      missingFields: [],
      guidanceTitle: 'Pakka Bill Verified',
      guidanceMessage:
        'GST Rule 46 essentials verified (valid GSTIN checksum, invoice number, seller & tax indicator).',
      highValueThresholdTriggered: highValue,
    };
  }

  // Flag Kacha Bill warning when GSTIN or Invoice Number is missing (especially >= ₹5,000)
  if (!gstinValid || !hasInvoice) {
    return {
      status: 'kacha_warning',
      canSave: true,
      gstinValid,
      missingFields,
      guidanceTitle: 'Possible Kacha Bill Warning',
      guidanceMessage:
        'Missing GSTIN or Tax Invoice number. Brands often reject rough estimates during warranty claims—ask the shop for a proper GST Tax Invoice before leaving.',
      highValueThresholdTriggered: highValue,
    };
  }

  return {
    status: 'incomplete',
    canSave: true,
    gstinValid,
    missingFields,
    guidanceTitle: 'Incomplete Bill Details',
    guidanceMessage: `Missing ${missingFields.join(', ')}. Verify details so warranty claims are not delayed.`,
    highValueThresholdTriggered: highValue,
  };
}
