import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { copyImageToClipboard } from './clipboard';

describe('copyImageToClipboard', () => {
  const imageUrl = 'data:image/png;base64,AAAA';
  const write = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly data: Record<string, Promise<Blob>>) {}
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob(['png'], { type: 'image/png' }))),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    write.mockReset();
  });

  it('starts the write in the click and waits for the PNG and clipboard', async () => {
    const image = Promise.withResolvers<string>();
    const copied = Promise.withResolvers<void>();
    write.mockReturnValueOnce(copied.promise);
    const done = vi.fn();
    const result = copyImageToClipboard(image.promise).then(done);
    const started = write.mock.calls.length;

    image.resolve(imageUrl);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    const blob = await write.mock.calls[0][0][0].data['image/png'];
    const completedEarly = done.mock.calls.length;
    copied.resolve();
    await result;

    expect(started).toBe(1);
    expect(fetch).toHaveBeenCalledWith(imageUrl);
    expect(blob.type).toBe('image/png');
    expect(completedEarly).toBe(0);
    expect(done).toHaveBeenCalledOnce();
  });

  it('rejects a denied clipboard write without starting another copy', async () => {
    const denied = new DOMException('Denied', 'NotAllowedError');
    write.mockRejectedValueOnce(denied);

    await expect(copyImageToClipboard(imageUrl)).rejects.toBe(denied);
    expect(write).toHaveBeenCalledOnce();
  });

  it('rejects when the Clipboard API is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    await expect(copyImageToClipboard(imageUrl)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });

  it('does not copy an error response as an image', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('error', { status: 404 }));
    await expect(copyImageToClipboard(imageUrl)).rejects.toThrow();
  });

  it('propagates PNG conversion failure even when the clipboard ignores the promised data', async () => {
    const failed = new Error('Cannot read image');
    vi.mocked(fetch).mockRejectedValueOnce(failed);
    await expect(copyImageToClipboard(imageUrl)).rejects.toBe(failed);
  });
});
