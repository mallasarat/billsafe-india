import { describe, expect, it } from 'vitest';
import {
  adaptiveBinarizeIntegral,
  computeTargetDimensions,
  denoiseGrayscale3x3,
  estimateSkewAngleDegrees,
  measureGrayscaleContrast,
  normalizeIlluminationGrayscale,
  rgbaToGrayscale,
  stretchContrastGrayscale,
} from '../src/features/capture/imagePreprocessor';

describe('OCR Image Preprocessing Pipeline', () => {
  it('upscales low-res receipts to 300+ DPI target dimensions and caps ultra-high MP images', () => {
    const lowRes = computeTargetDimensions(900, 1200);
    expect(lowRes.targetHeight).toBeGreaterThanOrEqual(2200);
    expect(lowRes.scaleFactor).toBeGreaterThan(1.5);

    const highRes = computeTargetDimensions(4000, 6000);
    expect(highRes.targetHeight).toBe(3200);
    expect(highRes.scaleFactor).toBeLessThan(1);
  });

  it('converts RGBA to Rec.709 grayscale and removes isolated salt-and-pepper noise', () => {
    const w = 5;
    const h = 5;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 240;
      rgba[i * 4 + 1] = 240;
      rgba[i * 4 + 2] = 240;
      rgba[i * 4 + 3] = 255;
    }
    // Single isolated black noise pixel in center (2,2)
    const center = (2 * w + 2) * 4;
    rgba[center] = 0;
    rgba[center + 1] = 0;
    rgba[center + 2] = 0;

    const gray = rgbaToGrayscale(rgba, w, h);
    expect(gray[2 * w + 2]).toBe(0);

    const denoised = denoiseGrayscale3x3(gray, w, h);
    expect(denoised[2 * w + 2]).toBe(240);
  });

  it('enhances faded thermal receipt contrast and flattens uneven shadows before binarization', () => {
    const w = 90;
    const h = 44;
    const faded = new Uint8ClampedArray(w * h);

    // Faded thermal ink: bright side bg=210, shadowed side bg=135, faded gray ink only -22 below bg
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const bg = x < w / 2 ? 210 : 135;
        const isText = y >= 16 && y <= 22 && x >= 10 && x <= 80 && x % 4 < 2;
        faded[y * w + x] = isText ? bg - 22 : bg;
      }
    }

    const contrast = measureGrayscaleContrast(faded);
    expect(contrast.isLowContrast).toBe(true);

    const { normalized, applied: illumApplied } = normalizeIlluminationGrayscale(faded, w, h, 14);
    expect(illumApplied).toBe(true);

    const { stretched, applied: stretchApplied } = stretchContrastGrayscale(normalized, {
      lowPercentile: 0.02,
      highPercentile: 0.95,
      gamma: 1.25,
    });
    expect(stretchApplied).toBe(true);
    // Paper stretches near 255, faded thermal ink stretches well below paper brightness
    expect(stretched[5 * w + 10]).toBeGreaterThan(220);
    expect(stretched[19 * w + 12]).toBeLessThan(140);
    expect(stretched[19 * w + 68]).toBeLessThan(140);

    const { binary, invertedPolarity } = adaptiveBinarizeIntegral(stretched, w, h, {
      windowRadius: 10,
      sensitivity: 0.1,
      minLocalDelta: 6,
    });

    expect(invertedPolarity).toBe(false);
    expect(binary[19 * w + 12]).toBe(0);
    expect(binary[19 * w + 68]).toBe(0);
    expect(binary[5 * w + 68]).toBe(255);
  });

  it('skips contrast stretching on blank flat receipts and skips illumination whitening on dark plates', () => {
    const blank = new Uint8ClampedArray(400).fill(210);
    const stretchRes = stretchContrastGrayscale(blank);
    expect(stretchRes.applied).toBe(false);

    const darkPlate = new Uint8ClampedArray(30 * 30).fill(35);
    const illumRes = normalizeIlluminationGrayscale(darkPlate, 30, 30);
    expect(illumRes.applied).toBe(false);
  });

  it('detects skew angle from tilted horizontal text rows up to ±12°', () => {
    const w = 160;
    const h = 120;
    const img = new Uint8ClampedArray(w * h).fill(245);

    // Draw 4 parallel text-like bands tilted by +10 degrees
    const rad = (10 * Math.PI) / 180;
    const slope = Math.tan(rad);
    for (const baseY of [30, 50, 70, 90]) {
      for (let x = 25; x < 135; x += 1) {
        const y = Math.round(baseY + (x - w / 2) * slope);
        if (y >= 1 && y < h - 1) {
          img[y * w + x] = 20;
          img[(y + 1) * w + x] = 20;
        }
      }
    }

    const estimated = estimateSkewAngleDegrees(img, w, h);
    expect(Math.abs(estimated)).toBeGreaterThanOrEqual(8);
    expect(Math.abs(estimated)).toBeLessThanOrEqual(12);
  });
});
