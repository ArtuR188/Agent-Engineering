import { describe, expect, it } from 'vitest';
import {
  ALLOWED,
  MAX_BYTES,
  estimateBase64Bytes,
  validateFileMeta,
} from './limits';
import { audioTokens, imageTokens, pdfTokens } from './predict';

describe('multimodal limits and token predictors', () => {
  it('computes documented token predictions for PDF, images, and audio', () => {
    expect(pdfTokens(3)).toBe(774);
    expect(imageTokens(320, 200)).toBe(258);
    expect(imageTokens(1600, 1200)).toBe(1548);
    expect(audioTokens(60)).toBe(1920);
  });

  it('rejects unsupported MIME types before model invocation', () => {
    expect(ALLOWED.has('image/tiff')).toBe(false);
    const res = validateFileMeta('image/tiff', 1024);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('mediaType');
  });

  it('rejects files over MAX_BYTES accounting for base64 inflation below 4.5 MB Hobby limit', () => {
    expect(estimateBase64Bytes(MAX_BYTES)).toBeLessThan(4_500_000);
    const res = validateFileMeta('application/pdf', 5_100_000);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('size');
  });

  it('accepts supported image and PDF files under client limit', () => {
    expect(validateFileMeta('image/png', 100_000)).toEqual({ ok: true });
    expect(validateFileMeta('application/pdf', 500_000)).toEqual({ ok: true });
  });
});
