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

  it('does not wait forever for an upload', async () => {
    vi.useFakeTimers();
    const attached = attachCapturedImages(capture(), () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await attached).toMatchObject({ exitCode: 0, imageError: 'the image upload timed out' });
  });
});
