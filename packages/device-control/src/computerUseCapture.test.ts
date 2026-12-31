import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { toAuvToolOutput } from './computerUse';
import { attachCapturedImages } from './computerUseCapture';

const capture = (command = 'display.capture', exitCode = 0) => ({
  argv: ['invoke', command],
  exitCode,
  output: {
    artifacts: [
      { content_type: 'image/webp', file_path: '/runs/a.webp' },
      { content_type: 'application/json', file_path: '/runs/a.json' },
    ],
  },
});
const uploaded = {
  content: '[Image: a.webp]',
  fileType: 'image/webp',
  imageFileId: 'file-1',
  imageUrl: 'https://app/f/file-1',
};

describe('attachCapturedImages', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['display.capture', 'display.captureRegion', 'window.capture', 'screen.captureRegion'])(
    'puts the uploaded image of %s on the state, not in the text',
    async (command) => {
      const result = capture(command);
      const readImage = vi.fn().mockResolvedValue(uploaded);

      const output = toAuvToolOutput(await attachCapturedImages(result, readImage));

      expect(readImage.mock.calls).toEqual([['/runs/a.webp']]);
      expect(output.state).toEqual({
        ...result,
        images: [{ fileId: 'file-1', mediaType: 'image/webp', url: 'https://app/f/file-1' }],
      });
      expect(output.content).toContain(JSON.stringify(result));
      expect(output.content).toContain('is attached to this result');
      expect(output.content).not.toContain('https://');
      expect(output.success).toBe(true);
    },
  );

  it('leaves other commands and failed captures alone', async () => {
    const readImage = vi.fn();
    for (const result of [capture('window.findText'), capture('display.capture', 1)])
      expect(await attachCapturedImages(result, readImage)).toBe(result);
    expect(readImage).not.toHaveBeenCalled();
  });

  it.each([
    ['the read says why', () => Promise.resolve({ content: 'storage is full' }), 'storage is full'],
    ['the read throws', () => Promise.reject(new Error('offline')), 'offline'],
  ])('keeps the capture when %s', async (_, readImage, reason) => {
    const output = toAuvToolOutput(await attachCapturedImages(capture(), readImage));

    expect(output).toMatchObject({ state: { imageError: reason }, success: true });
    expect(output.content).toContain(`The captured image is not attached: ${reason}`);
  });

  describe('with a picture on disk', () => {
    let dir: string;

    afterEach(async () => {
      await rm(dir, { force: true, recursive: true });
    });

    /** A display capture of a 3008×1692 pt screen at (0, 1692), stored as a lossless WebP header. */
    const diskCapture = async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'capture-attach-'));
      const filePath = path.join(dir, 'shot.webp');
      const header = Buffer.alloc(4096);
      header.write('RIFF', 0, 'latin1');
      header.write('WEBPVP8L', 8, 'latin1');
      header[20] = 0x2f;
      header.writeUInt32LE(((1692 - 1) << 14) | (3008 - 1), 21);
      await writeFile(filePath, header);
      return {
        argv: ['invoke', 'display.capture'],
        exitCode: 0,
        output: {
          artifacts: [
            {
              attributes: {
                'capture.bounds.height': 1692,
                'capture.bounds.width': 3008,
                'capture.bounds.x': 0,
                'capture.bounds.y': 1692,
              },
              content_type: 'image/webp',
              file_path: filePath,
            },
          ],
        },
        source: filePath,
      };
    };

    it('uploads the shrunk copy and says how its pixels map to the screen', async () => {
      const { source, ...result } = await diskCapture();
      const readImage = vi.fn().mockResolvedValue(uploaded);
      const encode = vi.fn().mockResolvedValue(Buffer.alloc(100));

      const output = toAuvToolOutput(await attachCapturedImages(result, readImage, { encode }));

      const [[uploadedPath]] = readImage.mock.calls;
      expect(uploadedPath).not.toBe(source);
      expect(output.state.images).toEqual([
        {
          fileId: 'file-1',
          height: 804,
          mediaType: 'image/webp',
          toScreen: { scaleX: 2.105, scaleY: 2.1045, x: 0, y: 1692 },
          url: 'https://app/f/file-1',
          width: 1429,
        },
      ]);
      expect(output.content).toContain('The attached image is 1429×804 px');
      expect(output.content).toContain('(0 + ix × 2.105, 1692 + iy × 2.1045)');
      expect(output.content).toContain('--relative-to screen');
    });

    it('maps the original when it cannot be shrunk', async () => {
      const { source, ...result } = await diskCapture();
      const readImage = vi.fn().mockResolvedValue(uploaded);

      const { images } = await attachCapturedImages(result, readImage);

      expect(readImage).toHaveBeenCalledWith(source);
      expect(images?.[0]).toMatchObject({
        height: 1692,
        toScreen: { scaleX: 1, scaleY: 1, x: 0, y: 1692 },
        width: 3008,
      });
    });
  });

  it('does not wait forever for an upload', async () => {
    vi.useFakeTimers();
    const attached = attachCapturedImages(capture(), () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await attached).toMatchObject({ exitCode: 0, imageError: 'the image upload timed out' });
  });
});
