import type { Session, User } from '@supabase/supabase-js';
import {
  getSupabaseClient,
  getSupabaseConfig,
  isSupabaseConfigured,
} from './supabaseClient';

export interface SupabaseAccountInfo {
  uid: string;
  email: string | null;
  displayName: string | null;
}

interface NativeGoogleSignInBridge {
  signInWithGoogle?: (serverClientId: string) => boolean;
  signOutGoogle?: () => void;
}

interface GoogleSignInEventDetail {
  idToken?: string;
  error?: string;
}

let cachedCurrentUser: SupabaseAccountInfo | null = null;

function getNativeGoogleBridge(): NativeGoogleSignInBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { BillSafeNative?: NativeGoogleSignInBridge }).BillSafeNative;
}

function toAccountInfo(user: User | null | undefined): SupabaseAccountInfo | null {
  if (!user) return null;
  const meta = user.user_metadata as Record<string, unknown> | undefined;
  const fullName =
    (typeof meta?.full_name === 'string' && meta.full_name) ||
    (typeof meta?.name === 'string' && meta.name) ||
    null;
  return {
    uid: user.id,
    email: user.email ?? null,
    displayName: fullName,
  };
}

function requestNativeGoogleIdToken(
  bridge: NativeGoogleSignInBridge,
  serverClientId: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!bridge.signInWithGoogle) {
      reject(new Error('Native Google Sign-In bridge is unavailable.'));
      return;
    }

    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('billsafeGoogleSignInResult', handleResult);
      reject(new Error('Google Sign-In timed out.'));
    }, 120_000);

    const handleResult = (event: Event) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener('billsafeGoogleSignInResult', handleResult);
      const detail = (event as CustomEvent<GoogleSignInEventDetail | undefined>).detail;
      if (detail?.idToken) {
        resolve(detail.idToken);
      } else {
        reject(new Error(detail?.error || 'Google Sign-In failed.'));
      }
    };

    window.addEventListener('billsafeGoogleSignInResult', handleResult);

    try {
      const started = bridge.signInWithGoogle(serverClientId);
      if (!started && !settled) {
        settled = true;
        window.clearTimeout(timeoutId);
        window.removeEventListener('billsafeGoogleSignInResult', handleResult);
        reject(new Error('Unable to launch native Google Sign-In.'));
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        window.clearTimeout(timeoutId);
        window.removeEventListener('billsafeGoogleSignInResult', handleResult);
        reject(err instanceof Error ? err : new Error('Native Google Sign-In failed.'));
      }
    }
  });
}

async function ensureUserProfileRow(user: User): Promise<void> {
  try {
    const supabase = getSupabaseClient();
    const account = toAccountInfo(user);
    await supabase.from('profiles').upsert(
      {
        id: user.id,
        email: account?.email,
        display_name: account?.displayName,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    );
  } catch {
    // Non-fatal if profiles table is not yet seeded or user is offline
  }
}

export function getCurrentSupabaseUser(): SupabaseAccountInfo | null {
  return cachedCurrentUser;
}

export async function refreshCurrentSupabaseUser(): Promise<SupabaseAccountInfo | null> {
  if (!isSupabaseConfigured()) {
    cachedCurrentUser = null;
    return null;
  }
  try {
    const supabase = getSupabaseClient();
    const { data } = await supabase.auth.getSession();
    cachedCurrentUser = toAccountInfo(data.session?.user);
    return cachedCurrentUser;
  } catch {
    return cachedCurrentUser;
  }
}

export function subscribeSupabaseAuth(
  callback: (user: SupabaseAccountInfo | null) => void,
): () => void {
  if (!isSupabaseConfigured()) {
    cachedCurrentUser = null;
    callback(null);
    return () => {};
  }

  try {
    const supabase = getSupabaseClient();
    let active = true;

    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      cachedCurrentUser = toAccountInfo(data.session?.user);
      callback(cachedCurrentUser);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session: Session | null) => {
      if (!active) return;
      cachedCurrentUser = toAccountInfo(session?.user);
      callback(cachedCurrentUser);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  } catch {
    callback(null);
    return () => {};
  }
}

export async function signUpWithEmail(
  email: string,
  password: string,
): Promise<{ account: SupabaseAccountInfo | null; needsEmailConfirmation: boolean }> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
  });
  if (error) throw new Error(error.message);

  if (data.user && data.session) {
    await ensureUserProfileRow(data.user);
  }
  const account = data.session ? toAccountInfo(data.user) : null;
  if (account) cachedCurrentUser = account;
  return {
    account,
    needsEmailConfirmation: Boolean(data.user && !data.session),
  };
}

export async function resendSignupConfirmation(email: string): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim(),
  });
  if (error) throw new Error(error.message);
}

export async function signInWithEmail(
  email: string,
  password: string,
): Promise<SupabaseAccountInfo> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw new Error(error.message);
  if (!data.user) throw new Error('Supabase did not return an authenticated user.');

  await ensureUserProfileRow(data.user);
  const account = toAccountInfo(data.user)!;
  cachedCurrentUser = account;
  return account;
}

export async function signInWithGoogle(): Promise<SupabaseAccountInfo | null> {
  const supabase = getSupabaseClient();
  const bridge = getNativeGoogleBridge();
  const { googleWebClientId } = getSupabaseConfig();

  if (bridge?.signInWithGoogle) {
    if (!googleWebClientId) {
      throw new Error(
        'Set Google Web Client ID in .env (VITE_GOOGLE_WEB_CLIENT_ID) or Supabase Settings to use 1-tap Android Google Sign-In.',
      );
    }
    const idToken = await requestNativeGoogleIdToken(bridge, googleWebClientId);
    const { data, error } = await supabase.auth.signInWithIdToken({
      provider: 'google',
      token: idToken,
    });
    if (error) throw new Error(error.message);
    if (!data.user) throw new Error('Google Sign-In did not return a Supabase user.');
    await ensureUserProfileRow(data.user);
    const account = toAccountInfo(data.user);
    cachedCurrentUser = account;
    return account;
  }

  const redirectTo =
    typeof window !== 'undefined' ? window.location.origin : undefined;
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: redirectTo ? { redirectTo } : undefined,
  });
  if (error) throw new Error(error.message);
  return null;
}

export interface SupabaseAuthCapabilities {
  emailEnabled: boolean;
  googleEnabled: boolean;
  mailerAutoconfirm: boolean;
}

export function isNativeGoogleBridgeAvailable(): boolean {
  return Boolean(getNativeGoogleBridge()?.signInWithGoogle);
}

export async function fetchSupabaseAuthCapabilities(): Promise<SupabaseAuthCapabilities | null> {
  if (!isSupabaseConfigured() || typeof fetch !== 'function') return null;
  try {
    const cfg = getSupabaseConfig();
    const res = await fetch(`${cfg.url}/auth/v1/settings`, {
      headers: { apikey: cfg.anonKey },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      external?: { email?: boolean; google?: boolean };
      mailer_autoconfirm?: boolean;
    };
    return {
      emailEnabled: json.external?.email !== false,
      googleEnabled: json.external?.google === true,
      mailerAutoconfirm: json.mailer_autoconfirm === true,
    };
  } catch {
    return null;
  }
}

export async function signOutSupabase(): Promise<void> {
  cachedCurrentUser = null;
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseClient();
    await supabase.auth.signOut();
  }
  try {
    getNativeGoogleBridge()?.signOutGoogle?.();
  } catch {
    // Ignore native credential clear errors outside Android
  }
}
