import { describe, expect, it } from 'vitest';
import {
  analyzeLifecycleLabel,
  extractBisRegistration,
  extractMfgDate,
} from '../src/features/capture/lifecycleScanner';

describe('Box Label & Rating-Plate Lifecycle Scanner', () => {
  it('extracts MFG Date, BIS CRS R- number, Model & Serial from Legal Metrology sticker text', () => {
    const sample = `
      LG Electronics India Pvt Ltd
      Model No: LS-Q18YNZA
      Serial No: 408KMPV09123
      Month & Year of Manufacture: Aug 2025
      BIS CRS Reg No: R-41012345
      MRP: Rs. 48,990.00 (Incl. of all taxes)
    `;

    expect(extractMfgDate(sample)).toBe('2025-08');
    expect(extractBisRegistration(sample).bisRegistrationNumber).toBe('R-41012345');

    const analysis = analyzeLifecycleLabel({
      rawText: sample,
      category: 'major_appliance',
      purchaseDate: '2026-12-01',
      referenceDate: '2026-12-01',
    });

    expect(analysis.oldStockWarning).toBe(true);
    expect(analysis.oldStockPriority).toBe('standard');
    expect(analysis.mfgAgeMonths).toBe(16);
    expect(analysis.modelNumber).toBe('LS-Q18YNZA');
    expect(analysis.serialOrImei).toBe('408KMPV09123');
    expect(analysis.expectedEndOfLife).toBe('2035-12-01');
  });

  it('triggers high-priority old-stock alert for 12+ month old inverter/automotive batteries', () => {
    const analysis = analyzeLifecycleLabel({
      rawText: 'EXIDE INVAMASTER IMST1500 MFG 05/2025 CM/L-8812345',
      category: 'power_backup_audio',
      referenceDate: '2026-12-01',
    });

    expect(analysis.mfgDate).toBe('2025-05');
    expect(analysis.oldStockWarning).toBe(true);
    expect(analysis.oldStockPriority).toBe('high');
    expect(analysis.bisType).toBe('ISI');
    expect(analysis.bisRegistrationNumber).toBe('CM/L-8812345');
  });
});
