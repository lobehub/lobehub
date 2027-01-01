import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CAPTURE_MAX_EDGE,
  CAPTURE_MAX_PIXELS,
  CAPTURE_WEBP_QUALITY,
  createSharpCaptureEncoder,
  fitCaptureSize,
  prepareCaptureForUpload,
  readImageSize,
} from './computerUseImage';

// 37×21 pictures in each header layout.
const WEBP_LOSSY =
  'UklGRkQAAABXRUJQVlA4IDgAAAAwAwCdASolABUAPtFmrFCoJaQipWgBABoJZwB2AABX74bgAP7hw3/+rsT4UIJ/8NqrKjRViyQAAA==';
const WEBP_LOSSLESS = 'UklGRh4AAABXRUJQVlA4TBEAAAAvJAAFAAdQs86Uuf+BiOh/AAA=';
const WEBP_EXTENDED =
  'UklGRlgAAABXRUJQVlA4WAoAAAAQAAAAJAAAFAAAQUxQSAoAAAABB1DAiAhERP8DVlA4ICgAAADwAgCdASolABUAPtFmrVEoJaQipWgBABoJaQAAKUNt8AD+82IAAAAA';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAACUAAAAVCAIAAABOhrD5AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAMElEQVR4nGMwTjtDT8Qwal/aaHgaj6aXM6P5wXi0fDkzWn6mjdYPZ0br27Qh0p4AAOwXO8o422DsAAAAAElFTkSuQmCC';

/** A lossless WebP header claiming `width`×`height`, padded to `bytes`. */
const losslessHeader = (width: number, height: number, bytes = 64) => {
  const buffer = Buffer.alloc(bytes);
  buffer.write('RIFF', 0, 'latin1');
  buffer.write('WEBPVP8L', 8, 'latin1');
  buffer[20] = 0x2f;
  buffer.writeUInt32LE(((height - 1) << 14) | (width - 1), 21);
  return buffer;
};

describe('readImageSize', () => {
  it.each([
    ['lossy WebP', WEBP_LOSSY],
    ['lossless WebP', WEBP_LOSSLESS],
    ['extended WebP', WEBP_EXTENDED],
    ['PNG', PNG],
  ])('reads the size of a %s', (_, base64) => {
    expect(readImageSize(Buffer.from(base64, 'base64'))).toEqual({ height: 21, width: 37 });
  });

  it('gives up on anything else', () => {
    expect(readImageSize(Buffer.from('GIF89a plus some padding bytes here'))).toBeUndefined();
    expect(readImageSize(Buffer.alloc(4))).toBeUndefined();
  });
});

describe('fitCaptureSize', () => {
  it('keeps a picture that already fits', () => {
    expect(fitCaptureSize({ height: 800, width: 1280 })).toEqual({ height: 800, width: 1280 });
  });

  it.each([
    [{ height: 1692, width: 3008 }],
    [{ height: 3384, width: 6016 }],
    [{ height: 1154, width: 1854 }],
    [{ height: 3000, width: 1000 }],
  ])('brings %o within the edge and pixel budget, aspect kept', (size) => {
    const fitted = fitCaptureSize(size);
    expect(Math.max(fitted.width, fitted.height)).toBeLessThanOrEqual(CAPTURE_MAX_EDGE);
    expect(fitted.width * fitted.height).toBeLessThanOrEqual(CAPTURE_MAX_PIXELS);
    expect(fitted.width / fitted.height).toBeCloseTo(size.width / size.height, 1);
  });
});

describe('prepareCaptureForUpload', () => {
  let dir: string;
  let source: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'capture-test-'));
    source = path.join(dir, 'shot.webp');
    await writeFile(source, losslessHeader(3008, 1692, 4096));
  });

  afterEach(async () => {
    await rm(dir, { force: true, recursive: true });
  });

  it('uploads a smaller lossy copy and leaves the original alone', async () => {
    const encode = vi.fn().mockResolvedValue(Buffer.alloc(100, 1));

    const prepared = await prepareCaptureForUpload(source, encode);

    expect(encode).toHaveBeenCalledWith(source, { height: 804, width: 1429 });
    expect(prepared.size).toEqual({ height: 804, width: 1429 });
    expect(prepared.filePath).not.toBe(source);
    expect(path.basename(prepared.filePath)).toBe('shot.webp');
    expect((await readFile(prepared.filePath)).length).toBe(100);
    expect((await readFile(source)).length).toBe(4096);

    await prepared.cleanup();
    expect(existsSync(prepared.filePath)).toBe(false);
    expect(existsSync(source)).toBe(true);
  });

  it.each([
    ['there is no encoder', undefined],
    ['encoding fails', vi.fn().mockRejectedValue(new Error('no codec'))],
    ['the copy would be larger', vi.fn().mockResolvedValue(Buffer.alloc(8192))],
  ])('uploads the original, with its size, when %s', async (_, encode) => {
    const prepared = await prepareCaptureForUpload(source, encode);
    expect(prepared).toMatchObject({ filePath: source, size: { height: 1692, width: 3008 } });
  });

  it('uploads a file it cannot read as it is', async () => {
    const missing = path.join(dir, 'missing.webp');
    expect(await prepareCaptureForUpload(missing, vi.fn())).toMatchObject({ filePath: missing });
  });
});

describe('createSharpCaptureEncoder', () => {
  it('resizes to the exact size and writes lossy WebP', async () => {
    const toBuffer = vi.fn().mockResolvedValue(Buffer.from('out'));
    const webp = vi.fn(() => ({ toBuffer }));
    const resize = vi.fn(() => ({ webp }));
    const sharp = vi.fn(() => ({ resize }));

    const output = await createSharpCaptureEncoder(async () => sharp)('/a.webp', {
      height: 2,
      width: 3,
    });

    expect(output).toEqual(Buffer.from('out'));
    expect(sharp).toHaveBeenCalledWith('/a.webp');
    expect(resize).toHaveBeenCalledWith(3, 2, { fit: 'fill' });
    expect(webp).toHaveBeenCalledWith({ quality: CAPTURE_WEBP_QUALITY });
  });

  it('fails, so the original is uploaded, when the device has no sharp', async () => {
    await expect(
      createSharpCaptureEncoder(async () => undefined)('/a.webp', { height: 2, width: 3 }),
    ).rejects.toThrow('no image encoder');
  });
});
