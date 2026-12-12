import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import schemaSql from '../supabase/schema.sql?raw';
import mainActivity from '../android/app/src/main/java/in/billsafe/app/MainActivity.java?raw';
import { db, wipeAllLocalData } from '../src/db/schema';
import type { AttachmentBlob, PurchaseRecord } from '../src/db/types';

type RealtimeHandler = (payload: {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  new?: Record<string, unknown>;
  old?: Record<string, unknown>;
}) => void;

const realtimeHandlers = new Map<string, RealtimeHandler>();
const mockRemoveChannel = vi.fn();
const mockStorageUpload = vi.fn();
const mockStorageDownload = vi.fn();
const mockStorageRemove = vi.fn();
const mockStorageList = vi.fn(async () => ({ data: [] as Array<{ name: string; id?: string }>, error: null }));
const mockUpsert = vi.fn();
const mockSignInWithIdToken = vi.fn();
const mockSignOut = vi.fn();
const mockGetSession = vi.fn(async () => ({
  data: { session: null as { user: { id: string } } | null },
}));
const mockSelectByTable = vi.fn(async (_table: string) => ({ data: [] as Array<Record<string, unknown>>, error: null }));
const mockDeleteEq = vi.fn(async (_table: string, _col: string, _val: string) => ({ error: null }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({
    auth: {
      getSession: mockGetSession,
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
      signInWithIdToken: mockSignInWithIdToken,
      signOut: mockSignOut,
    },
    from: vi.fn((table: string) => ({
      upsert: (rows: unknown, opts?: unknown) => mockUpsert(table, rows, opts),
      select: vi.fn(() => ({
        eq: vi.fn(async () => mockSelectByTable(table)),
      })),
      delete: vi.fn(() => ({
        eq: vi.fn((col: string, val: string) => mockDeleteEq(table, col, val)),
      })),
    })),
    storage: {
      from: vi.fn(() => ({
        upload: mockStorageUpload,
        download: mockStorageDownload,
        remove: mockStorageRemove,
        list: mockStorageList,
      })),
    },
    channel: vi.fn(() => {
      const channelObj = {
        on: vi.fn(
          (
            _type: string,
            filter: { table: string },
            cb: RealtimeHandler,
          ) => {
            realtimeHandlers.set(filter.table, cb);
            return channelObj;
          },
        ),
        subscribe: vi.fn(() => channelObj),
      };
      return channelObj;
    }),
    removeChannel: mockRemoveChannel,
  })),
}));

function makePurchase(overrides: Partial<PurchaseRecord> = {}): PurchaseRecord {
  return {
    id: 'pur-supa-1',
    productName: 'Samsung Washing Machine',
    brandName: 'Samsung',
    category: 'major_appliance',
    storeName: 'Reliance Digital',
    normalizedStoreName: 'reliance digital',
    storeType: 'offline',
    purchaseDate: '2026-02-01',
    amountMinor: 2899000,
    currency: 'INR',
    pakkaBillStatus: 'verified',
    tags: [],
    duplicateFlag: false,
    createdAt: '2026-02-01T10:00:00.000Z',
    updatedAt: '2026-02-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('Supabase Vault Sync, Storage, Auth Bridge & Realtime', () => {
  beforeEach(async () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    vi.stubEnv('VITE_GOOGLE_WEB_CLIENT_ID', '');
    await db.open();
    await wipeAllLocalData(db);
    window.localStorage.clear();
    realtimeHandlers.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete (window as unknown as { BillSafeNative?: unknown }).BillSafeNative;
    window.localStorage.clear();
  });

  it('normalizes REST URLs, saves runtime config, syncs purchases & uploads attachment binaries to receipt-vault Storage', async () => {
    const { saveRuntimeSupabaseConfig, isSupabaseConfigured, normalizeSupabaseUrl } = await import(
      '../src/features/supabase/supabaseClient'
    );
    const { syncVaultToSupabase } = await import('../src/features/supabase/supabaseSync');

    expect(normalizeSupabaseUrl('https://demo-project.supabase.co/rest/v1/')).toBe(
      'https://demo-project.supabase.co',
    );
    expect(isSupabaseConfigured()).toBe(false);
    saveRuntimeSupabaseConfig({
      url: 'https://demo-project.supabase.co/rest/v1/',
      anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.mock-anon-key',
      googleWebClientId: '12345.apps.googleusercontent.com',
    });
    expect(isSupabaseConfigured()).toBe(true);

    mockUpsert.mockResolvedValue({ error: null });
    mockStorageUpload.mockResolvedValue({ error: null });

    const sampleBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    const att: AttachmentBlob = {
      id: 'att-1',
      purchaseId: 'pur-supa-1',
      kind: 'invoice',
      mimeType: 'image/jpeg',
      fileName: 'invoice.jpg',
      byteSize: 4,
      blob: sampleBytes,
      capturedAt: '2026-02-01T10:05:00.000Z',
    };

    await db.purchases.put(makePurchase());
    await db.attachments.put(att);

    const res = await syncVaultToSupabase('supa-user-1');
    expect(res.purchasesSynced).toBe(1);
    expect(res.attachmentsSynced).toBe(1);
    expect(mockStorageUpload).toHaveBeenCalledWith(
      'supa-user-1/pur-supa-1/att-1',
      expect.any(Uint8Array),
      expect.objectContaining({ contentType: 'image/jpeg', upsert: true }),
    );
    expect(mockUpsert).toHaveBeenCalledWith(
      'purchases',
      expect.arrayContaining([expect.objectContaining({ id: 'pur-supa-1', user_id: 'supa-user-1' })]),
      { onConflict: 'user_id,id' },
    );
    expect(mockUpsert).toHaveBeenCalledWith(
      'attachments',
      expect.arrayContaining([
        expect.objectContaining({
          id: 'att-1',
          storage_path: 'supa-user-1/pur-supa-1/att-1',
        }),
      ]),
      { onConflict: 'user_id,id' },
    );
  });

  it('merges Supabase Realtime inserts and deletes cleanly into Dexie', async () => {
    const { saveRuntimeSupabaseConfig } = await import('../src/features/supabase/supabaseClient');
    const { subscribeToCloudVaultChanges } = await import('../src/features/supabase/supabaseSync');

    saveRuntimeSupabaseConfig({
      url: 'https://demo-project.supabase.co',
      anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.mock-anon-key',
    });

    const onApplied = vi.fn();
    const unsub = subscribeToCloudVaultChanges('supa-user-1', onApplied);

    const purchasesHandler = realtimeHandlers.get('purchases');
    expect(purchasesHandler).toBeDefined();

    purchasesHandler!({
      eventType: 'INSERT',
      new: {
        user_id: 'supa-user-1',
        id: 'pur-rt-1',
        product_name: 'Daikin Split AC',
        brand_name: 'Daikin',
        category: 'major_appliance',
        store_name: 'Vijay Sales',
        normalized_store_name: 'vijay sales',
        store_type: 'offline',
        purchase_date: '2026-03-01',
        amount_minor: 4199000,
        currency: 'INR',
        pakka_bill_status: 'verified',
        tags: [],
        duplicate_flag: false,
        created_at: '2026-03-01T10:00:00.000Z',
        updated_at: '2026-03-01T10:00:00.000Z',
      },
    });

    await vi.waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect((await db.purchases.get('pur-rt-1'))?.productName).toBe('Daikin Split AC');

    purchasesHandler!({
      eventType: 'DELETE',
      old: { id: 'pur-rt-1' },
    });

    await vi.waitFor(() => expect(onApplied).toHaveBeenCalledTimes(2));
    expect(await db.purchases.get('pur-rt-1')).toBeUndefined();

    unsub();
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
  });

  it('exchanges native Credential Manager Google ID token via Supabase signInWithIdToken', async () => {
    const { saveRuntimeSupabaseConfig } = await import('../src/features/supabase/supabaseClient');
    const { signInWithGoogle, signOutSupabase } = await import('../src/features/supabase/supabaseAuth');

    saveRuntimeSupabaseConfig({
      url: 'https://demo-project.supabase.co',
      anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.mock-anon-key',
      googleWebClientId: '12345-web.apps.googleusercontent.com',
    });

    mockSignInWithIdToken.mockResolvedValue({
      data: {
        user: {
          id: 'supa-google-uid',
          email: 'owner@billsafe.in',
          user_metadata: { full_name: 'BillSafe Owner' },
        },
      },
      error: null,
    });
    mockUpsert.mockResolvedValue({ error: null });
    mockSignOut.mockResolvedValue({ error: null });

    const signOutGoogle = vi.fn();
    (window as unknown as { BillSafeNative?: unknown }).BillSafeNative = {
      signInWithGoogle: (clientId: string) => {
        expect(clientId).toBe('12345-web.apps.googleusercontent.com');
        queueMicrotask(() => {
          window.dispatchEvent(
            new CustomEvent('billsafeGoogleSignInResult', {
              detail: { idToken: 'native-google-jwt' },
            }),
          );
        });
        return true;
      },
      signOutGoogle,
    };

    const account = await signInWithGoogle();
    expect(mockSignInWithIdToken).toHaveBeenCalledWith({
      provider: 'google',
      token: 'native-google-jwt',
    });
    expect(account).toEqual({
      uid: 'supa-google-uid',
      email: 'owner@billsafe.in',
      displayName: 'BillSafe Owner',
    });

    await signOutSupabase();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(signOutGoogle).toHaveBeenCalledTimes(1);
  });

  it('skips redundant Storage uploads, preserves newer local edits on restore, and cascades Realtime deletes', async () => {
    const { saveRuntimeSupabaseConfig, clearRuntimeSupabaseConfig } = await import(
      '../src/features/supabase/supabaseClient'
    );
    const { syncVaultToSupabase, restoreVaultFromSupabase, subscribeToCloudVaultChanges } =
      await import('../src/features/supabase/supabaseSync');

    const configListener = vi.fn();
    window.addEventListener('billsafeSupabaseConfigChanged', configListener);

    saveRuntimeSupabaseConfig({
      url: 'https://demo-project.supabase.co',
      anonKey: 'sb_publishable_mock_key_123456789012345',
    });
    expect(configListener).toHaveBeenCalledTimes(1);

    mockUpsert.mockResolvedValue({ error: null });
    mockStorageUpload.mockResolvedValue({ error: null });
    mockSelectByTable.mockImplementation(async (table: string) => {
      if (table === 'attachments') {
        return { data: [{ id: 'att-cached', byte_size: 4 }], error: null };
      }
      if (table === 'purchases') {
        return {
          data: [
            {
              user_id: 'supa-user-1',
              id: 'pur-supa-1',
              product_name: 'Stale Cloud Name',
              brand_name: 'Samsung',
              category: 'major_appliance',
              store_name: 'Reliance Digital',
              normalized_store_name: 'reliance digital',
              store_type: 'offline',
              purchase_date: '2026-02-01',
              amount_minor: 2899000,
              currency: 'INR',
              pakka_bill_status: 'verified',
              tags: [],
              duplicate_flag: false,
              created_at: '2026-02-01T10:00:00.000Z',
              updated_at: '2026-02-01T10:00:00.000Z',
            },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    await db.purchases.put(
      makePurchase({
        productName: 'Newer Local Edit',
        updatedAt: '2026-02-05T10:00:00.000Z',
      }),
    );
    await db.attachments.put({
      id: 'att-cached',
      purchaseId: 'pur-supa-1',
      kind: 'invoice',
      mimeType: 'image/jpeg',
      byteSize: 4,
      blob: new Uint8Array([9, 8, 7, 6]).buffer,
      capturedAt: '2026-02-01T10:05:00.000Z',
    });

    await syncVaultToSupabase('supa-user-1');
    expect(mockStorageUpload).not.toHaveBeenCalled();

    const restored = await restoreVaultFromSupabase('supa-user-1', { includeAttachments: false });
    expect(restored.purchasesRestored).toBe(0);
    expect((await db.purchases.get('pur-supa-1'))?.productName).toBe('Newer Local Edit');

    await db.deadlines.put({
      id: 'dl-cascade',
      purchaseId: 'pur-supa-1',
      type: 'warranty',
      componentLabel: 'Unit Warranty',
      dueDate: '2027-02-01',
      source: 'preset',
      manuallyOverridden: false,
      status: 'active',
    });

    const unsub = subscribeToCloudVaultChanges('supa-user-1');
    realtimeHandlers.get('purchases')!({ eventType: 'DELETE', old: { id: 'pur-supa-1' } });
    await vi.waitFor(async () => {
      expect(await db.purchases.get('pur-supa-1')).toBeUndefined();
      expect(await db.deadlines.get('dl-cascade')).toBeUndefined();
    });

    unsub();
    clearRuntimeSupabaseConfig();
    expect(configListener).toHaveBeenCalledTimes(2);
    window.removeEventListener('billsafeSupabaseConfigChanged', configListener);
  });

  it('deletes ONLY the signed-in user own Postgres rows and Storage folder on DPDP delete', async () => {
    const { saveRuntimeSupabaseConfig } = await import('../src/features/supabase/supabaseClient');
    const { deleteAllCloudVaultData } = await import('../src/features/supabase/supabaseSync');

    saveRuntimeSupabaseConfig({
      url: 'https://demo-project.supabase.co',
      anonKey: 'sb_publishable_mock_key_123456789012345',
    });

    // Reject if active session belongs to a different user
    mockGetSession.mockResolvedValueOnce({
      data: { session: { user: { id: 'other-user-99' } } },
    });
    await expect(deleteAllCloudVaultData('supa-user-1')).rejects.toThrow(/mismatch/i);
    expect(mockDeleteEq).not.toHaveBeenCalled();

    // Allow only matching user and filter out any non-owned Storage paths
    mockGetSession.mockResolvedValueOnce({
      data: { session: { user: { id: 'supa-user-1' } } },
    });
    mockSelectByTable.mockImplementation(async (table: string) => {
      if (table === 'attachments') {
        return {
          data: [
            { storage_path: 'supa-user-1/pur-1/att-1' },
            { storage_path: 'other-user-99/pur-2/att-secret' },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });
    mockStorageList.mockResolvedValueOnce({
      data: [{ name: 'pur-1', id: 'att-orphaned' }],
      error: null,
    });
    mockStorageRemove.mockResolvedValue({ error: null });

    await deleteAllCloudVaultData('supa-user-1');

    expect(mockStorageRemove).toHaveBeenCalledWith([
      'supa-user-1/pur-1/att-1',
      'supa-user-1/pur-1',
    ]);
    expect(mockStorageRemove.mock.calls[0]?.[0]).not.toContain('other-user-99/pur-2/att-secret');

    expect(mockDeleteEq).toHaveBeenCalledWith('attachments', 'user_id', 'supa-user-1');
    expect(mockDeleteEq).toHaveBeenCalledWith('service_logs', 'user_id', 'supa-user-1');
    expect(mockDeleteEq).toHaveBeenCalledWith('handovers', 'user_id', 'supa-user-1');
    expect(mockDeleteEq).toHaveBeenCalledWith('deadlines', 'user_id', 'supa-user-1');
    expect(mockDeleteEq).toHaveBeenCalledWith('purchases', 'user_id', 'supa-user-1');
    expect(mockDeleteEq).toHaveBeenCalledWith('profiles', 'id', 'supa-user-1');
  });

  it('enforces user_id storage prefix, file size limit, and allowed MIME types in sync and schema.sql', async () => {
    const {
      MAX_ATTACHMENT_UPLOAD_BYTES,
      buildAttachmentStoragePath,
      validateAttachmentUpload,
    } = await import('../src/features/supabase/syncEngine');

    const safePath = buildAttachmentStoragePath('user-123', {
      purchaseId: '../pur-1',
      id: 'att/2',
    });
    expect(safePath.startsWith('user-123/')).toBe(true);
    expect(safePath).not.toContain('..');

    expect(
      validateAttachmentUpload({
        uid: 'user-123',
        storagePath: safePath,
        mimeType: 'image/jpg',
        byteSize: 2048,
      }),
    ).toEqual({ mimeType: 'image/jpeg' });

    expect(() =>
      validateAttachmentUpload({
        uid: 'user-123',
        storagePath: 'other-user/pur-1/att-2',
        mimeType: 'image/png',
        byteSize: 1024,
      }),
    ).toThrow(/user_id prefix/i);

    expect(() =>
      validateAttachmentUpload({
        uid: 'user-123',
        storagePath: safePath,
        mimeType: 'image/jpeg',
        byteSize: MAX_ATTACHMENT_UPLOAD_BYTES + 1,
      }),
    ).toThrow(/15 MB/i);

    expect(() =>
      validateAttachmentUpload({
        uid: 'user-123',
        storagePath: safePath,
        mimeType: 'text/html',
        byteSize: 512,
      }),
    ).toThrow(/Unsupported attachment MIME type/i);

    expect(schemaSql).toContain('file_size_limit');
    expect(schemaSql).toContain('allowed_mime_types');
    expect(schemaSql).toContain('Users read own receipt vault objects');
    expect(schemaSql).toContain('Users upload own receipt vault objects');
    expect(schemaSql).toContain('Users update own receipt vault objects');
    expect(schemaSql).toContain('Users delete own receipt vault objects');
  });

  it('keeps MainActivity WebView locked to bundled origin with minimal bridge', () => {
    expect(mainActivity).toContain('hardenWebViewSettings');
    expect(mainActivity).toContain('setAllowFileAccess(false)');
    expect(mainActivity).toContain('setAllowContentAccess(false)');
    expect(mainActivity).toContain('setGeolocationEnabled(false)');
    expect(mainActivity).toContain('setJavaScriptCanOpenWindowsAutomatically(false)');
    expect(mainActivity).toContain('HardenedBridgeWebViewClient');
    expect(mainActivity).not.toContain('public boolean shareFile(');
    expect(mainActivity).not.toContain('public boolean saveFile(');
  });
});
