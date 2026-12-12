import React from 'react';
import * as SentryCapacitor from '@sentry/capacitor';
import * as SentryReact from '@sentry/react';
import type { Breadcrumb, ErrorEvent } from '@sentry/core';

export const APP_RELEASE_VERSION = 'billsafe-india@1.0.0';

const SENSITIVE_KEYS = new Set([
  'productname',
  'storename',
  'normalizedstorename',
  'sellergstin',
  'gstin',
  'invoicenumber',
  'serialorimei',
  'serialnumber',
  'imei',
  'modelnumber',
  'policynumber',
  'claimphoneorurl',
  'providername',
  'username',
  'user_name',
  'userphone',
  'user_phone',
  'userid',
  'user_id',
  'email',
  'phone',
  'mobile',
  'ip_address',
  'ip',
  'blob',
  'base64',
  'image',
  'ocrtext',
  'rawtext',
  'notes',
  'authorization',
  'cookie',
  'cookies',
  'apikey',
  'token',
  'access_token',
  'refresh_token',
  'idtoken',
  'applockpinhash',
  'applockpinsalt',
  'forwardingemail',
  'whatsappsynctoken',
  'filename',
]);

const DATA_URL_RE = /data:(?:image|application\/pdf|application\/octet-stream)[^;\s]*;base64,[A-Za-z0-9+/=]+/gi;
const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const PAN_RE = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
const AADHAAR_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const INDIAN_PHONE_RE = /(?:\+91[\s-]?)?[6-9]\d{9}\b/g;
const BEARER_OR_JWT_RE = /(?:Bearer\s+[A-Za-z0-9._~+/-]+=*|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?)/g;
const QUERY_SECRET_RE = /([?&](?:token|access_token|refresh_token|apikey|key|code|email|phone)=)[^&\s#]+/gi;
const LOCAL_USER_PATH_RE = /(?:[A-Za-z]:\\Users\\[^\\\s]+|\/Users\/[^/\s]+|\/home\/[^/\s]+)/g;

export interface CrashReportingStatus {
  optedIn: boolean;
  dsnConfigured: boolean;
  active: boolean;
  reason: 'disabled' | 'missing_dsn' | 'active';
}

let crashReportingOptedIn = false;
let sentryInitialized = false;
let initializedDsn: string | null = null;

function isNativeCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
    BillSafeNative?: unknown;
  };
  return Boolean(win.Capacitor?.isNativePlatform?.() || win.BillSafeNative);
}

export function getConfiguredSentryDsn(): string {
  const raw = (import.meta.env.VITE_SENTRY_DSN as string | undefined) ?? '';
  return raw.trim();
}

export function scrubCrashText(input: string): string {
  if (!input) return '';
  let out = input;
  out = out.replace(DATA_URL_RE, '[REDACTED_MEDIA_DATA]');
  out = out.replace(BEARER_OR_JWT_RE, '[REDACTED_TOKEN]');
  out = out.replace(QUERY_SECRET_RE, '$1[REDACTED]');
  out = out.replace(EMAIL_RE, '[REDACTED_EMAIL]');
  out = out.replace(GSTIN_RE, '[REDACTED_GSTIN]');
  out = out.replace(PAN_RE, '[REDACTED_PAN]');
  out = out.replace(INDIAN_PHONE_RE, '[REDACTED_PHONE]');
  out = out.replace(AADHAAR_RE, '[REDACTED_ID]');
  out = out.replace(LOCAL_USER_PATH_RE, '[REDACTED_PATH]');
  return out.length > 2000 ? `${out.slice(0, 2000)}…` : out;
}

export function scrubCrashUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl, 'https://billsafe.local');
    return scrubCrashText(`${parsed.origin === 'https://billsafe.local' ? '' : parsed.origin}${parsed.pathname}`);
  } catch {
    return scrubCrashText(rawUrl.split('?')[0] ?? '');
  }
}

export function scrubCrashValue<T>(value: T, depth = 0): T {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[TRUNCATED]' as unknown as T;

  if (typeof value === 'string') {
    return scrubCrashText(value) as unknown as T;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return '[REDACTED_BINARY]' as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => scrubCrashValue(item, depth + 1)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase();
      if (SENSITIVE_KEYS.has(normalizedKey)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = scrubCrashValue(entry, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}

export function scrubBreadcrumb(
  breadcrumb: Breadcrumb,
  optedIn: boolean = crashReportingOptedIn,
): Breadcrumb | null {
  if (!optedIn) return null;

  // Never forward raw console logs that might include OCR or receipt fields
  if (breadcrumb.category === 'console') {
    return null;
  }

  const next: Breadcrumb = {
    ...breadcrumb,
    message: breadcrumb.message ? scrubCrashText(breadcrumb.message) : undefined,
  };

  if (breadcrumb.data) {
    const cleanedData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(breadcrumb.data)) {
      const lower = k.toLowerCase();
      if (
        SENSITIVE_KEYS.has(lower) ||
        lower === 'request_body' ||
        lower === 'response_body' ||
        lower === 'body'
      ) {
        continue;
      }
      if ((lower === 'url' || lower === 'from' || lower === 'to') && typeof v === 'string') {
        cleanedData[k] = scrubCrashUrl(v);
      } else {
        cleanedData[k] = scrubCrashValue(v, 1);
      }
    }
    next.data = cleanedData;
  }

  return next;
}

export function scrubCrashEvent(
  event: ErrorEvent,
  optedIn: boolean = crashReportingOptedIn,
): ErrorEvent | null {
  if (!optedIn) return null;

  const scrubbed: ErrorEvent = {
    ...event,
  };

  // Never attach user identity fields
  delete scrubbed.user;

  if (scrubbed.message) {
    scrubbed.message = scrubCrashText(scrubbed.message);
  }

  if (scrubbed.logentry) {
    scrubbed.logentry = {
      ...scrubbed.logentry,
      message: scrubbed.logentry.message ? scrubCrashText(scrubbed.logentry.message) : undefined,
      params: scrubbed.logentry.params
        ? (scrubCrashValue(scrubbed.logentry.params, 1) as string[])
        : undefined,
    };
  }

  if (scrubbed.request) {
    scrubbed.request = {
      method: scrubbed.request.method,
      url: scrubbed.request.url ? scrubCrashUrl(scrubbed.request.url) : undefined,
    };
  }

  if (scrubbed.exception?.values) {
    scrubbed.exception = {
      values: scrubbed.exception.values.map((ex) => ({
        ...ex,
        value: ex.value ? scrubCrashText(ex.value) : undefined,
        stacktrace: ex.stacktrace
          ? {
              ...ex.stacktrace,
              frames: ex.stacktrace.frames?.map((frame) => ({
                ...frame,
                filename: frame.filename ? scrubCrashUrl(frame.filename) : undefined,
                abs_path: frame.abs_path ? scrubCrashUrl(frame.abs_path) : undefined,
                vars: undefined,
              })),
            }
          : undefined,
      })),
    };
  }

  if (Array.isArray(scrubbed.breadcrumbs)) {
    scrubbed.breadcrumbs = scrubbed.breadcrumbs
      .map((b) => scrubBreadcrumb(b, optedIn))
      .filter((b): b is Breadcrumb => Boolean(b));
  }

  if (scrubbed.extra) {
    scrubbed.extra = scrubCrashValue(scrubbed.extra, 1);
  }

  if (scrubbed.contexts) {
    const cleanedContexts = scrubCrashValue(scrubbed.contexts, 1);
    scrubbed.contexts = cleanedContexts;
  }

  if (scrubbed.tags) {
    const cleanedTags: NonNullable<ErrorEvent['tags']> = {};
    for (const [k, v] of Object.entries(scrubbed.tags)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase()) || v === undefined) continue;
      cleanedTags[k] = typeof v === 'string' ? scrubCrashText(v) : v;
    }
    scrubbed.tags = cleanedTags;
  }

  return scrubbed;
}

export async function syncCrashReportingPreference(options: {
  enabled: boolean;
  dsn?: string;
  release?: string;
}): Promise<CrashReportingStatus> {
  const dsn = (options.dsn ?? getConfiguredSentryDsn()).trim();
  const optedIn = Boolean(options.enabled);
  crashReportingOptedIn = optedIn;

  if (!optedIn) {
    if (sentryInitialized) {
      sentryInitialized = false;
      initializedDsn = null;
      try {
        await SentryCapacitor.close();
      } catch {
        // Ignore teardown failures in non-browser/test runtimes
      }
    }
    return {
      optedIn: false,
      dsnConfigured: Boolean(dsn),
      active: false,
      reason: 'disabled',
    };
  }

  if (!dsn) {
    return {
      optedIn: true,
      dsnConfigured: false,
      active: false,
      reason: 'missing_dsn',
    };
  }

  if (!sentryInitialized || initializedDsn !== dsn) {
    const native = isNativeCapacitorRuntime();
    SentryCapacitor.init(
      {
        dsn,
        release: options.release ?? APP_RELEASE_VERSION,
        environment: import.meta.env.MODE || 'production',
        sendDefaultPii: false,
        attachStacktrace: true,
        maxBreadcrumbs: 20,
        enableNative: native,
        enableNativeCrashHandling: native,
        enableAutoSessionTracking: false,
        beforeSend: (event) => scrubCrashEvent(event, crashReportingOptedIn),
        beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb, crashReportingOptedIn),
        initialScope: {
          tags: {
            app: 'billsafe',
            platform: native ? 'android-capacitor' : 'web-pwa',
          },
        },
      },
      SentryReact.init,
    );
    sentryInitialized = true;
    initializedDsn = dsn;
  }

  return {
    optedIn: true,
    dsnConfigured: true,
    active: true,
    reason: 'active',
  };
}

export function isCrashReportingActive(): boolean {
  return crashReportingOptedIn && sentryInitialized;
}

export function captureHandledException(
  error: unknown,
  tags?: Record<string, string>,
): boolean {
  if (!crashReportingOptedIn || !sentryInitialized) {
    return false;
  }
  const safeTags = tags ? (scrubCrashValue(tags, 1) as Record<string, string>) : undefined;
  SentryReact.withScope((scope) => {
    if (safeTags) {
      for (const [k, v] of Object.entries(safeTags)) {
        if (!SENSITIVE_KEYS.has(k.toLowerCase())) {
          scope.setTag(k, v);
        }
      }
    }
    SentryReact.captureException(error);
  });
  return true;
}

export function resetCrashReportingStateForTests(): void {
  crashReportingOptedIn = false;
  sentryInitialized = false;
  initializedDsn = null;
}

interface CrashErrorBoundaryProps {
  children: React.ReactNode;
}

interface CrashErrorBoundaryState {
  hasError: boolean;
}

export class CrashErrorBoundary extends React.Component<
  CrashErrorBoundaryProps,
  CrashErrorBoundaryState
> {
  constructor(props: CrashErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): CrashErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    captureHandledException(error, { boundary: 'root' });
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return React.createElement(
        'div',
        { className: 'app-frame', style: { padding: 20 } },
        React.createElement(
          'div',
          {
            className: 'glass glass-card',
            style: { padding: 20, display: 'flex', flexDirection: 'column', gap: 10 },
          },
          React.createElement(
            'div',
            { className: 'h', style: { fontWeight: 700, fontSize: 18 } },
            'Something went wrong',
          ),
          React.createElement(
            'div',
            { className: 'muted', style: { fontSize: 13.5 } },
            'Your local bills and warranty data remain safely stored on this device.',
          ),
          React.createElement(
            'button',
            {
              type: 'button',
              className: 'pill-btn pill-btn-dark pill-btn-sm',
              style: { alignSelf: 'flex-start' },
              onClick: () => window.location.reload(),
            },
            'Reload BillSafe',
          ),
        ),
      );
    }
    return this.props.children;
  }
}
