interface BillSafeNativeBridge {
  shareFile?: (
    base64Data: string,
    fileName: string,
    mimeType: string,
    title: string,
    text: string,
  ) => boolean;
  saveFile?: (base64Data: string, fileName: string, mimeType: string) => boolean;
  scheduleCalendarEvent?: (title: string, description: string, dateIso: string) => boolean;
  sendFeedbackGmail?: (toEmail: string, subject: string, body: string) => boolean;
}

function getNativeBridge(): BillSafeNativeBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { BillSafeNative?: BillSafeNativeBridge }).BillSafeNative;
}

function dataToUint8Array(data: Uint8Array | string): Uint8Array {
  if (typeof data !== 'string') return data;
  return new TextEncoder().encode(data);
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

export function triggerBlobDownload(data: Uint8Array | string, fileName: string, mimeType: string): void {
  const nativeBridge = getNativeBridge();
  if (nativeBridge?.saveFile) {
    const bytes = dataToUint8Array(data);
    if (nativeBridge.saveFile(uint8ToBase64(bytes), fileName, mimeType)) {
      return;
    }
  }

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

export async function shareOrDownloadBytes(options: {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  title: string;
  text?: string;
}): Promise<'shared' | 'downloaded'> {
  const nativeBridge = getNativeBridge();
  if (nativeBridge?.shareFile) {
    const ok = nativeBridge.shareFile(
      uint8ToBase64(options.bytes),
      options.fileName,
      options.mimeType,
      options.title,
      options.text || '',
    );
    if (ok) return 'shared';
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

  triggerBlobDownload(options.bytes, options.fileName, options.mimeType);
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
