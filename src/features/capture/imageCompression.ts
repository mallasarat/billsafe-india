export interface PreparedAttachment {
  mimeType: string;
  fileName: string;
  byteSize: number;
  width?: number;
  height?: number;
  buffer: ArrayBuffer;
}

/**
 * Compresses images client-side (max 1600px, JPEG 0.82) to keep IndexedDB & Drive sync fast.
 * PDFs and small images are preserved cleanly without blocking offline usage.
 */
export async function prepareFileForVault(file: File): Promise<PreparedAttachment> {
  const mimeType = file.type || 'application/octet-stream';

  if (mimeType === 'application/pdf' || !mimeType.startsWith('image/')) {
    const buffer = await file.arrayBuffer();
    return {
      mimeType,
      fileName: file.name || 'document.pdf',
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
          return {
            mimeType: 'image/jpeg',
            fileName: file.name.replace(/\.[^.]+$/, '') + '.jpg',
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
  return {
    mimeType,
    fileName: file.name || 'image.jpg',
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
