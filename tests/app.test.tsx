import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from '../src/app/App';
import { db, wipeAllLocalData } from '../src/db/schema';
import { computeGstinCheckDigit } from '../src/features/pakkabill/validator';

describe('BillSafe India Mobile App Shell', () => {
  beforeEach(async () => {
    await db.open();
    await wipeAllLocalData(db);
  });

  it('renders animated BillSafe landing splash without Continue/Replay buttons and auto-transitions to Home Vault Setup', async () => {
    render(<App landingDurationMs={30} />);

    expect(await screen.findByText(/Receipt & deadline protection/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Continue/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Replay/i })).toBeNull();

    const cta = await screen.findByRole('button', { name: /Protect 3\+ Items Now/i }, { timeout: 3000 });
    expect(cta).toBeTruthy();

    fireEvent.click(cta);

    await waitFor(async () => {
      expect(await db.purchases.count()).toBeGreaterThanOrEqual(3);
    });

    expect(await screen.findByText(/Total Household Value Protected/i)).toBeTruthy();
  });

  it('supports adding a purchase, handover logging, escalation, resale passport, settings & delete', async () => {
    const nativeCalls: string[] = [];
    const origConfirm = window.confirm;
    window.confirm = () => true;
    (window as unknown as { BillSafeNative?: unknown }).BillSafeNative = {
      saveFile: (_b64: string, fileName: string) => {
        nativeCalls.push(`save:${fileName}`);
        return true;
      },
      shareFile: (_b64: string, fileName: string) => {
        nativeCalls.push(`share:${fileName}`);
        return true;
      },
    };

    try {
      render(<App landingDurationMs={10} />);

      // Skip onboarding after landing auto-transitions
      const skipBtn = await screen.findByRole('button', { name: /Go to Shield Dashboard/i }, { timeout: 3000 });
      fireEvent.click(skipBtn);

      // Open Scan / Add Bill
      const addBtn = await screen.findByRole('button', { name: /\+ Add \/ Scan Bill/i });
      fireEvent.click(addBtn);

      fireEvent.change(await screen.findByLabelText(/Product Name/i), {
        target: { value: '1.5T Dual Inverter AC' },
      });
      fireEvent.change(screen.getByLabelText(/Brand/i), {
        target: { value: 'LG' },
      });
      fireEvent.change(screen.getByLabelText(/Amount Paid/i), {
        target: { value: '42000' },
      });
      fireEvent.change(screen.getByLabelText(/Store \/ Seller Name/i), {
        target: { value: 'Croma' },
      });
      fireEvent.change(screen.getByLabelText(/Invoice Number/i), {
        target: { value: 'CR-2026-99' },
      });
      fireEvent.change(screen.getByLabelText(/Seller 15-Char GSTIN/i), {
        target: { value: `27AAACR5055K1Z${computeGstinCheckDigit('27AAACR5055K1Z')}` },
      });

      fireEvent.click(screen.getByRole('button', { name: /Save to Shield/i }));

      // Wait for ItemHubScreen to mount after async Dexie save
      const repairTrigger = await screen.findByRole('button', { name: /Going for repair\?/i });
      expect(await screen.findByText(/Pakka Bill verified/i)).toBeTruthy();

      // 1-Tap Claim Kit PDF export via BillSafeNative
      fireEvent.click(screen.getByRole('button', { name: /1-Tap Claim Kit PDF/i }));
      await waitFor(() => {
        expect(nativeCalls.some((c) => c.startsWith('share:BillSafe-Claim-Kit-'))).toBe(true);
      });

      // Handover Shield flow
      fireEvent.click(repairTrigger);
      fireEvent.change(await screen.findByLabelText(/Service centre/i), {
        target: { value: 'LG Authorised Madhapur' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Save handover proof/i }));
      await screen.findByRole('button', { name: /Going for repair\?/i });
      expect(await screen.findByText(/in repair/i)).toBeTruthy();

      // Bottom nav Repair button re-opens handover even after returning to overview
      fireEvent.click(screen.getByRole('button', { name: /^Repair$/i }));
      expect(await screen.findByText(/Before you hand it over/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Back to item/i }));

      // Escalation Kit flow + PDF export
      fireEvent.click(await screen.findByRole('button', { name: /1-Tap Escalation Kit/i }));
      expect(await screen.findByText(/Claim rejected\? Push back\./i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Export escalation bundle/i }));
      await waitFor(() => {
        expect(nativeCalls.some((c) => c.startsWith('share:BillSafe-Escalation-'))).toBe(true);
      });
      fireEvent.click(screen.getByRole('button', { name: /Back to item/i }));

      // Resale Passport flow
      fireEvent.click(await screen.findByRole('button', { name: /Resale pass/i }));
      expect(await screen.findByText(/Sell with proof/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Back to item/i }));

      // Vault search & filter check
      fireEvent.click(screen.getByRole('button', { name: /^Vault$/i }));
      expect(await screen.findByText(/1 items protected/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /^In repair$/i }));
      expect(await screen.findByText(/1\.5T Dual Inverter AC/i)).toBeTruthy();

      // Dashboard .ics Sync & Copy Email
      fireEvent.click(screen.getByRole('button', { name: /^Home$/i }));
      fireEvent.click(await screen.findByRole('button', { name: /\.ics Sync/i }));
      expect(nativeCalls).toContain('save:billsafe-india-deadlines.ics');

      // Settings / Backup flow + Local ZIP export
      fireEvent.click(await screen.findByRole('button', { name: /Backup and settings/i }));
      expect(await screen.findByText(/Backup & DPDP Vault/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Export Local ZIP Backup/i }));
      await waitFor(() => {
        expect(nativeCalls).toContain('save:billsafe-india-backup.zip');
      });

      // Delete purchase from ItemHub
      fireEvent.click(screen.getByRole('button', { name: /^Vault$/i }));
      fireEvent.click(await screen.findByText(/1\.5T Dual Inverter AC/i));
      fireEvent.click(await screen.findByRole('button', { name: /Delete purchase/i }));
      await waitFor(async () => {
        expect(await db.purchases.count()).toBe(0);
      });
    } finally {
      window.confirm = origConfirm;
      delete (window as unknown as { BillSafeNative?: unknown }).BillSafeNative;
    }
  });
});
