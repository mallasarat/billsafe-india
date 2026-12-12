import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

interface BillSafeNativeBridge {
  scheduleCalendarEvent?: (title: string, description: string, dateIso: string) => boolean;
  sendFeedbackGmail?: (toEmail: string, subject: string, body: string) => boolean;
  openBatteryOptimizationSettings?: () => boolean;
}

export interface NativeFileExportAdapter {
  isNative: () => boolean;
  writeFile: typeof Filesystem.writeFile;
  share: typeof Share.share;
}

const defaultNativeFileAdapter: NativeFileExportAdapter = {
  isNative: () => Capacitor.isNativePlatform(),
  writeFile: (options) => Filesystem.writeFile(options),
  share: (options) => Share.share(options),
};

let activeNativeFileAdapter: NativeFileExportAdapter = defaultNativeFileAdapter;

export function setNativeFileExportAdapterForTests(
  adapter: NativeFileExportAdapter | null,
): void {
  activeNativeFileAdapter = adapter ?? defaultNativeFileAdapter;
}

function getNativeBridge(): BillSafeNativeBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { BillSafeNative?: BillSafeNativeBridge }).BillSafeNative;
}

export function sanitizeExportFileName(rawName: string): string {
  const base = rawName.split(/[/\\]/).pop() ?? '';
  const cleaned = base.trim().replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'billsafe-export';
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function triggerWebBlobDownload(
  data: Uint8Array | string,
  fileName: string,
  mimeType: string,
): void {
  let blobPart: BlobPart;
  if (typeof data === 'string') {
    blobPart = data;
  } else {
    const ab = new ArrayBuffer(data.byteLength);
    new Uint8Array(ab).set(data);
    blobPart = ab;
  }
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function saveViaCapacitorPlugins(
  data: Uint8Array | string,
  fileName: string,
): Promise<boolean> {
  const safeName = sanitizeExportFileName(fileName);
  const encoded = typeof data === 'string' ? data : uint8ToBase64(data);
  const encoding = typeof data === 'string' ? Encoding.UTF8 : undefined;

  try {
    await activeNativeFileAdapter.writeFile({
      path: `billsafe-exports/${safeName}`,
      data: encoded,
      directory: Directory.Documents,
      encoding,
      recursive: true,
    });
    return true;
  } catch {
    // Fallback to Cache + native Share sheet when scoped storage restricts Documents
    try {
      const cached = await activeNativeFileAdapter.writeFile({
        path: `exports/${safeName}`,
        data: encoded,
        directory: Directory.Cache,
        encoding,
        recursive: true,
      });
      await activeNativeFileAdapter.share({
        title: safeName,
        files: [cached.uri],
        dialogTitle: `Save ${safeName}`,
      });
      return true;
    } catch {
      return false;
    }
  }
}

export function triggerBlobDownload(
  data: Uint8Array | string,
  fileName: string,
  mimeType: string,
): void {
  if (activeNativeFileAdapter.isNative()) {
    void saveViaCapacitorPlugins(data, fileName).then((saved) => {
      if (!saved && typeof document !== 'undefined') {
        triggerWebBlobDownload(data, fileName, mimeType);
      }
    });
    return;
  }

  triggerWebBlobDownload(data, fileName, mimeType);
}

export async function shareOrDownloadBytes(options: {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  title: string;
  text?: string;
}): Promise<'shared' | 'downloaded'> {
  if (activeNativeFileAdapter.isNative()) {
    const safeName = sanitizeExportFileName(options.fileName);
    try {
      const written = await activeNativeFileAdapter.writeFile({
        path: `exports/${safeName}`,
        data: uint8ToBase64(options.bytes),
        directory: Directory.Cache,
        recursive: true,
      });
      await activeNativeFileAdapter.share({
        title: options.title,
        text: options.text,
        files: [written.uri],
        dialogTitle: options.title,
      });
      return 'shared';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/cancel/i.test(msg)) {
        return 'shared';
      }
      // Fall through to web share / download on unexpected plugin failure
    }
  }

  const ab = new ArrayBuffer(options.bytes.byteLength);
  new Uint8Array(ab).set(options.bytes);
  const file = new File([ab], options.fileName, { type: options.mimeType });
  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };

  if (typeof nav.share === 'function' && typeof nav.canShare === 'function') {
    try {
      if (nav.canShare({ files: [file] })) {
        await nav.share({
          title: options.title,
          text: options.text,
          files: [file],
        });
        return 'shared';
      }
    } catch {
      // Fallback to download if user cancels share sheet or share fails
    }
  }

  triggerWebBlobDownload(options.bytes, options.fileName, options.mimeType);
  return 'downloaded';
}

export interface CalendarScheduleRequest {
  title: string;
  description: string;
  dueDateIso: string;
  icsFallbackContent: string;
}

export function scheduleToDeviceCalendar(request: CalendarScheduleRequest): 'native' | 'web' | 'ics' {
  const nativeBridge = getNativeBridge();
  if (nativeBridge?.scheduleCalendarEvent) {
    if (
      nativeBridge.scheduleCalendarEvent(
        request.title,
        request.description,
        request.dueDateIso,
      )
    ) {
      return 'native';
    }
  }

  if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && navigator.onLine) {
    const compactDate = request.dueDateIso.replace(/-/g, '');
    const gcalUrl =
      `https://calendar.google.com/calendar/render?action=TEMPLATE` +
      `&text=${encodeURIComponent(request.title)}` +
      `&dates=${compactDate}/${compactDate}` +
      `&details=${encodeURIComponent(request.description)}`;
    const win = window.open(gcalUrl, '_blank', 'noopener,noreferrer');
    if (win) return 'web';
  }

  triggerBlobDownload(request.icsFallbackContent, 'billsafe-deadlines.ics', 'text/calendar');
  return 'ics';
}

export interface GmailFeedbackRequest {
  toEmail: string;
  subject: string;
  body: string;
}

export function buildGmailComposeUrl(request: GmailFeedbackRequest): string {
  return (
    `https://mail.google.com/mail/?view=cm&fs=1` +
    `&to=${encodeURIComponent(request.toEmail)}` +
    `&su=${encodeURIComponent(request.subject)}` +
    `&body=${encodeURIComponent(request.body)}`
  );
}

export function sendFeedbackViaGmail(request: GmailFeedbackRequest): 'native' | 'web' | 'mailto' {
  const nativeBridge = getNativeBridge();
  if (nativeBridge?.sendFeedbackGmail) {
    if (nativeBridge.sendFeedbackGmail(request.toEmail, request.subject, request.body)) {
      return 'native';
    }
  }

  if (typeof window !== 'undefined') {
    const gmailUrl = buildGmailComposeUrl(request);
    const win = window.open(gmailUrl, '_blank', 'noopener,noreferrer');
    if (win) return 'web';

    const mailtoUrl =
      `mailto:${encodeURIComponent(request.toEmail)}` +
      `?subject=${encodeURIComponent(request.subject)}` +
      `&body=${encodeURIComponent(request.body)}`;
    const a = document.createElement('a');
    a.href = mailtoUrl;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  return 'mailto';
}

export function openBatteryOptimizationSettings(): boolean {
  const nativeBridge = getNativeBridge();
  if (nativeBridge?.openBatteryOptimizationSettings) {
    return nativeBridge.openBatteryOptimizationSettings();
  }
  return false;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand('copy');
      ta.remove();
      return copied;
    } catch {
      return false;
    }
  }
  return false;
}
