import { describe, expect, it } from 'vitest';
import { addMonths, addYears, daysBetween } from '../src/lib/date';
import { applyMarkServiced, buildDefaultDeadlines } from '../src/features/deadlines/engine';

describe('Date & Split-Warranty Engine', () => {
  it('handles leap-year clamping on Feb 29 purchases cleanly', () => {
    expect(addYears('2024-02-29', 1)).toBe('2025-02-28');
    expect(addYears('2024-02-29', 4)).toBe('2028-02-29');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
  });

  it('generates split deadlines (return, 1yr unit, 10yr compressor, 6m service) for major appliances', () => {
    const deadlines = buildDefaultDeadlines(
      {
        id: 'p-1',
        category: 'major_appliance',
        purchaseDate: '2026-06-15',
        protectionPlan: {
          providerName: 'Onsitego',
          policyNumber: 'ONS-9921',
          claimPhoneOrUrl: '1800123456',
          startDate: '2026-06-15',
          endDate: '2029-06-15',
        },
      },
      '2026-06-16',
    );

    expect(deadlines).toHaveLength(5);
    const compressor = deadlines.find((d) => d.componentLabel.includes('Compressor'));
    const unit = deadlines.find((d) => d.componentLabel.includes('Comprehensive'));
    const service = deadlines.find((d) => d.type === 'service');
    const extended = deadlines.find((d) => d.type === 'extended_warranty');

    expect(unit?.dueDate).toBe('2027-06-15');
    expect(compressor?.dueDate).toBe('2036-06-15');
    expect(service?.dueDate).toBe('2026-12-15');
    expect(service?.recurrenceMonths).toBe(6);
    expect(extended?.dueDate).toBe('2029-06-15');
  });

  it('generates Flat + Pro-Rata split warranties for power backup batteries', () => {
    const deadlines = buildDefaultDeadlines(
      {
        id: 'p-bat',
        category: 'power_backup_audio',
        purchaseDate: '2026-01-10',
      },
      '2026-01-11',
    );

    const flat = deadlines.find((d) => d.componentLabel.includes('Flat'));
    const proRata = deadlines.find((d) => d.componentLabel.includes('Pro-Rata'));

    expect(flat?.dueDate).toBe('2028-01-10');
    expect(proRata?.dueDate).toBe('2031-01-10');
  });

  it('marks service completed and schedules next recurring cycle', () => {
    const deadlines = buildDefaultDeadlines(
      { id: 'p-2', category: 'water_purifier_kitchen', purchaseDate: '2026-01-01' },
      '2026-01-02',
    );
    const amc = deadlines.find((d) => d.type === 'amc')!;
    const { serviceLog, updatedDeadline, nextDeadline } = applyMarkServiced(
      amc,
      {
        servicedDate: '2026-12-20',
        providerName: 'Kent Authorized Tech',
        costMinor: 1500_00,
      },
      '2026-12-20',
    );

    expect(serviceLog.costMinor).toBe(1500_00);
    expect(updatedDeadline.status).toBe('completed');
    expect(nextDeadline?.dueDate).toBe('2027-12-20');
    expect(daysBetween('2026-12-20', nextDeadline!.dueDate)).toBe(365);
  });
});
