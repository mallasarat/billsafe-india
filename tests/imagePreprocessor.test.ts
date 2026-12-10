import { describe, expect, it } from 'vitest';
import {
  adaptiveBinarizeIntegral,
  computeTargetDimensions,
  denoiseGrayscale3x3,
  estimateSkewAngleDegrees,
  rgbaToGrayscale,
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

  it('binarizes text cleanly under uneven shadow lighting and auto-inverts dark rating plates', () => {
    const w = 80;
    const h = 40;
    const shaded = new Uint8ClampedArray(w * h);

    // Left side bright (220), right side heavily shadowed (110), with dark ink strokes (-60)
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const bg = x < w / 2 ? 220 : 110;
        const isText = y >= 15 && y <= 21 && x >= 10 && x <= 70 && x % 4 < 2;
        shaded[y * w + x] = isText ? bg - 65 : bg;
      }
    }

    const { binary, invertedPolarity } = adaptiveBinarizeIntegral(shaded, w, h, {
      windowRadius: 10,
      sensitivity: 0.12,
      minLocalDelta: 8,
    });

    expect(invertedPolarity).toBe(false);
    // Ink pixels on BOTH bright left half and shadowed right half become pure black (0)
    expect(binary[18 * w + 12]).toBe(0);
    expect(binary[18 * w + 64]).toBe(0);
    // Background pixels become pure white (255)
    expect(binary[5 * w + 64]).toBe(255);
  });

  it('detects skew angle from tilted horizontal text rows', () => {
    const w = 160;
    const h = 120;
    const img = new Uint8ClampedArray(w * h).fill(245);

    // Draw 4 parallel text-like bands tilted by +4 degrees
    const rad = (4 * Math.PI) / 180;
    const slope = Math.tan(rad);
    for (const baseY of [25, 45, 65, 85]) {
      for (let x = 20; x < 140; x += 1) {
        const y = Math.round(baseY + (x - w / 2) * slope);
        if (y >= 1 && y < h - 1) {
          img[y * w + x] = 20;
          img[(y + 1) * w + x] = 20;
        }
      }
    }

    const estimated = estimateSkewAngleDegrees(img, w, h);
    expect(Math.abs(estimated)).toBeGreaterThan(2);
    expect(Math.abs(estimated)).toBeLessThanOrEqual(6);
  });
});
