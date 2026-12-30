import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetImageDownloadCache } from './imageDownload';
import { useImageSource } from './useImageSource';

beforeEach(() => {
  resetImageDownloadCache();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:downloaded');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useImageSource', () => {
  it('loads a small image as a plain <img>, without fetching it', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    const { result } = renderHook(() =>
      useImageSource({ height: 64, url: 'https://cdn.test/a.png', width: 64 }),
    );

    expect(result.current).toEqual({
      progress: undefined,
      src: 'https://cdn.test/a.png',
      tracking: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('measures a large image and shows it from the downloaded copy', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(new Uint8Array(10), { headers: { 'content-length': '10' } }),
        ),
    );

    const { result } = renderHook(() =>
      useImageSource({ height: 2000, url: 'https://cdn.test/big.png', width: 2000 }),
    );

    expect(result.current).toMatchObject({ progress: 0, src: undefined, tracking: true });
    await waitFor(() => expect(result.current.src).toBe('blob:downloaded'));
    expect(result.current.progress).toBeUndefined();
  });

  it('falls back to the URL itself when the download fails, so <img> reports the error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 403 })));

    const { result } = renderHook(() =>
      useImageSource({ height: 2000, url: 'https://cdn.test/expired.png', width: 2000 }),
    );

    await waitFor(() => expect(result.current.src).toBe('https://cdn.test/expired.png'));
  });
});
