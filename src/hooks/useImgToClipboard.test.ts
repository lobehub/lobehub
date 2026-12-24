// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useImgToClipboard } from './useImgToClipboard';
import { getImageUrl } from './useScreenshot';

const { error, success } = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@lobehub/ui', () => ({ toast: { error, success } }));
vi.mock('i18next', () => ({ t: (key: string) => key }));
vi.mock('./useScreenshot', () => ({ getImageUrl: vi.fn(), ImageType: { PNG: 'png' } }));

class Item {
  constructor(readonly data: Record<string, Promise<Blob>>) {}
}

describe('useImgToClipboard', () => {
  const write = vi.fn<(items: Item[]) => Promise<void>>();
  const png = new Blob(['png'], { type: 'image/png' });

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('ClipboardItem', Item);
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => png, ok: true }));
    vi.mocked(getImageUrl).mockResolvedValue('data:image/png;base64,cG5n');
    write.mockResolvedValue();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it('starts one write in the click and waits for the clipboard, even after capture', async () => {
    const capture = Promise.withResolvers<string>();
    const result = Promise.withResolvers<void>();
    vi.mocked(getImageUrl).mockReturnValueOnce(capture.promise);
    write.mockReturnValueOnce(result.promise);
    const { result: hook } = renderHook(() => useImgToClipboard({ id: '#message', width: 640 }));

    let done!: Promise<void>;
    act(() => {
      done = hook.current.onCopy();
      void hook.current.onCopy();
      expect(write).toHaveBeenCalledTimes(1);
    });
    expect(getImageUrl).toHaveBeenCalledExactlyOnceWith({
      id: '#message',
      imageType: 'png',
      width: 640,
    });
    const image = write.mock.calls[0][0][0].data['image/png'];
    capture.resolve('data:image/png;base64,cG5n');
    await expect(image).resolves.toBe(png);
    expect(hook.current.loading).toBe(true);
    expect(success).not.toHaveBeenCalled();

    result.resolve();
    await act(() => done);
    expect(hook.current.loading).toBe(false);
    expect(success).toHaveBeenCalledExactlyOnceWith('copySuccess');
    expect(error).not.toHaveBeenCalled();
  });

  it('reports permission denial and allows a retry', async () => {
    write.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
    const { result } = renderHook(() => useImgToClipboard());
    await act(() => result.current.onCopy());
    expect(error).toHaveBeenCalledExactlyOnceWith('copyFail');
    expect(success).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);

    await act(() => result.current.onCopy());
    expect(write).toHaveBeenCalledTimes(2);
    expect(success).toHaveBeenCalledExactlyOnceWith('copySuccess');
  });

  it('handles a failed capture even if the clipboard does not consume the image', async () => {
    vi.mocked(getImageUrl).mockRejectedValueOnce(new Error('Encoding failed'));
    const { result } = renderHook(() => useImgToClipboard());
    await act(() => result.current.onCopy());
    expect(error).toHaveBeenCalledExactlyOnceWith('copyFail');
    expect(success).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });

  it('handles a synchronous write error followed by a late capture rejection', async () => {
    const capture = Promise.withResolvers<string>();
    vi.mocked(getImageUrl).mockReturnValueOnce(capture.promise);
    write.mockImplementationOnce(() => {
      throw new Error('Write unavailable');
    });
    const { result } = renderHook(() => useImgToClipboard());
    await act(() => result.current.onCopy());
    capture.reject(new Error('Capture failed'));
    expect(error).toHaveBeenCalledExactlyOnceWith('copyFail');
    expect(success).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });

  it('does not capture or claim success when the clipboard is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    const { result } = renderHook(() => useImgToClipboard());
    await act(() => result.current.onCopy());
    expect(getImageUrl).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith('copyFail');
    expect(success).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });
});
