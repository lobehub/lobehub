import { describe, expect, it } from 'vitest';

import { getImageOverlay } from './overlay';

describe('getImageOverlay', () => {
  it('paints the placeholder and an emptying ring while a remote image downloads', () => {
    expect(getImageOverlay({ downloadProgress: 30, hasPlaceholder: true, loaded: false })).toEqual({
      failed: false,
      ringPercent: 70,
      showPlaceholder: true,
      visible: true,
    });
  });

  it('shows only the placeholder when the download cannot be measured', () => {
    expect(getImageOverlay({ hasPlaceholder: true, loaded: false })).toEqual({
      failed: false,
      ringPercent: undefined,
      showPlaceholder: true,
      visible: true,
    });
  });

  it('fades everything out once the image has loaded', () => {
    expect(getImageOverlay({ downloadProgress: 100, hasPlaceholder: true, loaded: true })).toEqual({
      failed: false,
      showPlaceholder: false,
      visible: false,
    });
  });

  it('keeps a filling upload ring over a loaded local preview until the upload ends', () => {
    expect(getImageOverlay({ hasPlaceholder: false, loaded: true, uploadProgress: 40 })).toEqual({
      failed: false,
      ringPercent: 40,
      showPlaceholder: false,
      visible: true,
    });
    expect(
      getImageOverlay({ hasPlaceholder: false, loaded: true, uploadProgress: 100 }).visible,
    ).toBe(false);
  });

  it('marks a failed upload', () => {
    expect(
      getImageOverlay({
        hasPlaceholder: false,
        loaded: true,
        uploadFailed: true,
        uploadProgress: 40,
      }),
    ).toEqual({ failed: true, showPlaceholder: false, visible: true });
  });
});
