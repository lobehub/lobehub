// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getImageUrl, ImageType, useScreenshot } from './useScreenshot';

const { toBlob } = vi.hoisted(() => ({ toBlob: vi.fn() }));

vi.mock('@zumer/snapdom', () => ({ snapdom: { toBlob } }));
vi.mock('@lobechat/business-const', () => ({ BRANDING_NAME: 'LobeHub' }));

beforeEach(() => {
  document.body.innerHTML = '<div id="preview"><img src="data:image/png;base64,aaa"/></div>';
});

afterEach(() => {
  vi.restoreAllMocks();
  toBlob.mockReset();
  document.body.replaceChildren();
});

describe('getImageUrl', () => {
  it.each([
    [ImageType.PNG, 'image/png'],
    [ImageType.SVG, 'image/svg+xml'],
  ] as const)(
    'captures %s without placeholders or a third-party proxy',
    async (imageType, type) => {
      toBlob.mockResolvedValue(
        new Blob([imageType === ImageType.SVG ? '<svg/>' : 'png'], { type }),
      );

      const url = await getImageUrl({ imageType, width: 640 });

      const options = toBlob.mock.calls[0][1];
      expect(options).toMatchObject({ placeholders: false, scale: 2, type: imageType, width: 640 });
      expect(options).not.toHaveProperty('useProxy');
      expect(document.querySelectorAll('#preview')).toHaveLength(1);
      expect(url.startsWith('data:' + type + ';base64,')).toBe(true);
      if (imageType === ImageType.SVG) expect(atob(url.split(',')[1])).toBe('<svg/>');
    },
  );

  it('keeps the live preview in place when capturing at its own width', async () => {
    const preview = document.querySelector('#preview');
    toBlob.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));

    await getImageUrl({ imageType: ImageType.PNG });

    expect(toBlob.mock.calls[0][0]).toBe(preview);
    expect(document.querySelector('#preview')).toBe(preview);
  });

  it('removes only the temporary width clone if capture fails', async () => {
    const preview = document.querySelector('#preview');
    toBlob.mockRejectedValue(new Error('Capture failed'));

    await expect(getImageUrl({ imageType: ImageType.JPG, width: 640 })).rejects.toThrow(
      'Capture failed',
    );

    expect(document.querySelectorAll('#preview')).toHaveLength(1);
    expect(document.querySelector('#preview')).toBe(preview);
  });
});

describe('useScreenshot', () => {
  it.each([
    [ImageType.JPG, 'jpeg', 'image/jpeg', '.jpg'],
    [ImageType.PNG, 'png', 'image/png', '.png'],
    [ImageType.SVG, 'svg', 'image/svg+xml', '.svg'],
    [ImageType.WEBP, 'webp', 'image/webp', '.webp'],
    [ImageType.WEBP, 'webp', 'image/png', '.png'],
  ] as const)('downloads %s using %s, saving %s as %s', async (imageType, type, mime, suffix) => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    toBlob.mockResolvedValue(new Blob(['image'], { type: mime }));
    const { result, rerender } = renderHook(
      (width: number) => useScreenshot({ imageType, width }),
      { initialProps: 640 },
    );
    rerender(440);

    await act(() => result.current.onDownload());

    expect(toBlob.mock.calls[0][1]).toMatchObject({ type, width: 440 });
    expect(click).toHaveBeenCalledOnce();
    expect(click.mock.instances[0]).toMatchObject({
      download: expect.stringMatching(new RegExp('\\' + suffix + '$')),
      href: expect.stringContaining('data:' + mime + ';base64,'),
    });
    expect(result.current.loading).toBe(false);
  });
});
