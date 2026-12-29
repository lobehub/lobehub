import { describe, expect, it, vi } from 'vitest';

import { withCapturedImages } from './captureImages';

const run = (command: string, artifacts: unknown = [webp('/runs/a.webp')]) => {
  const state = { argv: ['invoke', command], exitCode: 0, output: { artifacts } };
  return { content: JSON.stringify(state), state, success: true };
};
const webp = (file_path: string) => ({ content_type: 'image/webp', file_path });
const image = { fileId: 'file-1', mediaType: 'image/webp', url: 'https://app/f/file-1' };

describe('withCapturedImages', () => {
  it.each(['display.capture', 'display.captureRegion', 'window.capture', 'screen.captureRegion'])(
    'attaches the picture %s took',
    async (command) => {
      const readCapture = vi.fn().mockResolvedValue({ image });
      const result = run(command);

      const output = await withCapturedImages(result, readCapture);

      expect(readCapture.mock.calls).toEqual([['/runs/a.webp']]);
      expect(output.state).toEqual({ ...result.state, images: [image] });
      // The coordinates in the result still have to reach the model.
      expect(output.content.startsWith(result.content)).toBe(true);
      expect(output.content).toContain('is attached to this result');
    },
  );

  it.each(['window.findText', 'display.clickText', 'overlay.captureFrame', '--help'])(
    'leaves the evidence screenshot of %s as a path',
    async (command) => {
      const readCapture = vi.fn();
      const result = run(command);

      expect(await withCapturedImages(result, readCapture)).toBe(result);
      expect(readCapture).not.toHaveBeenCalled();
    },
  );

  it('keeps the result of a failed capture, and of one that left no image', async () => {
    const readCapture = vi.fn();
    const failed = { ...run('display.capture'), success: false };
    const dryRun = run('display.capture', undefined);
    dryRun.state.output = null as never;
    const other = run('display.capture', [{ content_type: 'text/plain', file_path: '/a' }, null]);

    for (const result of [failed, dryRun, other])
      expect(await withCapturedImages(result, readCapture)).toBe(result);
    expect(readCapture).not.toHaveBeenCalled();
  });

  it('says why the picture is missing when it cannot be opened', async () => {
    const result = run('window.capture');

    const refused = await withCapturedImages(result, async () => ({ reason: 'storage is full' }));
    const threw = await withCapturedImages(result, async () => {
      throw new Error('device went offline');
    });

    expect(refused).toMatchObject({ state: result.state, success: true });
    expect(refused.content).toContain('is not attached: storage is full');
    expect(threw.content).toContain('is not attached: device went offline');
  });
});
