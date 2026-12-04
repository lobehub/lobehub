import { describe, expect, it } from 'vitest';

import { getPendingUploadIndicator } from './pendingUploadStatus';

const images = [{ id: 'image' }];
const base = { kind: 'attachments', progress: 50, status: 'uploading' } as const;

describe('getPendingUploadIndicator', () => {
  it('leaves upload progress and failure to the images that show them', () => {
    const uploading = { image: { progress: 50, status: 'uploading' } } as const;
    const failed = { image: { progress: 0, status: 'failed' } } as const;

    expect(getPendingUploadIndicator({ ...base, items: uploading }, images)).toBeUndefined();
    expect(
      getPendingUploadIndicator({ ...base, items: failed, status: 'failed' }, images),
    ).toBeUndefined();
  });

  it('marks an uploading attachment that is not an image', () => {
    const items = {
      document: { progress: 50, status: 'uploading' },
      image: { progress: 100, status: 'done' },
    } as const;
    expect(getPendingUploadIndicator({ ...base, items }, images)).toBe('uploading');
  });

  it('marks a failed send, which no image shows', () => {
    const items = { image: { progress: 100, status: 'done' } } as const;
    expect(
      getPendingUploadIndicator({ ...base, error: 'send', items, status: 'failed' }, images),
    ).toBe('failed');
  });

  it('marks nothing while the uploaded message is being sent', () => {
    expect(getPendingUploadIndicator({ ...base, status: 'sending' }, images)).toBeUndefined();
  });
});
