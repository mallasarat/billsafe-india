import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from '../src/app/App';
import { db, wipeAllLocalData } from '../src/db/schema';
import { computeGstinCheckDigit } from '../src/features/pakkabill/validator';
import { setNativeFileExportAdapterForTests } from '../src/lib/download';

describe('BillSafe Mobile App Shell', () => {
  beforeEach(async () => {
    await db.open();
    await wipeAllLocalData(db);
  });

  it('renders animated BillSafe landing splash, requires login credentials, and enters a fresh empty Shield Dashboard', async () => {
    render(<App landingDurationMs={30} />);

    expect(await screen.findByText(/Receipt & deadline protection/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Continue/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Replay/i })).toBeNull();

    expect(await screen.findByText(/Sign in to BillSafe/i, {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Vault$/i })).toBeNull();

    const nameInput = screen.getByLabelText(/Full Name/i) as HTMLInputElement;
    const phoneInput = screen.getByLabelText(/Phone Number/i) as HTMLInputElement;
    expect(nameInput.getAttribute('autocomplete')).toBe('off');
    expect(phoneInput.getAttribute('autocomplete')).toBe('off');
    expect(nameInput.closest('form')?.getAttribute('autocomplete')).toBe('off');

    fireEvent.change(nameInput, {
      target: { value: 'Aarav Mehta' },
    });
    fireEvent.change(phoneInput, {
      target: { value: '9876543210' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Vault/i }));

    expect(await screen.findByText(/Hi, Aarav Mehta/i, {}, { timeout: 3000 })).toBeTruthy();
    expect(await screen.findByText(/Total Household Value Protected/i)).toBeTruthy();
    expect(await screen.findByText(/No items in your shield yet/i)).toBeTruthy();
    expect(await db.purchases.count()).toBe(0);
  });

  it('supports login, adding a purchase, editing, resale passport, settings & logout, and delete', async () => {
    const nativeCalls: string[] = [];
    const origConfirm = window.confirm;
    window.confirm = () => true;
    setNativeFileExportAdapterForTests({
      isNative: () => true,
      writeFile: async (opts) => {
        nativeCalls.push(`write:${opts.path}`);
        return { uri: `file:///cache/${opts.path}` };
      },
      share: async (opts) => {
        nativeCalls.push(`share:${opts.files?.[0] ?? opts.title ?? ''}`);
        return { activityType: 'test' };
      },
    });
    (window as unknown as { BillSafeNative?: unknown }).BillSafeNative = {
      scheduleCalendarEvent: (title: string, _desc: string, dateIso: string) => {
        nativeCalls.push(`calendar:${title}:${dateIso}`);
        return true;
      },
      sendFeedbackGmail: (toEmail: string, subject: string, body: string) => {
        nativeCalls.push(`gmail:${toEmail}:${subject}:${body}`);
        return true;
      },
    };

    try {
      render(<App landingDurationMs={10} />);

      // Sign in with Name and Phone Number
      expect(await screen.findByText(/Sign in to BillSafe/i, {}, { timeout: 3000 })).toBeTruthy();
      fireEvent.change(screen.getByLabelText(/Full Name/i), {
        target: { value: 'Priya Nair' },
      });
      fireEvent.change(screen.getByLabelText(/Phone Number/i), {
        target: { value: '9876543210' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Continue to Vault/i }));

      expect(await screen.findByText(/Hi, Priya Nair/i, {}, { timeout: 3000 })).toBeTruthy();

      // Open Scan / Add Bill directly from fresh Shield Dashboard
      const addBtn = await screen.findByRole('button', { name: /\+ Add \/ Scan Bill/i }, { timeout: 3000 });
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
      fireEvent.change(screen.getByLabelText(/Payment Mode/i), {
        target: { value: 'Online' },
      });

      fireEvent.click(screen.getByRole('button', { name: /Save to Shield/i }));

      // Wait for ItemHubScreen to mount after async Dexie save
      expect(await screen.findByRole('button', { name: /1-Tap Claim Kit PDF/i })).toBeTruthy();
      expect(await screen.findByText(/Pakka Bill verified/i)).toBeTruthy();
      expect(screen.getByText(/^Bought$/i)).toBeTruthy();
      expect(screen.getByText(/^Expires$/i)).toBeTruthy();
      expect(screen.queryByText(/^Made$/i)).toBeNull();
      expect(screen.queryByText(/^End of life$/i)).toBeNull();

      // Repair and 1-Tap Escalation options must NOT appear
      expect(screen.queryByRole('button', { name: /^Repair$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /Going for repair\?/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /1-Tap Escalation Kit/i })).toBeNull();

      // 1-Tap Claim Kit PDF export via Capacitor Filesystem + Share
      fireEvent.click(screen.getByRole('button', { name: /1-Tap Claim Kit PDF/i }));
      await waitFor(() => {
        expect(nativeCalls.some((c) => c.startsWith('share:file:///cache/exports/BillSafe-Claim-Kit-'))).toBe(true);
      });

      // Resale Passport flow
      fireEvent.click(await screen.findByRole('button', { name: /Resale pass/i }));
      expect(await screen.findByText(/Sell with proof/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Share to WhatsApp/i })).toBeTruthy();
      expect(screen.queryByText(/OLX/i)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Back to item/i }));

      // Vault shows all bills & products without In repair, Kacha notes, or AMC due filters
      fireEvent.click(screen.getByRole('button', { name: /^Vault$/i }));
      expect(await screen.findByText(/1 items protected/i)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^In repair$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Kacha notes$/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /^AMC due$/i })).toBeNull();
      expect(await screen.findByText(/1\.5T Dual Inverter AC/i)).toBeTruthy();

      // Open bill from Vault and edit it
      fireEvent.click(screen.getByText(/1\.5T Dual Inverter AC/i));
      fireEvent.click(await screen.findByRole('button', { name: /Edit purchase/i }));
      expect(await screen.findByText(/Edit bill details/i)).toBeTruthy();
      expect((screen.getByLabelText(/Product Name/i) as HTMLInputElement).value).toBe(
        '1.5T Dual Inverter AC',
      );
      expect((screen.getByLabelText(/Payment Mode/i) as HTMLSelectElement).value).toBe('Online');

      fireEvent.change(screen.getByLabelText(/Product Name/i), {
        target: { value: '2.0T Dual Inverter Split AC' },
      });
      fireEvent.change(screen.getByLabelText(/Store \/ Seller Name/i), {
        target: { value: 'Reliance Digital' },
      });
      fireEvent.change(screen.getByLabelText(/Amount Paid/i), {
        target: { value: '48500' },
      });
      fireEvent.change(screen.getByLabelText(/Payment Mode/i), {
        target: { value: 'Cash' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));

      expect(await screen.findByRole('button', { name: /1-Tap Claim Kit PDF/i })).toBeTruthy();
      expect(await screen.findByText(/2\.0T Dual Inverter Split AC/i)).toBeTruthy();
      expect(await screen.findByText(/Reliance Digital · ₹48,500/i)).toBeTruthy();
      expect(await db.purchases.count()).toBe(1);

      // Dashboard Schedule to Calendar & verify removed badges/buttons
      fireEvent.click(screen.getByRole('button', { name: /^Home$/i }));
      expect(screen.queryByText(/on Pakka Bills/i)).toBeNull();
      expect(screen.queryByRole('button', { name: /\.ics Sync/i })).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: /Schedule to Calendar/i }));
      expect(nativeCalls.some((c) => c.startsWith('calendar:BillSafe:'))).toBe(true);

      // Settings / Backup flow + Account Credentials + Local ZIP export
      fireEvent.click(await screen.findByRole('button', { name: /Backup and settings/i }));
      expect(await screen.findByText(/Backup & Privacy Vault/i)).toBeTruthy();
      expect(await screen.findByText(/Account Credentials/i)).toBeTruthy();
      expect(screen.getByText(/Priya Nair/i)).toBeTruthy();
      expect(screen.getByText(/\+91 9876543210/i)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Export Local ZIP Backup/i }));
      await waitFor(() => {
        expect(nativeCalls).toContain('write:billsafe-exports/billsafe-backup.zip');
      });

      // Send Feedback connected to Gmail
      fireEvent.change(screen.getByLabelText(/What's the problem\?/i), {
        target: { value: 'Camera scan did not detect invoice date on PDF receipt.' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Send Feedback via Gmail/i }));
      await waitFor(() => {
        expect(
          nativeCalls.some(
            (c) =>
              c.startsWith('gmail:mallasarat200@gmail.com:') &&
              c.includes('[BillSafe Feedback]') &&
              c.includes('Camera scan did not detect invoice date on PDF receipt.') &&
              c.includes('Priya Nair'),
          ),
        ).toBe(true);
      });

      // Delete purchase from ItemHub (soft delete with sync outbox propagation)
      fireEvent.click(screen.getByRole('button', { name: /^Vault$/i }));
      fireEvent.click(await screen.findByText(/2\.0T Dual Inverter Split AC/i));
      fireEvent.click(await screen.findByRole('button', { name: /Delete purchase/i }));
      await waitFor(async () => {
        expect(await db.purchases.filter((p) => !p.deletedAt).count()).toBe(0);
      });
      const allPurchases = await db.purchases.toArray();
      expect(allPurchases[0]?.deletedAt).toBeTruthy();
      expect(await db.syncOutbox.where('recordId').equals(allPurchases[0]!.id).count()).toBe(1);

      // Log out returns to LoginScreen
      fireEvent.click(screen.getByRole('button', { name: /^Home$/i }));
      fireEvent.click(await screen.findByRole('button', { name: /Backup and settings/i }));
      fireEvent.click(await screen.findByRole('button', { name: /Log out/i }));
      expect(await screen.findByText(/Sign in to BillSafe/i)).toBeTruthy();
    } finally {
      window.confirm = origConfirm;
      setNativeFileExportAdapterForTests(null);
      delete (window as unknown as { BillSafeNative?: unknown }).BillSafeNative;
    }
  });
});
