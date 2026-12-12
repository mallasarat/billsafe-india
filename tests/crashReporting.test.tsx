import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Breadcrumb, ErrorEvent } from '@sentry/core';
import { db, getOrCreateBackupState, wipeAllLocalData } from '../src/db/schema';
import { SettingsBackupScreen } from '../src/features/backup/SettingsBackupScreen';
import {
  captureHandledException,
  isCrashReportingActive,
  resetCrashReportingStateForTests,
  scrubBreadcrumb,
  scrubCrashEvent,
  scrubCrashText,
  syncCrashReportingPreference,
} from '../src/features/telemetry/crashReporting';

const sentryMocks = vi.hoisted(() => ({
  capInit: vi.fn(),
  capClose: vi.fn().mockResolvedValue(undefined),
  reactInit: vi.fn(),
  captureException: vi.fn(),
  withScope: vi.fn((cb: (scope: { setTag: (k: string, v: string) => void }) => void) => {
    cb({ setTag: vi.fn() });
  }),
}));

vi.mock('@sentry/capacitor', () => ({
  init: sentryMocks.capInit,
  close: sentryMocks.capClose,
}));

vi.mock('@sentry/react', () => ({
  init: sentryMocks.reactInit,
  captureException: sentryMocks.captureException,
  withScope: sentryMocks.withScope,
}));

describe('Phase 6: Opt-in Crash Reporting & PII Scrubbing', () => {
  beforeEach(async () => {
    await wipeAllLocalData(db);
    resetCrashReportingStateForTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetCrashReportingStateForTests();
  });

  it('defaults crashReportingEnabled to false and never initializes Sentry when opted out', async () => {
    const state = await getOrCreateBackupState(db);
    expect(state.crashReportingEnabled).toBe(false);

    const status = await syncCrashReportingPreference({
      enabled: Boolean(state.crashReportingEnabled),
      dsn: 'https://publickey@o12345.ingest.sentry.io/999',
    });

    expect(status.active).toBe(false);
    expect(status.reason).toBe('disabled');
    expect(isCrashReportingActive()).toBe(false);
    expect(sentryMocks.capInit).not.toHaveBeenCalled();
    expect(
      captureHandledException(new Error('should not send while opted out')),
    ).toBe(false);
    expect(sentryMocks.captureException).not.toHaveBeenCalled();
  });

  it('scrubs GSTINs, Indian phone numbers, emails, PAN, receipt fields, base64 images, and tokens', () => {
    const raw =
      'Error parsing receipt for +91 9876543210, email ananya@example.com, GSTIN 27AABCU9603R1ZM, PAN ABCDE1234F, JWT eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig, path C:\\Users\\malla\\Documents\\bill.jpg, image data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const scrubbedText = scrubCrashText(raw);

    expect(scrubbedText).not.toContain('9876543210');
    expect(scrubbedText).not.toContain('ananya@example.com');
    expect(scrubbedText).not.toContain('27AABCU9603R1ZM');
    expect(scrubbedText).not.toContain('ABCDE1234F');
    expect(scrubbedText).not.toContain('eyJhbGci');
    expect(scrubbedText).not.toContain('malla');
    expect(scrubbedText).not.toContain('/9j/4AAQSkZJRg==');

    const noisyEvent: ErrorEvent = {
      type: undefined,
      message: 'Failed saving LG OLED TV from Croma (+919876543210)',
      user: {
        id: 'user-123',
        email: 'ananya@example.com',
        username: 'Ananya',
        ip_address: '103.21.44.5',
      },
      request: {
        url: 'https://xyz.supabase.co/rest/v1/purchases?apikey=secret&token=abc',
        headers: { Authorization: 'Bearer secret-token' },
        cookies: { sid: 'cookie-secret' },
        data: { productName: 'LG OLED TV' },
      },
      exception: {
        values: [
          {
            type: 'Error',
            value: 'GSTIN 27AABCU9603R1ZM rejected for ananya@example.com',
            stacktrace: {
              frames: [
                {
                  filename: 'https://localhost/assets/index.js?token=secret',
                  abs_path: 'C:\\Users\\malla\\project\\src\\capture.ts',
                  vars: { invoiceNumber: 'INV-9988', serialOrImei: 'SN123456' },
                },
              ],
            },
          },
        ],
      },
      extra: {
        productName: 'LG OLED C4',
        storeName: 'Croma Mumbai',
        sellerGstin: '27AABCU9603R1ZM',
        blob: new ArrayBuffer(16),
        attachmentBytes: new ArrayBuffer(16),
        ocrText: 'Total Rs 89999 Invoice INV-777',
        safeComponent: 'CaptureVerifyScreen',
      },
      breadcrumbs: [
        { category: 'console', message: 'OCR text: LG OLED Croma +919876543210' },
        {
          category: 'fetch',
          message: 'POST https://xyz.supabase.co/storage/v1/object?token=abc',
          data: {
            url: 'https://xyz.supabase.co/storage/v1/object?token=abc',
            request_body: 'binary receipt image',
            status_code: 500,
          },
        },
      ],
    };

    // Dropped completely when opted out
    expect(scrubCrashEvent(noisyEvent, false)).toBeNull();

    const cleaned = scrubCrashEvent(noisyEvent, true);
    expect(cleaned).not.toBeNull();
    expect(cleaned!.user).toBeUndefined();
    expect(cleaned!.message).not.toContain('9876543210');
    expect(cleaned!.request?.headers).toBeUndefined();
    expect(cleaned!.request?.cookies).toBeUndefined();
    expect(cleaned!.request?.data).toBeUndefined();
    expect(cleaned!.request?.url).toBe('https://xyz.supabase.co/rest/v1/purchases');
    expect(cleaned!.exception?.values?.[0]?.value).not.toContain('27AABCU9603R1ZM');
    expect(cleaned!.exception?.values?.[0]?.value).not.toContain('ananya@example.com');
    expect(cleaned!.exception?.values?.[0]?.stacktrace?.frames?.[0]?.vars).toBeUndefined();
    expect(cleaned!.extra?.productName).toBe('[REDACTED]');
    expect(cleaned!.extra?.storeName).toBe('[REDACTED]');
    expect(cleaned!.extra?.sellerGstin).toBe('[REDACTED]');
    expect(cleaned!.extra?.blob).toBe('[REDACTED]');
    expect(cleaned!.extra?.attachmentBytes).toBe('[REDACTED_BINARY]');
    expect(cleaned!.extra?.ocrText).toBe('[REDACTED]');
    expect(cleaned!.extra?.safeComponent).toBe('CaptureVerifyScreen');

    // Console breadcrumbs are dropped; fetch breadcrumbs keep safe URL without query/body
    expect(cleaned!.breadcrumbs).toHaveLength(1);
    expect(cleaned!.breadcrumbs?.[0]?.data?.request_body).toBeUndefined();
    expect(cleaned!.breadcrumbs?.[0]?.data?.url).toBe(
      'https://xyz.supabase.co/storage/v1/object',
    );

    expect(scrubBreadcrumb({ category: 'console', message: 'secret' } as Breadcrumb, true)).toBeNull();
  });

  it('initializes @sentry/capacitor with sendDefaultPii: false on opt-in and closes on opt-out', async () => {
    const enabledStatus = await syncCrashReportingPreference({
      enabled: true,
      dsn: 'https://publickey@o12345.ingest.sentry.io/999',
    });

    expect(enabledStatus.active).toBe(true);
    expect(enabledStatus.reason).toBe('active');
    expect(sentryMocks.capInit).toHaveBeenCalledTimes(1);
    const [passedOptions, siblingInit] = sentryMocks.capInit.mock.calls[0];
    expect(passedOptions.sendDefaultPii).toBe(false);
    expect(passedOptions.enableAutoSessionTracking).toBe(false);
    expect(siblingInit).toBe(sentryMocks.reactInit);

    expect(captureHandledException(new Error('safe diagnostic error'), { screen: 'vault' })).toBe(
      true,
    );
    expect(sentryMocks.captureException).toHaveBeenCalledTimes(1);

    const disabledStatus = await syncCrashReportingPreference({
      enabled: false,
      dsn: 'https://publickey@o12345.ingest.sentry.io/999',
    });
    expect(disabledStatus.active).toBe(false);
    expect(sentryMocks.capClose).toHaveBeenCalledTimes(1);
  });

  it('lets the user opt in and opt out from SettingsBackupScreen and persists in Dexie', async () => {
    const initial = await getOrCreateBackupState(db);
    const onStateChanged = vi.fn();

    const { rerender } = render(
      <SettingsBackupScreen backupState={initial} onStateChanged={onStateChanged} />,
    );

    const toggle = screen.getByRole('switch', { name: /Enable anonymous crash reporting/i });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);

    await waitFor(async () => {
      const updated = await db.reminderBackupState.get('singleton');
      expect(updated?.crashReportingEnabled).toBe(true);
    });

    const updatedState = await getOrCreateBackupState(db);
    rerender(<SettingsBackupScreen backupState={updatedState} onStateChanged={onStateChanged} />);
    expect(
      screen
        .getByRole('switch', { name: /Enable anonymous crash reporting/i })
        .getAttribute('aria-checked'),
    ).toBe('true');

    fireEvent.click(screen.getByRole('switch', { name: /Enable anonymous crash reporting/i }));

    await waitFor(async () => {
      const reverted = await db.reminderBackupState.get('singleton');
      expect(reverted?.crashReportingEnabled).toBe(false);
    });
  });
});
