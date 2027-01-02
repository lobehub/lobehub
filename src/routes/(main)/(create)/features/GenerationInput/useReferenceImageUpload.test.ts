import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useReferenceImageUpload } from './useReferenceImageUpload';

const { error, upload } = vi.hoisted(() => ({ error: vi.fn(), upload: vi.fn() }));
vi.mock('@lobehub/ui', () => ({ toast: { error } }));
vi.mock('@/store/file', () => ({ useFileStore: () => upload }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values: object) => ({ key, ...values }) }),
}));

const MB = 1024 * 1024;
const image = (name: string, size: number) =>
  new File([new Uint8Array(size)], name, { type: 'image/png' });

const setup = (maxFileSize?: number) => {
  const set = vi.fn();
  const onLimitExceeded = vi.fn();
  const { result } = renderHook(() =>
    useReferenceImageUpload({
      addUploadingPreviews: vi.fn(),
      canCreate: true,
      maxFileSize,
      onLimitExceeded,
      removeUploadingPreviews: vi.fn(),
      slots: [{ capacity: 1, getCurrentValues: () => [], set, values: [] }],
      uploadingPreviews: [],
    }),
  );
  return { onLimitExceeded, set, submit: result.current.handleUploadFiles };
};

describe('reference upload size limits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    upload.mockResolvedValue({ url: 'uploaded' });
    vi.stubGlobal('URL', { createObjectURL: () => 'preview', revokeObjectURL: vi.fn() });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('explains the rejection and leaves room for the next file at the limit', async () => {
    const { onLimitExceeded, set, submit } = setup(MB);
    const valid = image('small.png', MB);
    await submit([image('large.png', 2 * MB), valid]);

    expect(error).toHaveBeenCalledExactlyOnceWith({
      actualSize: '2 MB',
      fileName: 'large.png',
      key: 'MultiImagesUpload.validation.fileSizeExceededDetail',
      maxSize: '1 MB',
    });
    expect(upload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file: valid }));
    expect(set).toHaveBeenCalledWith(['uploaded']);
    expect(onLimitExceeded).not.toHaveBeenCalled();
  });

  it('reports rejected images together even when none can be uploaded', async () => {
    const { submit } = setup(MB);
    await submit([image('a.png', 2 * MB), image('b.png', 3 * MB)]);

    expect(error).toHaveBeenCalledExactlyOnceWith({
      count: 2,
      fileList: 'a.png (2 MB), b.png (3 MB)',
      key: 'MultiImagesUpload.validation.fileSizeExceededMultiple',
      maxSize: '1 MB',
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it('does not impose a default limit on a model without one', async () => {
    const { submit } = setup();
    await submit([image('unlimited.png', 11 * MB)]);
    expect(error).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledOnce();
  });
});
