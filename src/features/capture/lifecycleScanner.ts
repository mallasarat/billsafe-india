import type { ItemCategory } from '../../db/types';
import { addYears, monthsBetweenYearMonth, todayIstDateString } from '../../lib/date';
import { CATEGORY_PRESETS } from '../deadlines/engine';

export interface LifecycleScanResult {
  mfgDate?: string; // YYYY-MM (strictly informational/fallback; never replaces purchaseDate)
  mfgAgeMonths?: number;
  oldStockWarning: boolean;
  oldStockPriority: 'none' | 'standard' | 'high';
  oldStockMessage?: string;
  bisRegistrationNumber?: string;
  bisType?: 'CRS' | 'ISI';
  bisLookupUrl?: string;
  modelNumber?: string;
  serialOrImei?: string;
  expectedEndOfLife?: string; // YYYY-MM-DD
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

/**
 * Extracts Month & Year of Manufacture (YYYY-MM) from box labels or rating plates.
 */
export function extractMfgDate(rawText: string): string | undefined {
  // Pattern 1: MFG 08/2025 or MFD: 08-2025 or Month & Year of Manufacture: 08/2025
  const numericMatch =
    /(?:MFG|MFD|DOM|MANUFACTURED|MONTH\s*&\s*YEAR\s*OF\s*MANUFACTURE|DATE\s*OF\s*(?:MFG|MANUFACTURE))[^0-9A-Z]{0,12}(0?[1-9]|1[0-2])[/-](20\d{2})/i.exec(
      rawText,
    );
  if (numericMatch) {
    return `${numericMatch[2]}-${numericMatch[1].padStart(2, '0')}`;
  }

  const isoYmMatch = /(?:MFG|MFD|DOM)[^0-9]{0,12}(20\d{2})[/-](0?[1-9]|1[0-2])/i.exec(rawText);
  if (isoYmMatch) {
    return `${isoYmMatch[1]}-${isoYmMatch[2].padStart(2, '0')}`;
  }

  // Pattern 2: MFG Aug 2025 / Month & Year of Manufacture: Aug 2025
  const namedMatch =
    /(?:MFG|MFD|DOM|MANUFACTURED|MONTH\s*&\s*YEAR\s*OF\s*MANUFACTURE|DATE\s*OF\s*(?:MFG|MANUFACTURE))[^A-Z0-9]{0,16}(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[,\s/-]+(20\d{2})/i.exec(
      rawText,
    );
  if (namedMatch) {
    const month = MONTH_MAP[namedMatch[1].toLowerCase()];
    if (month) return `${namedMatch[2]}-${month}`;
  }

  return undefined;
}

export function extractBisRegistration(rawText: string): {
  bisRegistrationNumber?: string;
  bisType?: 'CRS' | 'ISI';
  bisLookupUrl?: string;
} {
  const crsMatch = /\b(R-\d{7,10})\b/i.exec(rawText);
  if (crsMatch) {
    const reg = crsMatch[1].toUpperCase();
    return {
      bisRegistrationNumber: reg,
      bisType: 'CRS',
    };
  }

  const isiMatch = /\b(CM\/L[-\s]?\d{6,10})\b/i.exec(rawText);
  if (isiMatch) {
    const reg = isiMatch[1].toUpperCase().replace(/\s+/g, '');
    return {
      bisRegistrationNumber: reg,
      bisType: 'ISI',
    };
  }

  return {};
}

export function computeExpectedEndOfLife(
  category: ItemCategory,
  anchorDate?: string,
  mfgDate?: string,
): string | undefined {
  const preset = CATEGORY_PRESETS[category] ?? CATEGORY_PRESETS.other;
  const baseDate = anchorDate || (mfgDate ? `${mfgDate}-01` : undefined);
  if (!baseDate) return undefined;
  return addYears(baseDate, preset.expectedLifespanYears);
}

/**
 * Evaluates box labels / appliance rating plates.
 * Flags 12+ month old stock at the shop counter (high priority for batteries/tires).
 */
export function analyzeLifecycleLabel(input: {
  rawText?: string;
  mfgDate?: string;
  purchaseDate?: string;
  category: ItemCategory;
  referenceDate?: string;
}): LifecycleScanResult {
  const refDate = input.referenceDate || input.purchaseDate || todayIstDateString();
  const raw = input.rawText || '';

  const mfgDate = input.mfgDate || (raw ? extractMfgDate(raw) : undefined);
  const bis = raw ? extractBisRegistration(raw) : {};

  const GENERIC_LABEL_TOKENS = new Set([
    'NO',
    'NUMBER',
    'NAME',
    'CODE',
    'ID',
    'DATE',
    'SERIAL',
    'MODEL',
    'PRICE',
    'MRP',
    'QTY',
    'NA',
    'NONE',
  ]);

  const modelRegex =
    /(?:MODEL\s*(?:NO\.?|NUMBER|NAME|CODE|ID)?|M\/N|MOD(?:EL)?\.?)\s*[:#=-]?\s*([A-Z0-9][A-Z0-9/_-]{3,23})/gi;
  let modelCandidate: string | undefined;
  let mm: RegExpExecArray | null;
  while ((mm = modelRegex.exec(raw)) !== null) {
    const token = mm[1].trim();
    if (!GENERIC_LABEL_TOKENS.has(token.toUpperCase()) && /[0-9]/.test(token)) {
      modelCandidate = token;
      break;
    }
  }

  const serialRegex =
    /(?:S\/N|SERIAL\s*(?:NO\.?|NUMBER|ID)?|SR\.?\s*NO\.?|SL\.?\s*NO\.?|IMEI(?:\s*\/?\s*SN|\s*NO\.?|\s*[12])?)\s*[:#=-]?\s*([A-Z0-9][A-Z0-9/_-]{5,23})/gi;
  let serialCandidate: string | undefined;
  let sm: RegExpExecArray | null;
  while ((sm = serialRegex.exec(raw)) !== null) {
    const token = sm[1].trim();
    if (!GENERIC_LABEL_TOKENS.has(token.toUpperCase()) && /[0-9]/.test(token)) {
      serialCandidate = token;
      break;
    }
  }

  let mfgAgeMonths: number | undefined;
  let oldStockWarning = false;
  let oldStockPriority: 'none' | 'standard' | 'high' = 'none';
  let oldStockMessage: string | undefined;

  if (mfgDate && /^\d{4}-\d{2}$/.test(mfgDate)) {
    mfgAgeMonths = monthsBetweenYearMonth(mfgDate, refDate);
    if (mfgAgeMonths >= 12) {
      oldStockWarning = true;
      const isDegradable =
        input.category === 'power_backup_audio' || input.category === 'vehicle';
      oldStockPriority = isDegradable ? 'high' : 'standard';
      oldStockMessage = isDegradable
        ? `High-Priority Old Stock Alert: Manufactured ${mfgAgeMonths} months ago (${mfgDate}). Batteries and tires degrade on shelves—ask for fresher stock.`
        : `Old Stock Alert: Manufactured ${mfgAgeMonths} months ago (${mfgDate}). Note: Brand warranty starts from the Tax Invoice purchase date, not MFG date.`;
    }
  }

  return {
    mfgDate,
    mfgAgeMonths,
    oldStockWarning,
    oldStockPriority,
    oldStockMessage,
    bisRegistrationNumber: bis.bisRegistrationNumber,
    bisType: bis.bisType,
    bisLookupUrl: bis.bisLookupUrl,
    modelNumber: modelCandidate,
    serialOrImei: serialCandidate,
    expectedEndOfLife: computeExpectedEndOfLife(input.category, input.purchaseDate, mfgDate),
  };
}
