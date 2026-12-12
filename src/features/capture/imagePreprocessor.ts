export type OcrDocumentMode = 'bill' | 'thermal' | 'box_label';

export interface PreprocessedImageResult {
  image: Blob;
  preprocessed: boolean;
  width: number;
  height: number;
  scaleFactor: number;
  skewDegrees: number;
  invertedPolarity: boolean;
  contrastStretched?: boolean;
  illuminationNormalized?: boolean;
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
 * Measures grayscale dynamic range using a 256-bin histogram so faded thermal
 * receipts can be detected without amplifying completely flat/blank regions.
 */
export function measureGrayscaleContrast(gray: Uint8ClampedArray): {
  p02: number;
  p50: number;
  p98: number;
  span: number;
  isLowContrast: boolean;
} {
  const len = gray.length;
  if (len === 0) {
    return { p02: 0, p50: 0, p98: 0, span: 0, isLowContrast: false };
  }
  const hist = new Uint32Array(256);
  for (let i = 0; i < len; i += 1) {
    hist[gray[i]] += 1;
  }

  const target02 = Math.max(0, Math.floor(len * 0.02));
  const target50 = Math.floor(len * 0.5);
  const target98 = Math.min(len - 1, Math.floor(len * 0.98));

  let cumulative = 0;
  let p02 = 0;
  let p50 = 0;
  let p98 = 255;
  let found02 = false;
  let found50 = false;

  for (let v = 0; v < 256; v += 1) {
    cumulative += hist[v];
    if (!found02 && cumulative > target02) {
      p02 = v;
      found02 = true;
    }
    if (!found50 && cumulative > target50) {
      p50 = v;
      found50 = true;
    }
    if (cumulative > target98) {
      p98 = v;
      break;
    }
  }

  const span = Math.max(0, p98 - p02);
  return {
    p02,
    p50,
    p98,
    span,
    isLowContrast: span >= 8 && span < 125,
  };
}

/**
 * Flattens uneven phone-camera shadows and thermal-paper illumination gradients
 * by dividing out a wide local background estimate when paper is light (p50 >= 95).
 * Preserves dark metallic appliance rating plates (p50 < 95) for polarity inversion.
 */
export function normalizeIlluminationGrayscale(
  gray: Uint8ClampedArray,
  width: number,
  height: number,
  windowRadius?: number,
): { normalized: Uint8ClampedArray; applied: boolean } {
  const len = width * height;
  if (len === 0 || width < 8 || height < 8) {
    return { normalized: new Uint8ClampedArray(gray), applied: false };
  }

  const stats = measureGrayscaleContrast(gray);
  if (stats.p50 < 95) {
    return { normalized: new Uint8ClampedArray(gray), applied: false };
  }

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

  const radius =
    windowRadius ?? Math.min(72, Math.max(16, Math.round(Math.min(width, height) * 0.06)));
  const out = new Uint8ClampedArray(len);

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
      const localMean =
        (integral[bottomOffset + x2 + 1] -
          integral[topOffset + x2 + 1] -
          integral[bottomOffset + x1] +
          integral[topOffset + x1]) /
        count;
      const bg = Math.max(32, gray[rowOffset + x], localMean);
      const scaled = Math.round((gray[rowOffset + x] / bg) * 225);
      out[rowOffset + x] = scaled > 255 ? 255 : scaled < 0 ? 0 : scaled;
    }
  }

  return { normalized: out, applied: true };
}

/**
 * Percentile contrast stretching with optional midtone gamma boost tailored for
 * faded thermal paper ink (e.g. faint gray strokes 145-175 on 200+ off-white paper).
 */
export function stretchContrastGrayscale(
  gray: Uint8ClampedArray,
  options?: { lowPercentile?: number; highPercentile?: number; gamma?: number },
): { stretched: Uint8ClampedArray; applied: boolean; pLow: number; pHigh: number } {
  const len = gray.length;
  if (len === 0) {
    return { stretched: new Uint8ClampedArray(0), applied: false, pLow: 0, pHigh: 0 };
  }

  const lowPct = options?.lowPercentile ?? 0.015;
  const highPct = options?.highPercentile ?? 0.97;
  const gamma = options?.gamma ?? 1.2;

  const hist = new Uint32Array(256);
  for (let i = 0; i < len; i += 1) {
    hist[gray[i]] += 1;
  }

  const lowTarget = Math.max(0, Math.floor(len * lowPct));
  const highTarget = Math.min(len - 1, Math.floor(len * highPct));
  let cum = 0;
  let pLow = 0;
  let pHigh = 255;
  let gotLow = false;

  for (let v = 0; v < 256; v += 1) {
    cum += hist[v];
    if (!gotLow && cum > lowTarget) {
      pLow = v;
      gotLow = true;
    }
    if (cum > highTarget) {
      pHigh = v;
      break;
    }
  }

  const span = pHigh - pLow;
  if (span < 10) {
    return { stretched: new Uint8ClampedArray(gray), applied: false, pLow, pHigh };
  }

  // Build 256-entry LUT so stretching full-res images runs in ~1ms
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v += 1) {
    if (v <= pLow) {
      lut[v] = 0;
    } else if (v >= pHigh) {
      lut[v] = 255;
    } else {
      const t = (v - pLow) / span;
      const adjusted = gamma === 1 ? t : Math.pow(t, gamma);
      lut[v] = Math.min(255, Math.max(0, Math.round(adjusted * 255)));
    }
  }

  const stretched = new Uint8ClampedArray(len);
  for (let i = 0; i < len; i += 1) {
    stretched[i] = lut[gray[i]];
  }

  return { stretched, applied: true, pLow, pHigh };
}

/**
 * Estimates skew angle (-12° to +12°) by maximizing horizontal dark-ink projection variance.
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
  const thresh = Math.max(20, sum / sample.length - 10);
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

  // Coarse search: -12°..+12° step 1°
  for (let deg = -12; deg <= 12; deg += 1) {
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
 * Full client-side image preprocessing pipeline tailored for Indian invoices,
 * faded thermal POS rolls, and box labels:
 * 1. EXIF-aware decode & DPI upscaling (>= 2200px long edge)
 * 2. Luminance grayscale conversion
 * 3. 3x3 cross-median despeckling
 * 4. Illumination shadow normalization & thermal contrast stretching
 * 5. Horizontal-projection deskewing (-12° to +12°)
 * 6. Integral-image adaptive binarization (plus dark-label polarity inversion)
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
      contrastStretched: false,
      illuminationNormalized: false,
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
        contrastStretched: false,
        illuminationNormalized: false,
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

    const contrastStats = measureGrayscaleContrast(denoised);
    const isThermalLike = mode === 'thermal' || (mode === 'bill' && contrastStats.isLowContrast);

    const { normalized: illumGray, applied: illuminationNormalized } =
      mode === 'box_label'
        ? { normalized: denoised, applied: false }
        : normalizeIlluminationGrayscale(denoised, targetWidth, targetHeight);

    const { stretched: enhancedGray, applied: contrastStretched } = stretchContrastGrayscale(
      illumGray,
      {
        lowPercentile: isThermalLike ? 0.02 : 0.01,
        highPercentile: isThermalLike ? 0.95 : 0.98,
        gamma: isThermalLike ? 1.28 : 1.08,
      },
    );

    const skewDegrees = estimateSkewAngleDegrees(enhancedGray, targetWidth, targetHeight);

    let activeGray = enhancedGray;
    let activeW = targetWidth;
    let activeH = targetHeight;

    // Rotate canvas back by -skewDegrees if skew is significant
    if (skewDegrees !== 0) {
      grayscaleToRgba(enhancedGray, imgData.data);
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

    // Box stickers have dark/gloss gradients -> stronger sensitivity; thermal receipts benefit from lower delta threshold
    const { binary, invertedPolarity } = adaptiveBinarizeIntegral(activeGray, activeW, activeH, {
      sensitivity: mode === 'box_label' ? 0.14 : isThermalLike ? 0.095 : 0.11,
      minLocalDelta: mode === 'box_label' ? 9 : isThermalLike ? 6 : 7,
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
      contrastStretched,
      illuminationNormalized,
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
      contrastStretched: false,
      illuminationNormalized: false,
      durationMs: Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
      ),
    };
  } finally {
    bitmap?.close();
  }
}
