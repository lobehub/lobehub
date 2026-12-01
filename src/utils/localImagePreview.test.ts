import { describe, expect, it } from 'vitest';

import {
  forgetLocalImagePreview,
  getLocalImagePreview,
  rememberLocalImagePreview,
} from './localImagePreview';

describe('localImagePreview', () => {
  it('returns the local copy remembered for an uploaded file', () => {
    rememberLocalImagePreview('file-1', 'blob:a');

    expect(getLocalImagePreview('file-1')).toBe('blob:a');
    expect(getLocalImagePreview('file-2')).toBeUndefined();
  });

  it('forgets a preview only when it is still the one remembered', () => {
    rememberLocalImagePreview('file-3', 'blob:sent');

    forgetLocalImagePreview('file-3', 'blob:other');
    expect(getLocalImagePreview('file-3')).toBe('blob:sent');

    forgetLocalImagePreview('file-3', 'blob:sent');
    expect(getLocalImagePreview('file-3')).toBeUndefined();
  });
});
