export interface PreparedAttachment {
  mimeType: string;
  fileName: string;
  byteSize: number;
  width?: number;
  height?: number;
  buffer: ArrayBuffer;
}

function resolveFileExtension(fileName: string, mimeType: string): string {
  const mimeLower = (mimeType || '').toLowerCase();
  if (mimeLower === 'application/pdf') return '.pdf';
  if (mimeLower === 'image/png') return '.png';
  if (mimeLower === 'image/webp') return '.webp';
  if (mimeLower === 'image/jpeg' || mimeLower === 'image/jpg') return '.jpg';
  const match = /\.([a-z0-9]{2,5})$/i.exec(fileName.trim());
  return match ? `.${match[1].toLowerCase()}` : '.bin';
}

export function buildUserBillFileName(
  userName: string | undefined,
  originalFileName: string,
  mimeType: string,
  existingNames: string[] = [],
): string {
  const sanitizedUser = (userName || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 28)
    .trim();
  const baseName = `${sanitizedUser || 'User'} bill`;
  const ext = resolveFileExtension(originalFileName, mimeType);
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()).filter(Boolean));

  let candidate = `${baseName}${ext}`;
  let suffix = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${baseName} ${suffix}${ext}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * Compresses images client-side (max 1600px, JPEG 0.82) to keep IndexedDB & Drive sync fast.
 * PDFs and small images are preserved cleanly without blocking offline usage.
 */
export async function prepareFileForVault(
  file: File,
  options?: { userName?: string; existingNames?: string[] },
): Promise<PreparedAttachment> {
  const mimeType = file.type || 'application/octet-stream';
  const applyNaming = (preparedName: string, preparedMime: string) =>
    options
      ? buildUserBillFileName(
          options.userName,
          preparedName,
          preparedMime,
          options.existingNames,
        )
      : preparedName;

  if (mimeType === 'application/pdf' || !mimeType.startsWith('image/')) {
    const buffer = await file.arrayBuffer();
    const rawName = file.name || 'document.pdf';
    return {
      mimeType,
      fileName: applyNaming(rawName, mimeType),
      byteSize: buffer.byteLength,
      buffer,
    };
  }

  // Browser canvas image compression
  if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
    try {
      const bitmap = await createImageBitmap(file);
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const targetW = Math.max(1, Math.round(bitmap.width * scale));
      const targetH = Math.max(1, Math.round(bitmap.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, targetW, targetH);
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', 0.82),
        );
        bitmap.close();
        if (blob) {
          const buffer = await blob.arrayBuffer();
          const jpgName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
          return {
            mimeType: 'image/jpeg',
            fileName: applyNaming(jpgName, 'image/jpeg'),
            byteSize: buffer.byteLength,
            width: targetW,
            height: targetH,
            buffer,
          };
        }
      }
      bitmap.close();
    } catch {
      // Fallback to raw buffer if canvas compression fails
    }
  }

  const buffer = await file.arrayBuffer();
  const rawName = file.name || 'image.jpg';
  return {
    mimeType,
    fileName: applyNaming(rawName, mimeType),
    byteSize: buffer.byteLength,
    buffer,
  };
}

export interface SharedTargetPayload {
  title: string;
  text: string;
  url: string;
  files: File[];
}

const SHARE_CACHE_NAME = 'billsafe-share-target-v1';

/**
 * Pulls files deposited by the Service Worker Web Share Target handler (/share-target).
 */
export async function consumeWebShareTargetPayload(): Promise<SharedTargetPayload | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(SHARE_CACHE_NAME);
    const metaResp = await cache.match('/__shared-meta');
    if (!metaResp) return null;

    const meta = (await metaResp.json()) as {
      title?: string;
      text?: string;
      url?: string;
      files?: Array<{ cacheKey: string; name: string; type: string }>;
    };

    const files: File[] = [];
    for (const f of meta.files || []) {
      const resp = await cache.match(f.cacheKey);
      if (resp) {
        const blob = await resp.blob();
        files.push(new File([blob], f.name, { type: f.type || blob.type }));
      }
    }

    // Clear consumed share cache
    const keys = await cache.keys();
    await Promise.all(keys.map((k) => cache.delete(k)));

    return {
      title: meta.title || '',
      text: meta.text || '',
      url: meta.url || '',
      files,
    };
  } catch {
    return null;
  }
}
