import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { computeGstinCheckDigit } from '../src/features/pakkabill/validator';

function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

test.describe('BillSafe core E2E flows', () => {
  test('add bill by upload, edit extracted fields, verify warranty expiry, and export/import ZIP backup', async ({
    page,
  }, testInfo) => {
    const purchaseDate = todayIso();
    const validGstin = `27AAACR5055K1Z${computeGstinCheckDigit('27AAACR5055K1Z')}`;

    // 1. Open app & sign into local device vault
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Sign in to BillSafe/i })).toBeVisible({
      timeout: 15_000,
    });
    await page.getByLabel(/Full Name/i).fill('Ananya Rao');
    await page.getByLabel(/Phone Number/i).fill('9876543210');
    await page.getByRole('button', { name: /Continue to Vault/i }).click();

    await expect(page.getByText(/Total Household Value Protected/i)).toBeVisible();

    // 2. Navigate to Capture & upload a digital bill file
    await page.getByRole('button', { name: /Add \/ Scan Bill/i }).click();
    await expect(page.getByText(/Pakka Bill check/i)).toBeVisible();

    const invoiceText = [
      'TAX INVOICE',
      'Croma Electronics Retail Ltd',
      `GSTIN: ${validGstin}`,
      'Invoice No: CRM-2026-8841',
      `Invoice Date: ${purchaseDate}`,
      'Item Description: LG 1.5T Dual Inverter Split AC',
      'Model: LS-Q18YNZA',
      'Total Paid: Rs. 42500.00',
      'CGST 14% + SGST 14%',
      'Paid via UPI Online',
    ].join('\n');

    await page.getByLabel('Add files (all bill formats)').setInputFiles({
      name: 'croma-ac-invoice.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(invoiceText, 'utf-8'),
    });

    // Wait for auto-filled extracted fields
    await expect(page.locator('#seller-gstin')).toHaveValue(validGstin, {
      timeout: 10_000,
    });
    await expect(page.locator('#invoice-no')).toHaveValue('CRM-2026-8841');
    await expect(page.locator('#amount-inr')).toHaveValue('42500');

    // 3. Edit extracted fields before saving
    await page.locator('#prod-name').fill('LG Dual Inverter AC Living Room');
    await page.locator('#amount-inr').fill('43990');
    await page.locator('#payment-mode').selectOption('Online');

    await page.getByRole('button', { name: /Save to Shield/i }).click();

    // 4. Verify warranty appears with expiry on ItemHub & Vault
    await expect(page.getByText('LG Dual Inverter AC Living Room').first()).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText('Pakka Bill verified')).toBeVisible();
    await expect(page.getByText('Expires', { exact: true })).toBeVisible();
    await expect(page.getByText(/Comprehensive Unit Warranty/i)).toBeVisible();
    await expect(page.getByText(/Compressor \/ Motor Warranty/i)).toBeVisible();

    const expectedExpiryYear = new RegExp(
      `(${new Date().getFullYear() + 1}|${new Date().getFullYear() + 10})`,
    );
    await expect(page.getByText(expectedExpiryYear).first()).toBeVisible();
    await expect(page.getByText(/\b36[56] d left\b/)).toBeVisible();

    // Verify item appears in Vault list
    await page.getByRole('button', { name: 'Vault', exact: true }).click();
    await expect(page.getByText('1 items protected')).toBeVisible();
    await expect(page.getByText('LG Dual Inverter AC Living Room')).toBeVisible();

    // 5. Export ZIP backup, wipe local vault, then import ZIP backup & verify restoration
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Backup and settings' }).click();
    await expect(page.getByText('Manual Archive Backup & Restore')).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export Local ZIP Backup/i }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('billsafe-backup.zip');

    const backupPath = path.join(testInfo.outputDir, 'billsafe-backup.zip');
    await download.saveAs(backupPath);
    const stat = await fs.stat(backupPath);
    expect(stat.size).toBeGreaterThan(200);

    // Wipe local data using DPDP Delete All My Data -> returns to fresh LoginScreen
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /Delete All My Data/i }).click();
    await expect(page.getByRole('heading', { name: /Sign in to BillSafe/i })).toBeVisible({
      timeout: 10_000,
    });

    // Sign into wiped device, confirm Vault is empty, then restore from exported ZIP backup
    await page.getByLabel(/Full Name/i).fill('Ananya Rao');
    await page.getByLabel(/Phone Number/i).fill('9876543210');
    await page.getByRole('button', { name: /Continue to Vault/i }).click();

    await page.getByRole('button', { name: 'Vault', exact: true }).click();
    await expect(page.getByText('0 items protected')).toBeVisible();

    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Backup and settings' }).click();
    await page.locator('input[type="file"][accept*="zip"]').setInputFiles(backupPath);
    await expect(page.getByText(/Restored 1 purchases/i)).toBeVisible({ timeout: 10_000 });

    // Verify restored bill and warranty expiry reappear in Vault & ItemHub
    await page.getByRole('button', { name: 'Vault', exact: true }).click();
    await expect(page.getByText('1 items protected')).toBeVisible();
    await page.getByText('LG Dual Inverter AC Living Room').click();
    await expect(page.getByText('Pakka Bill verified')).toBeVisible();
    await expect(page.getByText('Expires', { exact: true })).toBeVisible();
    await expect(page.getByText(/Comprehensive Unit Warranty/i)).toBeVisible();
  });
});
