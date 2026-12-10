import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const RUNTIME_CONFIG_STORAGE_KEY = 'billsafe_supabase_config_v1';

export interface SupabaseRuntimeConfig {
  url: string;
  anonKey: string;
  googleWebClientId?: string;
}

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

function readStoredRuntimeConfig(): Partial<SupabaseRuntimeConfig> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(RUNTIME_CONFIG_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<SupabaseRuntimeConfig>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function normalizeSupabaseUrl(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

export function getSupabaseConfig(): SupabaseRuntimeConfig {
  const stored = readStoredRuntimeConfig();
  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || '';
  const envAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || '';
  const envGoogleClientId =
    (import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID as string | undefined) || '';

  return {
    url: normalizeSupabaseUrl(stored.url || envUrl),
    anonKey: (stored.anonKey || envAnonKey).trim(),
    googleWebClientId: (stored.googleWebClientId || envGoogleClientId).trim() || undefined,
  };
}

export function isSupabaseConfigured(): boolean {
  const cfg = getSupabaseConfig();
  return /^https?:\/\/.+/i.test(cfg.url) && cfg.anonKey.length > 20;
}

export function saveRuntimeSupabaseConfig(config: SupabaseRuntimeConfig): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const normalized: SupabaseRuntimeConfig = {
    url: normalizeSupabaseUrl(config.url),
    anonKey: config.anonKey.trim(),
    googleWebClientId: config.googleWebClientId?.trim() || undefined,
  };
  window.localStorage.setItem(RUNTIME_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
  cachedClient = null;
  cachedSignature = '';
  window.dispatchEvent(new CustomEvent('billsafeSupabaseConfigChanged'));
}

export function clearRuntimeSupabaseConfig(): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(RUNTIME_CONFIG_STORAGE_KEY);
  }
  cachedClient = null;
  cachedSignature = '';
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('billsafeSupabaseConfigChanged'));
  }
}

export function getSupabaseClient(): SupabaseClient {
  const cfg = getSupabaseConfig();
  if (!/^https?:\/\/.+/i.test(cfg.url) || !cfg.anonKey) {
    throw new Error(
      'Supabase is not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (or paste them in Settings -> Supabase Cloud Vault).',
    );
  }

  const signature = `${cfg.url}|${cfg.anonKey}`;
  if (cachedClient && cachedSignature === signature) {
    return cachedClient;
  }

  cachedClient = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  cachedSignature = signature;
  return cachedClient;
}
