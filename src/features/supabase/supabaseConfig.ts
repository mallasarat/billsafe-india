import type { BrandSupport, ItemCategory } from '../../db/types';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';

export interface BillSafeAppConfig {
  enableCloudVaultSync: boolean;
  enableRealtimeCloudSync: boolean;
  enableStorageAttachmentSync: boolean;
  appNoticeBannerText: string;
  brandCatalogOverrides: BrandSupport[];
}

export const DEFAULT_APP_CONFIG: BillSafeAppConfig = {
  enableCloudVaultSync: true,
  enableRealtimeCloudSync: true,
  enableStorageAttachmentSync: true,
  appNoticeBannerText: '',
  brandCatalogOverrides: [],
};

const VALID_CATEGORIES = new Set<ItemCategory>([
  'major_appliance',
  'mobile_laptop',
  'water_purifier_kitchen',
  'power_backup_audio',
  'vehicle',
  'furniture_mattress',
  'other',
]);

export function parseBrandCatalogOverrides(rawValue: unknown): BrandSupport[] {
  let parsed: unknown = rawValue;
  if (typeof rawValue === 'string') {
    if (!rawValue.trim()) return [];
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];

  const valid: BrandSupport[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<BrandSupport>;
    if (
      typeof candidate.brandId !== 'string' ||
      !candidate.brandId.trim() ||
      typeof candidate.displayName !== 'string' ||
      !candidate.displayName.trim() ||
      typeof candidate.category !== 'string' ||
      !VALID_CATEGORIES.has(candidate.category as ItemCategory) ||
      typeof candidate.serviceLocatorUrl !== 'string'
    ) {
      continue;
    }
    valid.push({
      brandId: candidate.brandId.trim().toLowerCase(),
      displayName: candidate.displayName.trim(),
      category: candidate.category as ItemCategory,
      aliases: Array.isArray(candidate.aliases)
        ? candidate.aliases.map((a) => String(a).trim().toLowerCase()).filter(Boolean)
        : [candidate.brandId.trim().toLowerCase()],
      tollFreeNumber: candidate.tollFreeNumber ? String(candidate.tollFreeNumber).trim() : undefined,
      whatsappSupportUrl: candidate.whatsappSupportUrl
        ? String(candidate.whatsappSupportUrl).trim()
        : undefined,
      serviceLocatorUrl: candidate.serviceLocatorUrl.trim(),
      nodalOfficerEmail: candidate.nodalOfficerEmail
        ? String(candidate.nodalOfficerEmail).trim()
        : undefined,
      grievancePortalUrl: candidate.grievancePortalUrl
        ? String(candidate.grievancePortalUrl).trim()
        : undefined,
      verifiedAt: candidate.verifiedAt || new Date().toISOString().slice(0, 10),
      version: candidate.version || 'supabase-config',
    });
  }
  return valid;
}

function toBooleanFlag(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val;
  if (val === 'true') return true;
  if (val === 'false') return false;
  return fallback;
}

/**
 * Fetches optional dynamic overrides from `public.app_config` in Supabase.
 * Safe offline or when Supabase is not yet configured (returns defaults silently).
 */
export async function refreshSupabaseAppConfig(): Promise<BillSafeAppConfig> {
  if (!isSupabaseConfigured()) {
    return { ...DEFAULT_APP_CONFIG };
  }

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.from('app_config').select('key, value');
    if (error || !Array.isArray(data)) {
      return { ...DEFAULT_APP_CONFIG };
    }

    const map = new Map<string, unknown>();
    for (const row of data as Array<{ key?: unknown; value?: unknown }>) {
      if (typeof row.key === 'string') {
        map.set(row.key, row.value);
      }
    }

    const bannerRaw = map.get('app_notice_banner_text');
    return {
      enableCloudVaultSync: toBooleanFlag(
        map.get('enable_cloud_vault_sync'),
        DEFAULT_APP_CONFIG.enableCloudVaultSync,
      ),
      enableRealtimeCloudSync: toBooleanFlag(
        map.get('enable_realtime_cloud_sync'),
        DEFAULT_APP_CONFIG.enableRealtimeCloudSync,
      ),
      enableStorageAttachmentSync: toBooleanFlag(
        map.get('enable_storage_attachment_sync'),
        DEFAULT_APP_CONFIG.enableStorageAttachmentSync,
      ),
      appNoticeBannerText: typeof bannerRaw === 'string' ? bannerRaw.trim() : '',
      brandCatalogOverrides: parseBrandCatalogOverrides(map.get('brand_catalog_overrides_json')),
    };
  } catch {
    return { ...DEFAULT_APP_CONFIG };
  }
}
