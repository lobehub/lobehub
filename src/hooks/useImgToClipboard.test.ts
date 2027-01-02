// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useImgToClipboard } from './useImgToClipboard';
import { getImageUrl } from './useScreenshot';

const { error, success } = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@lobehub/ui', () => ({ toast: { error, success } }));
vi.mock('i18next', () => ({ t: (key: string, { ns }: { ns: string }) => `${ns}:${key}` }));
vi.mock('./useScreenshot', () => ({ getImageUrl: vi.fn(), ImageType: { PNG: 'png' } }));

class Item {
  constructor(readonly data: Record<string, Promise<Blob>>) {}
}

describe('useImgToClipboard', () => {
  const write = vi.fn<(items: Item[]) => Promise<void>>();
  const png = new Blob(['png'], { type: 'image/png' });
  const dataUrl = 'data:image/png;base64,cG5n';
  const denied = new DOMException('Denied', 'NotAllowedError');

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('ClipboardItem', Item);
    vi.stubGlobal('navigator', { clipboard: { write } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => png }));
    vi.mocked(getImageUrl).mockResolvedValue(dataUrl);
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
    expect(write.mock.contexts[0]).toBe(navigator.clipboard);
    const image = write.mock.calls[0][0][0].data['image/png'];
    capture.resolve(dataUrl);
    await expect(image).resolves.toBe(png);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(dataUrl);
    await act(() => hook.current.onCopy());
    expect(write).toHaveBeenCalledTimes(1);
    expect(hook.current.loading).toBe(true);
    expect(success).not.toHaveBeenCalled();

    result.resolve();
    await act(() => done);
    expect(hook.current.loading).toBe(false);
    expect(success).toHaveBeenCalledExactlyOnceWith('common:copySuccess');
    expect(error).not.toHaveBeenCalled();

    await act(() => hook.current.onCopy());
    expect(write).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['permission denial', () => write.mockRejectedValueOnce(denied)],
    ['a failed capture', () => vi.mocked(getImageUrl).mockRejectedValueOnce(new Error('Encoding'))],
  ])('reports %s and allows a retry', async (_, fail) => {
    fail();
    const { result } = renderHook(() => useImgToClipboard());
    await act(() => result.current.onCopy());
    expect(error).toHaveBeenCalledExactlyOnceWith('common:copyFail');
    expect(success).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);

    await act(() => result.current.onCopy());
    expect(getImageUrl).toHaveBeenLastCalledWith({ id: '#preview', imageType: 'png' });
    expect(write).toHaveBeenCalledTimes(2);
    expect(success).toHaveBeenCalledExactlyOnceWith('common:copySuccess');
  });

  it.each([
    [
      'throws',
      () => {
        throw denied;
      },
    ],
    ['rejects', () => Promise.reject(denied)],
  ])('reports a write that %s once, even if the capture fails later', async (_, deny) => {
    const capture = Promise.withResolvers<string>();
    vi.mocked(getImageUrl).mockReturnValueOnce(capture.promise);
    write.mockImplementationOnce(deny);
    const { result } = renderHook(() => useImgToClipboard());
    await act(() => result.current.onCopy());
    expect(result.current.loading).toBe(false);
    await act(async () => capture.reject(new Error('Capture failed')));
    expect(error).toHaveBeenCalledExactlyOnceWith('common:copyFail');
    expect(success).not.toHaveBeenCalled();
  });

  it('does not capture or claim success when the clipboard is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    const { result } = renderHook(() => useImgToClipboard());
    await act(() => result.current.onCopy());
    expect(getImageUrl).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith('common:copyFail');
    expect(success).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });
});
