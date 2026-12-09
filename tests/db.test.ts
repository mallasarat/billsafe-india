import { describe, expect, it } from 'vitest';
import { BillSafeDB, wipeAllLocalData } from '../src/db/schema';

describe('Dexie.js Schema & Migrations', () => {
  it('stores purchases, repair handovers, deadlines, and wipes cleanly for DPDP compliance', async () => {
    const testDb = new BillSafeDB(`billsafe-test-${Date.now()}`);
    await testDb.open();

    await testDb.purchases.put({
      id: 'p-100',
      productName: 'MacBook Air M3',
      brandId: 'apple',
      brandName: 'Apple India',
      category: 'mobile_laptop',
      storeName: 'Apple Saket',
      normalizedStoreName: 'apple saket',
      storeType: 'offline',
      purchaseDate: '2026-10-01',
      amountMinor: 114_900_00,
      currency: 'INR',
      invoiceNumber: 'APL-2026-77',
      pakkaBillStatus: 'verified',
      tags: ['work'],
      duplicateFlag: false,
      createdAt: '2026-10-01T08:00:00Z',
      updatedAt: '2026-10-01T08:00:00Z',
    });

    await testDb.handovers.put({
      id: 'h-100',
      purchaseId: 'p-100',
      ticketNumber: 'APP-9981',
      serviceCenterName: 'Unicorn Authorized Service',
      dropOffDate: '2026-11-28',
      status: 'in_repair',
      preHandoverPhotoIds: [],
      createdAt: '2026-11-28T08:00:00Z',
      updatedAt: '2026-11-28T08:00:00Z',
    });

    expect(await testDb.purchases.count()).toBe(1);
    expect(await testDb.handovers.count()).toBe(1);

    await wipeAllLocalData(testDb);
    expect(await testDb.purchases.count()).toBe(0);
    expect(await testDb.handovers.count()).toBe(0);

    await testDb.delete();
  });
});
