import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BillSafeDB, getOrCreateBackupState, getOrCreateDeviceId } from '../src/db/schema';
import type { PurchaseRecord } from '../src/db/types';
import { exportVaultToZip, importVaultFromZip } from '../src/features/backup/zipBackup';

type CloudRow = Record<string, unknown>;

const cloudTables = new Map<string, Map<string, CloudRow>>();
const cloudStorage = new Map<string, Uint8Array>();
let serverClockCounter = 0;
let failUpsertMessage: string | null = null;

function nextServerStamp(baseIso = '2026-06-01T10:00:00.000Z'): string {
  serverClockCounter += 1;
  return new Date(Date.parse(baseIso) + serverClockCounter * 1000).toISOString();
}

function getTableStore(table: string): Map<string, CloudRow> {
  let store = cloudTables.get(table);
  if (!store) {
    store = new Map<string, CloudRow>();
    cloudTables.set(table, store);
  }
  return store;
}

function buildSelectBuilder(table: string) {
  let filterUid: string | null = null;
  let gtCol: string | null = null;
  let gtVal: string | null = null;
  let orderCol: string | null = null;
  let orderAsc = true;

  const execute = async () => {
    await Promise.resolve();
    const store = getTableStore(table);
    let rows = Array.from(store.values()).map((r) => ({ ...r }));
    if (filterUid) {
      rows = rows.filter((r) => r.user_id === filterUid);
    }
    if (gtCol && gtVal) {
      rows = rows.filter((r) => String(r[gtCol!] || '') > gtVal!);
    }
    if (orderCol) {
      rows.sort((a, b) => {
        const av = String(a[orderCol!] || '');
        const bv = String(b[orderCol!] || '');
        return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
      });
    }
    return { data: rows, error: null };
  };

  const promise = execute();
  const builder = Object.assign(promise, {
    eq: (col: string, val: string) => {
      if (col === 'user_id') filterUid = val;
      return builder;
    },
    gt: (col: string, val: string) => {
      gtCol = col;
      gtVal = val;
      return builder;
    },
    order: (col: string, opts?: { ascending?: boolean }) => {
      orderCol = col;
      orderAsc = opts?.ascending !== false;
      return promise;
    },
  });
  return builder;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    auth: {
      getSession: vi.fn(async () => ({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: vi.fn((table: string) => ({
      upsert: async (rows: CloudRow | CloudRow[]) => {
        if (failUpsertMessage) {
          return { error: { message: failUpsertMessage } };
        }
        const list = Array.isArray(rows) ? rows : [rows];
        const store = getTableStore(table);
        for (const r of list) {
          const key = `${r.user_id}:${r.id}`;
          store.set(key, {
            ...r,
            server_updated_at: nextServerStamp(String(r.updated_at || '2026-06-01T10:00:00.000Z')),
          });
        }
        return { error: null };
      },
      select: () => buildSelectBuilder(table),
    })),
    storage: {
      from: vi.fn(() => ({
        upload: async (path: string, bytes: Uint8Array) => {
          cloudStorage.set(path, new Uint8Array(bytes));
          return { error: null };
        },
        download: async (path: string) => {
          const bytes = cloudStorage.get(path);
          if (!bytes) return { data: null, error: { message: 'Not found' } };
          return {
            data: { arrayBuffer: async () => bytes.slice().buffer },
            error: null,
          };
        },
        remove: async (paths: string[]) => {
          for (const p of paths) cloudStorage.delete(p);
          return { error: null };
        },
      })),
    },
  })),
}));

function makePurchase(overrides: Partial<PurchaseRecord> = {}): PurchaseRecord {
  return {
    id: 'pur-shared-1',
    productName: 'LG OLED C4 TV',
    brandName: 'LG',
    category: 'major_appliance',
    storeName: 'Croma',
    normalizedStoreName: 'croma',
    storeType: 'offline',
    purchaseDate: '2026-05-10',
    amountMinor: 129_990_00,
    currency: 'INR',
    pakkaBillStatus: 'verified',
    tags: [],
    duplicateFlag: false,
    createdAt: '2026-05-10T09:00:00.000Z',
    updatedAt: '2026-05-10T09:00:00.000Z',
    deletedAt: null,
    version: 1,
    ...overrides,
  };
}

describe('Bidirectional LWW Sync Engine, Outbox & Manual Backup Separation', () => {
  let deviceADb: BillSafeDB;
  let deviceBDb: BillSafeDB;
  let onlineSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(async () => {
    cloudTables.clear();
    cloudStorage.clear();
    serverClockCounter = 0;
    failUpsertMessage = null;
    window.localStorage.clear();

    const { saveRuntimeSupabaseConfig } = await import('../src/features/supabase/supabaseClient');
    saveRuntimeSupabaseConfig({
      url: 'https://sync-test.supabase.co',
      anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.sync-test-key',
    });

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    deviceADb = new BillSafeDB(`billsafe-dev-a-${suffix}`);
    deviceBDb = new BillSafeDB(`billsafe-dev-b-${suffix}`);
    await deviceADb.open();
    await deviceBDb.open();
  });

  afterEach(async () => {
    onlineSpy?.mockRestore();
    onlineSpy = null;
    await deviceADb.delete();
    await deviceBDb.delete();
    window.localStorage.clear();
  });

  it('queues edits while offline and replays them cleanly after reconnect', async () => {
    const {
      enqueueOutboxMutations,
      pushOutboxChanges,
      runBidirectionalSync,
      stampSyncMetadata,
    } = await import('../src/features/supabase/syncEngine');

    let isOnline = false;
    onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => isOnline);

    const devAId = await getOrCreateDeviceId(deviceADb);
    const p1 = stampSyncMetadata(makePurchase(), {
      deviceId: devAId,
      userId: 'user-1',
      nowIso: '2026-05-10T09:05:00.000Z',
      deletedAt: null,
    });
    await deviceADb.purchases.put(p1);
    await enqueueOutboxMutations(
      [{ table: 'purchases', recordId: p1.id, operation: 'upsert', updatedAt: p1.updatedAt }],
      deviceADb,
    );

    const offlineResult = await runBidirectionalSync('user-1', { database: deviceADb });
    expect(offlineResult.skippedOffline).toBe(true);
    expect(offlineResult.push.remaining).toBe(1);
    expect(getTableStore('purchases').size).toBe(0);

    // Reconnect and replay outbox automatically
    isOnline = true;
    const reconnectResult = await pushOutboxChanges('user-1', {
      database: deviceADb,
      forceRetry: true,
    });
    expect(reconnectResult.pushed).toBe(1);
    expect(reconnectResult.remaining).toBe(0);
    expect(getTableStore('purchases').get(`user-1:${p1.id}`)?.product_name).toBe('LG OLED C4 TV');

    // Device B pulls it using cursor
    const devBPull = await runBidirectionalSync('user-1', { database: deviceBDb });
    expect(devBPull.pull.applied).toBe(1);
    expect((await deviceBDb.purchases.get(p1.id))?.productName).toBe('LG OLED C4 TV');
  });

  it('resolves two-device edit conflicts with Last-Write-Wins (updatedAt) and syncs cursor', async () => {
    const { enqueueOutboxMutations, runBidirectionalSync, stampSyncMetadata } = await import(
      '../src/features/supabase/syncEngine'
    );

    const devAId = await getOrCreateDeviceId(deviceADb);
    const devBId = await getOrCreateDeviceId(deviceBDb);

    // Seed initial shared record on both devices & cloud
    const initial = stampSyncMetadata(makePurchase(), {
      deviceId: devAId,
      userId: 'user-1',
      nowIso: '2026-05-10T09:00:00.000Z',
      deletedAt: null,
    });
    await deviceADb.purchases.put(initial);
    await enqueueOutboxMutations(
      [
        {
          table: 'purchases',
          recordId: initial.id,
          operation: 'upsert',
          updatedAt: initial.updatedAt,
        },
      ],
      deviceADb,
    );
    await runBidirectionalSync('user-1', { database: deviceADb });
    await runBidirectionalSync('user-1', { database: deviceBDb });

    // Device A makes an older offline edit at 10:00
    const editA = stampSyncMetadata(initial, {
      deviceId: devAId,
      userId: 'user-1',
      nowIso: '2026-05-10T10:00:00.000Z',
      deletedAt: null,
    });
    editA.productName = 'Older Edit From Phone A';
    await deviceADb.purchases.put(editA);
    await enqueueOutboxMutations(
      [
        {
          table: 'purchases',
          recordId: editA.id,
          operation: 'upsert',
          updatedAt: editA.updatedAt,
        },
      ],
      deviceADb,
    );

    // Device B makes a newer edit at 11:00 and pushes first
    const devBCurrent = (await deviceBDb.purchases.get(initial.id))!;
    const editB = stampSyncMetadata(devBCurrent, {
      deviceId: devBId,
      userId: 'user-1',
      nowIso: '2026-05-10T11:00:00.000Z',
      deletedAt: null,
    });
    editB.productName = 'Newer Edit From Tablet B';
    await deviceBDb.purchases.put(editB);
    await enqueueOutboxMutations(
      [
        {
          table: 'purchases',
          recordId: editB.id,
          operation: 'upsert',
          updatedAt: editB.updatedAt,
        },
      ],
      deviceBDb,
    );
    await runBidirectionalSync('user-1', { database: deviceBDb });

    // Wait-free check: pull on A (before A had its edit pushed or even if A pulls after push)
    // First simulate A pulling cloud (where B's newer 11:00 edit sits):
    await deviceADb.syncOutbox.clear(); // verify pull reconciliation even when A checks remote
    const syncAResult = await runBidirectionalSync('user-1', { database: deviceADb });
    expect(syncAResult.pull.applied).toBeGreaterThanOrEqual(1);
    expect((await deviceADb.purchases.get(initial.id))?.productName).toBe(
      'Newer Edit From Tablet B',
    );
    const stateA = await getOrCreateBackupState(deviceADb);
    expect(stateA.supabaseSyncCursor).toBeTruthy();

    // Incremental pull on B when nothing changed applies 0 records
    const idlePullB = await runBidirectionalSync('user-1', { database: deviceBDb });
    expect(idlePullB.pull.pulled).toBe(0);
    expect(idlePullB.pull.applied).toBe(0);
  });

  it('handles delete-vs-edit and edit-vs-delete conflicts cleanly using soft deletes', async () => {
    const {
      enqueueOutboxMutations,
      runBidirectionalSync,
      softDeletePurchaseCascade,
      stampSyncMetadata,
    } = await import('../src/features/supabase/syncEngine');

    const devAId = await getOrCreateDeviceId(deviceADb);
    const devBId = await getOrCreateDeviceId(deviceBDb);

    const base = stampSyncMetadata(makePurchase({ id: 'pur-del-conflict' }), {
      deviceId: devAId,
      userId: 'user-1',
      nowIso: '2026-05-10T08:00:00.000Z',
      deletedAt: null,
    });
    await deviceADb.purchases.put(base);
    await enqueueOutboxMutations(
      [{ table: 'purchases', recordId: base.id, operation: 'upsert', updatedAt: base.updatedAt }],
      deviceADb,
    );
    await runBidirectionalSync('user-1', { database: deviceADb });
    await runBidirectionalSync('user-1', { database: deviceBDb });

    // Case 1: Device B edits at 09:00, Device A soft-deletes LATER at 10:00 -> delete wins!
    const bCurrent = (await deviceBDb.purchases.get(base.id))!;
    const bEdited = stampSyncMetadata(bCurrent, {
      deviceId: devBId,
      userId: 'user-1',
      nowIso: '2026-05-10T09:00:00.000Z',
      deletedAt: null,
    });
    bEdited.storeName = 'Edited Before Delete';
    await deviceBDb.purchases.put(bEdited);
    await enqueueOutboxMutations(
      [
        {
          table: 'purchases',
          recordId: bEdited.id,
          operation: 'upsert',
          updatedAt: bEdited.updatedAt,
        },
      ],
      deviceBDb,
    );
    await runBidirectionalSync('user-1', { database: deviceBDb });

    await softDeletePurchaseCascade(base.id, {
      database: deviceADb,
      userId: 'user-1',
      nowIso: '2026-05-10T10:00:00.000Z',
    });
    await runBidirectionalSync('user-1', { database: deviceADb });
    await runBidirectionalSync('user-1', { database: deviceBDb });

    const bAfterDelete = await deviceBDb.purchases.get(base.id);
    expect(bAfterDelete?.deletedAt).toBe('2026-05-10T10:00:00.000Z');
    expect(await deviceBDb.purchases.filter((p) => !p.deletedAt).count()).toBe(0);

    // Case 2: Device B resurrects / edits AFTER delete (11:00) while A still has the 10:00 tombstone -> newer edit wins!
    const bResurrected = stampSyncMetadata(bAfterDelete!, {
      deviceId: devBId,
      userId: 'user-1',
      nowIso: '2026-05-10T11:00:00.000Z',
      deletedAt: null,
    });
    bResurrected.productName = 'Resurrected After Accidental Delete';
    await deviceBDb.purchases.put(bResurrected);
    await enqueueOutboxMutations(
      [
        {
          table: 'purchases',
          recordId: bResurrected.id,
          operation: 'upsert',
          updatedAt: bResurrected.updatedAt,
        },
      ],
      deviceBDb,
    );
    await runBidirectionalSync('user-1', { database: deviceBDb });
    await runBidirectionalSync('user-1', { database: deviceADb });

    const aAfterResurrect = await deviceADb.purchases.get(base.id);
    expect(aAfterResurrect?.deletedAt).toBeNull();
    expect(aAfterResurrect?.productName).toBe('Resurrected After Accidental Delete');
  });

  it('retries failed outbox pushes with exponential backoff and succeeds once transient error clears', async () => {
    const {
      computeExponentialBackoffMs,
      enqueueOutboxMutations,
      pushOutboxChanges,
      stampSyncMetadata,
    } = await import('../src/features/supabase/syncEngine');

    expect(computeExponentialBackoffMs(1, 1000)).toBe(1000);
    expect(computeExponentialBackoffMs(2, 1000)).toBe(2000);
    expect(computeExponentialBackoffMs(3, 1000)).toBe(4000);

    const devAId = await getOrCreateDeviceId(deviceADb);
    const rec = stampSyncMetadata(makePurchase({ id: 'pur-retry-1' }), {
      deviceId: devAId,
      userId: 'user-1',
      nowIso: '2026-05-10T12:00:00.000Z',
      deletedAt: null,
    });
    await deviceADb.purchases.put(rec);
    await enqueueOutboxMutations(
      [{ table: 'purchases', recordId: rec.id, operation: 'upsert', updatedAt: rec.updatedAt }],
      deviceADb,
      '2026-05-10T12:00:00.000Z',
    );

    failUpsertMessage = '503 Service Unavailable';
    const failRes = await pushOutboxChanges('user-1', {
      database: deviceADb,
      nowIso: '2026-05-10T12:00:00.000Z',
      baseBackoffMs: 5000,
    });
    expect(failRes.failed).toBe(1);
    expect(failRes.remaining).toBe(1);

    const outboxRow = await deviceADb.syncOutbox.get(`purchases:${rec.id}`);
    expect(outboxRow?.attempts).toBe(1);
    expect(outboxRow?.lastError).toBe('503 Service Unavailable');
    expect(outboxRow?.nextRetryAt).toBe('2026-05-10T12:00:05.000Z');

    // Too early (12:00:02) -> respects backoff and skips
    failUpsertMessage = null;
    const tooEarly = await pushOutboxChanges('user-1', {
      database: deviceADb,
      nowIso: '2026-05-10T12:00:02.000Z',
    });
    expect(tooEarly.pushed).toBe(0);
    expect(tooEarly.remaining).toBe(1);

    // Past backoff window (12:00:06) -> succeeds and clears outbox
    const recovered = await pushOutboxChanges('user-1', {
      database: deviceADb,
      nowIso: '2026-05-10T12:00:06.000Z',
    });
    expect(recovered.pushed).toBe(1);
    expect(recovered.remaining).toBe(0);
  });

  it('prevents manual ZIP / Google Drive restore from overwriting newer live records or sync cursors', async () => {
    const devAId = await getOrCreateDeviceId(deviceADb);
    await deviceADb.purchases.put(
      makePurchase({
        id: 'pur-backup-1',
        deviceId: devAId,
        productName: 'Snapshot Name (May)',
        updatedAt: '2026-05-10T08:00:00.000Z',
        version: 1,
      }),
    );

    const olderZip = await exportVaultToZip(deviceADb);

    // Device B already has a newer Supabase-synced edit + active sync cursor
    const devBId = await getOrCreateDeviceId(deviceBDb);
    await deviceBDb.reminderBackupState.put({
      id: 'singleton',
      deviceId: devBId,
      driveConnected: false,
      forwardingEmail: 'vault-b@billsafe.in',
      onboardingCompleted: true,
      supabaseUserId: 'supa-live-user',
      supabaseSyncCursor: '2026-06-01T12:00:00.000Z',
    });
    await deviceBDb.purchases.put(
      makePurchase({
        id: 'pur-backup-1',
        deviceId: devBId,
        productName: 'Newer Live Synced Name (June)',
        updatedAt: '2026-06-01T12:00:00.000Z',
        version: 2,
      }),
    );

    const result = await importVaultFromZip(olderZip, deviceBDb, { mode: 'merge' });
    expect(result.purchasesRestored).toBe(0);
    expect(result.skippedOlder).toBe(1);
    expect((await deviceBDb.purchases.get('pur-backup-1'))?.productName).toBe(
      'Newer Live Synced Name (June)',
    );

    const stateAfter = await getOrCreateBackupState(deviceBDb);
    expect(stateAfter.deviceId).toBe(devBId);
    expect(stateAfter.supabaseUserId).toBe('supa-live-user');
    expect(stateAfter.supabaseSyncCursor).toBe('2026-06-01T12:00:00.000Z');
  });
});
