import { describe, expect, it } from 'vitest';

import { shouldShowPendingUploadStatus } from './pendingUploadStatus';

const images = [{ id: 'image' }];
const base = { kind: 'attachments', progress: 50, status: 'uploading' } as const;

describe('shouldShowPendingUploadStatus', () => {
  it('is hidden while only images upload', () => {
    const items = { image: { progress: 50, status: 'uploading' } } as const;
    expect(shouldShowPendingUploadStatus({ ...base, items }, images)).toBe(false);
  });

  it('shows for an uploading attachment that is not an image', () => {
    const items = {
      document: { progress: 50, status: 'uploading' },
      image: { progress: 100, status: 'done' },
    } as const;
    expect(shouldShowPendingUploadStatus({ ...base, items }, images)).toBe(true);
  });

  it('shows retry and discard when an image upload failed', () => {
    const items = { image: { progress: 0, status: 'failed' } } as const;
    expect(shouldShowPendingUploadStatus({ ...base, items, status: 'failed' }, images)).toBe(true);
  });

  it('is hidden for voice messages', () => {
    expect(shouldShowPendingUploadStatus({ progress: 50, status: 'failed' }, [])).toBe(false);
  });
});
