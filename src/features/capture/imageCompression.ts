import type { AttachmentBlob } from '../../db/types';

export const DEFAULT_IMAGE_MAX_DIMENSION = 1600;
export const DEFAULT_IMAGE_QUALITY = 0.82;

export interface PreparedAttachment {
  mimeType: string;
  fileName: string;
  byteSize: number;
  width?: number;
  height?: number;
  buffer: ArrayBuffer;
  compressed?: boolean;
}

export interface ImageCompressorFn {
  (
    blob: Blob,
    maxDimension: number,
    quality: number,
  ): Promise<{ buffer: ArrayBuffer; mimeType: string; width?: number; height?: number } | null>;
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

async function compressWithBrowserCanvas(
  blob: Blob,
  maxDimension: number,
  quality: number,
): Promise<{ buffer: ArrayBuffer; mimeType: string; width: number; height: number } | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality),
    );
    if (!encoded) return null;

    const buffer = await encoded.arrayBuffer();
    return {
      buffer,
      mimeType: 'image/jpeg',
      width: targetW,
      height: targetH,
    };
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/**
 * Compresses images client-side (default max 1600px, JPEG 0.82) before saving to IndexedDB.
 * Keeps the original image only if `options.keepOriginal === true`.
 * PDFs and non-image files are preserved untouched.
 */
export async function prepareFileForVault(
  file: File,
  options?: {
    userName?: string;
    existingNames?: string[];
    keepOriginal?: boolean;
    maxDimension?: number;
    quality?: number;
    compressor?: ImageCompressorFn;
  },
): Promise<PreparedAttachment> {
  const mimeType = file.type || 'application/octet-stream';
  const applyNaming = (preparedName: string, preparedMime: string) =>
    options?.userName !== undefined || options?.existingNames !== undefined
      ? buildUserBillFileName(
          options.userName,
          preparedName,
          preparedMime,
          options.existingNames,
        )
      : preparedName;

  if (mimeType === 'application/pdf' || !mimeType.startsWith('image/') || options?.keepOriginal) {
    const buffer = await file.arrayBuffer();
    const rawName = file.name || (mimeType === 'application/pdf' ? 'document.pdf' : 'image.jpg');
    return {
      mimeType,
      fileName: applyNaming(rawName, mimeType),
      byteSize: buffer.byteLength,
      buffer,
      compressed: false,
    };
  }

  const maxDimension = options?.maxDimension ?? DEFAULT_IMAGE_MAX_DIMENSION;
  const quality = options?.quality ?? DEFAULT_IMAGE_QUALITY;
  const compressFn = options?.compressor ?? compressWithBrowserCanvas;

  const compressed = await compressFn(file, maxDimension, quality);
  if (compressed) {
    const originalBuffer = await file.arrayBuffer();
    const resized =
      compressed.width !== undefined &&
      compressed.height !== undefined &&
      Math.max(compressed.width, compressed.height) <= maxDimension;
    // Keep compressed copy whenever it shrinks byte size (or canvas resized a large photo)
    if (compressed.buffer.byteLength <= originalBuffer.byteLength || resized) {
      const jpgName = (file.name || 'image').replace(/\.[^.]+$/, '') + '.jpg';
      return {
        mimeType: compressed.mimeType,
        fileName: applyNaming(jpgName, compressed.mimeType),
        byteSize: compressed.buffer.byteLength,
        width: compressed.width,
        height: compressed.height,
        buffer: compressed.buffer,
        compressed: true,
      };
    }
    const rawName = file.name || 'image.jpg';
    return {
      mimeType,
      fileName: applyNaming(rawName, mimeType),
      byteSize: originalBuffer.byteLength,
      buffer: originalBuffer,
      compressed: false,
    };
  }

  const buffer = await file.arrayBuffer();
  const rawName = file.name || 'image.jpg';
  return {
    mimeType,
    fileName: applyNaming(rawName, mimeType),
    byteSize: buffer.byteLength,
    buffer,
    compressed: false,
  };
}

/**
 * Ensures image attachments are compressed client-side right before uploading to
 * Supabase Storage unless the user opted in to `keepOriginalImages`.
 */
export async function prepareAttachmentForUpload(
  att: Pick<AttachmentBlob, 'blob' | 'mimeType' | 'byteSize'>,
  options?: {
    keepOriginal?: boolean;
    maxDimension?: number;
    quality?: number;
    compressor?: ImageCompressorFn;
  },
): Promise<{
  bytes: Uint8Array;
  mimeType: string;
  byteSize: number;
  compressed: boolean;
}> {
  const originalBytes = new Uint8Array(att.blob);
  const mimeType = att.mimeType || 'application/octet-stream';

  if (
    options?.keepOriginal ||
    !mimeType.startsWith('image/') ||
    originalBytes.byteLength === 0
  ) {
    return {
      bytes: originalBytes,
      mimeType,
      byteSize: originalBytes.byteLength,
      compressed: false,
    };
  }

  const maxDimension = options?.maxDimension ?? DEFAULT_IMAGE_MAX_DIMENSION;
  const quality = options?.quality ?? DEFAULT_IMAGE_QUALITY;
  const compressFn = options?.compressor ?? compressWithBrowserCanvas;

  const sourceBlob = new Blob([originalBytes], { type: mimeType });
  const compressed = await compressFn(sourceBlob, maxDimension, quality);
  if (compressed && compressed.buffer.byteLength < originalBytes.byteLength) {
    const outBytes = new Uint8Array(compressed.buffer);
    return {
      bytes: outBytes,
      mimeType: compressed.mimeType,
      byteSize: outBytes.byteLength,
      compressed: true,
    };
  }

  return {
    bytes: originalBytes,
    mimeType,
    byteSize: originalBytes.byteLength,
    compressed: false,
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
