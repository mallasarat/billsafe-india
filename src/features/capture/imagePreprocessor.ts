export type OcrDocumentMode = 'bill' | 'box_label';

export interface PreprocessedImageResult {
  image: Blob;
  preprocessed: boolean;
  width: number;
  height: number;
  scaleFactor: number;
  skewDegrees: number;
  invertedPolarity: boolean;
  durationMs: number;
}

const MIN_TARGET_LONG_EDGE = 2200; // ~300 DPI equivalent for Indian retail receipts & box stickers
const MAX_TARGET_LONG_EDGE = 3200; // Bound memory & latency on high-MP phone cameras
const MAX_UPSCALE_FACTOR = 2.5;

export function computeTargetDimensions(
  width: number,
  height: number,
): { targetWidth: number; targetHeight: number; scaleFactor: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const longEdge = Math.max(safeW, safeH);

  let scaleFactor = 1;
  if (longEdge < MIN_TARGET_LONG_EDGE) {
    scaleFactor = Math.min(MAX_UPSCALE_FACTOR, MIN_TARGET_LONG_EDGE / longEdge);
  } else if (longEdge > MAX_TARGET_LONG_EDGE) {
    scaleFactor = MAX_TARGET_LONG_EDGE / longEdge;
  }

  return {
    targetWidth: Math.max(1, Math.round(safeW * scaleFactor)),
    targetHeight: Math.max(1, Math.round(safeH * scaleFactor)),
    scaleFactor: Number(scaleFactor.toFixed(2)),
  };
}

/**
 * Converts RGBA ImageData buffer into Rec.709 luminance grayscale.
 */
export function rgbaToGrayscale(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const len = width * height;
  const gray = new Uint8ClampedArray(len);
  for (let i = 0; i < len; i += 1) {
    const p = i * 4;
    gray[i] = Math.round(0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]);
  }
  return gray;
}

function median5(a: number, b: number, c: number, d: number, e: number): number {
  const arr = [a, b, c, d, e];
  arr.sort((x, y) => x - y);
  return arr[2];
}

/**
 * Fast 5-point cross median despeckling: removes camera ISO grain and thermal paper
 * salt-and-pepper noise without softening thin glyph strokes.
 */
export function denoiseGrayscale3x3(
  gray: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  if (width < 3 || height < 3) return new Uint8ClampedArray(gray);
  const out = new Uint8ClampedArray(gray);
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const idx = row + x;
      out[idx] = median5(
        gray[idx],
        gray[idx - 1],
        gray[idx + 1],
        gray[idx - width],
        gray[idx + width],
      );
    }
  }
  return out;
}

/**
 * Estimates skew angle (-8° to +8°) by maximizing horizontal dark-ink projection variance.
 * Runs on a downsampled proxy for sub-15ms execution in mobile WebViews.
 */
export function estimateSkewAngleDegrees(
  gray: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  if (width < 40 || height < 40) return 0;

  const sampleMax = 240;
  const step = Math.max(1, Math.floor(Math.max(width, height) / sampleMax));
  const sw = Math.max(16, Math.floor(width / step));
  const sh = Math.max(16, Math.floor(height / step));

  let sum = 0;
  const sample = new Uint8Array(sw * sh);
  for (let sy = 0; sy < sh; sy += 1) {
    const srcRow = sy * step * width;
    for (let sx = 0; sx < sw; sx += 1) {
      const val = gray[srcRow + sx * step];
      sample[sy * sw + sx] = val;
      sum += val;
    }
  }
  const thresh = Math.max(20, sum / sample.length - 12);
  const inkPoints: Array<{ x: number; y: number }> = [];
  const cx = sw / 2;
  const cy = sh / 2;
  for (let sy = 0; sy < sh; sy += 1) {
    for (let sx = 0; sx < sw; sx += 1) {
      if (sample[sy * sw + sx] < thresh) {
        inkPoints.push({ x: sx - cx, y: sy - cy });
      }
    }
  }
  if (inkPoints.length < 30 || inkPoints.length > sample.length * 0.75) return 0;

  const scoreAngle = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    const bins = new Int32Array(sh);
    for (let i = 0; i < inkPoints.length; i += 1) {
      const ry = Math.round(inkPoints[i].x * sinA + inkPoints[i].y * cosA + cy);
      if (ry >= 0 && ry < sh) {
        bins[ry] += 1;
      }
    }
    let variance = 0;
    for (let b = 0; b < sh; b += 1) {
      variance += bins[b] * bins[b];
    }
    return variance;
  };

  let bestDeg = 0;
  let bestScore = scoreAngle(0);

  // Coarse search: -8°..+8° step 1°
  for (let deg = -8; deg <= 8; deg += 1) {
    if (deg === 0) continue;
    const s = scoreAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestDeg = deg;
    }
  }

  // Fine search: ±0.75° step 0.25°
  const coarseCenter = bestDeg;
  for (let deg = coarseCenter - 0.75; deg <= coarseCenter + 0.75; deg += 0.25) {
    const s = scoreAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestDeg = deg;
    }
  }

  return Math.abs(bestDeg) >= 0.5 ? Number(bestDeg.toFixed(2)) : 0;
}

/**
 * Bradley-Roth integral-image adaptive thresholding with a flat-region contrast guard
 * and automatic inverted-polarity detection (white-on-black labels/dark screenshots).
 */
export function adaptiveBinarizeIntegral(
  gray: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { windowRadius?: number; sensitivity?: number; minLocalDelta?: number },
): { binary: Uint8ClampedArray; invertedPolarity: boolean } {
  const len = width * height;
  const binary = new Uint8ClampedArray(len);
  if (len === 0) return { binary, invertedPolarity: false };

  // Build 1-padded 2D summed-area table using Float64Array to avoid 32-bit overflow
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 1; y <= height; y += 1) {
    let rowSum = 0;
    const srcOffset = (y - 1) * width;
    const dstOffset = y * stride;
    const prevOffset = (y - 1) * stride;
    for (let x = 1; x <= width; x += 1) {
      rowSum += gray[srcOffset + x - 1];
      integral[dstOffset + x] = integral[prevOffset + x] + rowSum;
    }
  }

  const defaultRadius = Math.min(36, Math.max(12, Math.round(Math.min(width, height) * 0.022)));
  const radius = options?.windowRadius ?? defaultRadius;
  const sensitivity = options?.sensitivity ?? 0.12;
  const minLocalDelta = options?.minLocalDelta ?? 8;

  let darkPixels = 0;
  for (let y = 0; y < height; y += 1) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(height - 1, y + radius);
    const topOffset = y1 * stride;
    const bottomOffset = (y2 + 1) * stride;
    const rowOffset = y * width;

    for (let x = 0; x < width; x += 1) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(width - 1, x + radius);
      const count = (x2 - x1 + 1) * (y2 - y1 + 1);
      const sum =
        integral[bottomOffset + x2 + 1] -
        integral[topOffset + x2 + 1] -
        integral[bottomOffset + x1] +
        integral[topOffset + x1];
      const localMean = sum / count;
      const val = gray[rowOffset + x];
      const isInk = val < localMean * (1 - sensitivity) && localMean - val >= minLocalDelta;
      if (isInk) {
        binary[rowOffset + x] = 0;
        darkPixels += 1;
      } else {
        binary[rowOffset + x] = 255;
      }
    }
  }

  // Flip polarity if dark pixels dominate (e.g., white text on dark appliance rating plates)
  const darkRatio = darkPixels / len;
  let invertedPolarity = false;
  if (darkRatio > 0.65) {
    invertedPolarity = true;
    for (let i = 0; i < len; i += 1) {
      binary[i] = binary[i] === 0 ? 255 : 0;
    }
  }

  return { binary, invertedPolarity };
}

function grayscaleToRgba(gray: Uint8ClampedArray, rgbaOut: Uint8ClampedArray): void {
  for (let i = 0; i < gray.length; i += 1) {
    const v = gray[i];
    const p = i * 4;
    rgbaOut[p] = v;
    rgbaOut[p + 1] = v;
    rgbaOut[p + 2] = v;
    rgbaOut[p + 3] = 255;
  }
}

/**
 * Full client-side image preprocessing pipeline tailored for Indian invoices & box labels:
 * 1. EXIF-aware decode & DPI upscaling (>= 2200px long edge)
 * 2. Luminance grayscale conversion
 * 3. 3x3 cross-median despeckling
 * 4. Horizontal-projection deskewing
 * 5. Integral-image adaptive binarization (plus dark-label polarity inversion)
 * Falls back transparently to the raw Blob in headless/non-canvas test environments.
 */
export async function preprocessImageForOcr(
  file: Blob,
  options?: { mode?: OcrDocumentMode },
): Promise<PreprocessedImageResult> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const mode = options?.mode ?? 'bill';

  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return {
      image: file,
      preprocessed: false,
      width: 0,
      height: 0,
      scaleFactor: 1,
      skewDegrees: 0,
      invertedPolarity: false,
      durationMs: 0,
    };
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const { targetWidth, targetHeight, scaleFactor } = computeTargetDimensions(
      bitmap.width,
      bitmap.height,
    );

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return {
        image: file,
        preprocessed: false,
        width: bitmap.width,
        height: bitmap.height,
        scaleFactor: 1,
        skewDegrees: 0,
        invertedPolarity: false,
        durationMs: 0,
      };
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
    bitmap.close();
    bitmap = null;

    const imgData = ctx.getImageData(0, 0, targetWidth, targetHeight);
    const gray = rgbaToGrayscale(imgData.data, targetWidth, targetHeight);
    const denoised = denoiseGrayscale3x3(gray, targetWidth, targetHeight);
    const skewDegrees = estimateSkewAngleDegrees(denoised, targetWidth, targetHeight);

    let activeGray = denoised;
    let activeW = targetWidth;
    let activeH = targetHeight;

    // Rotate canvas back by -skewDegrees if skew is significant
    if (skewDegrees !== 0) {
      grayscaleToRgba(denoised, imgData.data);
      ctx.putImageData(imgData, 0, 0);

      const rotatedCanvas = document.createElement('canvas');
      rotatedCanvas.width = targetWidth;
      rotatedCanvas.height = targetHeight;
      const rCtx = rotatedCanvas.getContext('2d', { willReadFrequently: true });
      if (rCtx) {
        rCtx.fillStyle = '#FFFFFF';
        rCtx.fillRect(0, 0, targetWidth, targetHeight);
        rCtx.translate(targetWidth / 2, targetHeight / 2);
        rCtx.rotate((-skewDegrees * Math.PI) / 180);
        rCtx.drawImage(canvas, -targetWidth / 2, -targetHeight / 2);
        const rData = rCtx.getImageData(0, 0, targetWidth, targetHeight);
        activeGray = rgbaToGrayscale(rData.data, targetWidth, targetHeight);
        activeW = targetWidth;
        activeH = targetHeight;
        canvas.width = activeW;
        canvas.height = activeH;
      }
    }

    // Box stickers often have harsher lighting/gloss gradients -> slightly stronger sensitivity
    const { binary, invertedPolarity } = adaptiveBinarizeIntegral(activeGray, activeW, activeH, {
      sensitivity: mode === 'box_label' ? 0.14 : 0.11,
      minLocalDelta: mode === 'box_label' ? 9 : 7,
    });

    const finalData = ctx.createImageData(activeW, activeH);
    grayscaleToRgba(binary, finalData.data);
    ctx.putImageData(finalData, 0, 0);

    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png'),
    );

    return {
      image: pngBlob ?? file,
      preprocessed: Boolean(pngBlob),
      width: activeW,
      height: activeH,
      scaleFactor,
      skewDegrees,
      invertedPolarity,
      durationMs: Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
      ),
    };
  } catch {
    return {
      image: file,
      preprocessed: false,
      width: 0,
      height: 0,
      scaleFactor: 1,
      skewDegrees: 0,
      invertedPolarity: false,
      durationMs: Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
      ),
    };
  } finally {
    bitmap?.close();
  }
}
