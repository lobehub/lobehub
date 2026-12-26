import { DOCUMENT_COUNT_LIMIT_EXCEEDED } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FETCH_AUTHORED_DOCUMENT_COUNT_KEY,
  getDocumentCountLimitRefusal,
  handleDocumentCountLimitError,
  isDocumentCountLimitError,
  revalidateAuthoredDocumentCount,
  setAuthoredDocumentCountCache,
} from './countLimit';

const mocks = vi.hoisted(() => ({
  onBusinessDocumentCountLimitReached: vi.fn(),
  scopedMutate: vi.fn(),
}));

vi.mock('@/business/client/hooks/useBusinessDocumentCountLimit', () => ({
  onBusinessDocumentCountLimitReached: mocks.onBusinessDocumentCountLimitReached,
}));

vi.mock('@/libs/swr/mutate', () => ({
  getMutate: () => mocks.scopedMutate,
}));

describe('document count limit client helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.scopedMutate.mockResolvedValue(undefined);
  });

  it('extracts structured refusal fields from TRPC errorData', () => {
    const error = {
      data: {
        errorData: {
          actual: 12,
          code: DOCUMENT_COUNT_LIMIT_EXCEEDED,
          limit: 10,
          plan: 'free',
        },
      },
    };

    expect(getDocumentCountLimitRefusal(error)).toEqual({
      actual: 12,
      limit: 10,
      plan: 'free',
    });
    expect(isDocumentCountLimitError(error)).toBe(true);
  });

  it('ignores unrelated errors', () => {
    expect(getDocumentCountLimitRefusal(new Error('network'))).toBeUndefined();
    expect(
      getDocumentCountLimitRefusal({
        data: {
          errorData: { bodyBytes: 600_000, code: 'DocumentSizeLimitExceeded', limit: 524_288 },
        },
      }),
    ).toBeUndefined();
    expect(isDocumentCountLimitError(new Error('network'))).toBe(false);
    expect(handleDocumentCountLimitError(new Error('network'))).toBe(false);
  });

  it('mutates the unscoped personal SWR key directly without workspace augmentation', async () => {
    await revalidateAuthoredDocumentCount();
    expect(mocks.scopedMutate).toHaveBeenCalledWith(FETCH_AUTHORED_DOCUMENT_COUNT_KEY);

    const error = {
      data: {
        errorData: {
          actual: 10,
          code: DOCUMENT_COUNT_LIMIT_EXCEEDED,
          limit: 10,
          plan: 'free',
        },
      },
    };
    expect(handleDocumentCountLimitError(error)).toBe(true);
    expect(mocks.scopedMutate).toHaveBeenCalledWith(FETCH_AUTHORED_DOCUMENT_COUNT_KEY, 10, {
      revalidate: false,
    });
    expect(mocks.onBusinessDocumentCountLimitReached).toHaveBeenCalledWith({
      actual: 10,
      limit: 10,
      plan: 'free',
    });

    await setAuthoredDocumentCountCache(8);
    expect(mocks.scopedMutate).toHaveBeenCalledWith(FETCH_AUTHORED_DOCUMENT_COUNT_KEY, 8, {
      revalidate: false,
    });
  });
});
