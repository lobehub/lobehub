import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkDocumentCountLimit } from '@/business/server/document/countLimit';
import { checkDocumentSizeLimit } from '@/business/server/document/writeLimit';

import {
  assertDocumentCreateWithinCountLimit,
  assertDocumentWriteWithinSizeLimit,
  assertPersonalDocumentTransferWithinCountLimit,
  documentBodyBytes,
  formatDocumentCountLimitMessage,
  formatDocumentSizeLimitMessage,
  getDocumentCountLimitErrorData,
  getDocumentSizeLimitErrorData,
} from './writeLimit';

vi.mock('@/business/server/document/countLimit', () => ({
  checkDocumentCountLimit: vi.fn(),
}));

vi.mock('@/business/server/document/writeLimit', () => ({
  checkDocumentSizeLimit: vi.fn(),
}));

const check = vi.mocked(checkDocumentSizeLimit);
const checkCount = vi.mocked(checkDocumentCountLimit);

describe('assertDocumentWriteWithinSizeLimit', () => {
  beforeEach(() => {
    check.mockReset();
    check.mockResolvedValue({ limit: 1000, plan: 'free' });
  });

  it.each([
    [0, 'ok'],
    [799, 'ok'],
    [800, 'warn'],
    [1000, 'warn'],
    [1001, 'grace'],
    [1100, 'grace'],
  ] as const)('reports %d bytes of a 1000-byte limit as %s', async (bodyBytes, state) => {
    await expect(
      assertDocumentWriteWithinSizeLimit({ bodyBytes, previousBytes: 0, userId: 'u1' }),
    ).resolves.toEqual({ bodyBytes, limit: 1000, plan: 'free', state });
  });

  it('refuses a write that grows the document past the limit plus 10%, with structured data', async () => {
    const error = await assertDocumentWriteWithinSizeLimit({
      bodyBytes: 1101,
      previousBytes: 1000,
      userId: 'u1',
      workspaceId: 'ws-1',
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('BAD_REQUEST');
    expect(getDocumentSizeLimitErrorData(error)).toEqual({
      bodyBytes: 1101,
      code: 'DocumentSizeLimitExceeded',
      limit: 1000,
      plan: 'free',
    });
    expect(error.message).toContain('1101 bytes');
    expect(error.message).toContain('1000-byte limit');
    expect(error.message).toContain('(free)');
    expect(check).toHaveBeenCalledWith({
      bodyBytes: 1101,
      previousBytes: 1000,
      source: 'user',
      userId: 'u1',
      workspaceId: 'ws-1',
    });
  });

  it('counts a new document as growth', async () => {
    await expect(
      assertDocumentWriteWithinSizeLimit({ bodyBytes: 1101, userId: 'u1' }),
    ).rejects.toThrow(TRPCError);
  });

  it('lets a write that does not grow a document past the grace through, reporting it blocked', async () => {
    await expect(
      assertDocumentWriteWithinSizeLimit({ bodyBytes: 1500, previousBytes: 1600, userId: 'u1' }),
    ).resolves.toEqual({ bodyBytes: 1500, limit: 1000, plan: 'free', state: 'blocked' });
    await expect(
      assertDocumentWriteWithinSizeLimit({ bodyBytes: 1500, previousBytes: 1500, userId: 'u1' }),
    ).resolves.toMatchObject({ state: 'blocked' });
  });

  it('refuses a write that grows a document already past the grace by one byte', async () => {
    await expect(
      assertDocumentWriteWithinSizeLimit({ bodyBytes: 1501, previousBytes: 1500, userId: 'u1' }),
    ).rejects.toThrow(TRPCError);
  });

  // Plugins re-serialize a page on save (~4.5% bigger the first time): a shorter
  // page whose JSON came back bigger has not grown.
  it('lets a shorter page through when only its re-serialized JSON grew', async () => {
    await expect(
      assertDocumentWriteWithinSizeLimit({
        bodyBytes: 1560,
        contentLength: 90,
        previousBytes: 1500,
        previousContentLength: 100,
        userId: 'u1',
      }),
    ).resolves.toEqual({ bodyBytes: 1560, limit: 1000, plan: 'free', state: 'blocked' });
  });

  it('refuses a write whose JSON and content both grew', async () => {
    await expect(
      assertDocumentWriteWithinSizeLimit({
        bodyBytes: 1560,
        contentLength: 101,
        previousBytes: 1500,
        previousContentLength: 100,
        userId: 'u1',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses a body over 10% bigger whatever its content length says', async () => {
    await expect(
      assertDocumentWriteWithinSizeLimit({
        bodyBytes: 1651,
        contentLength: 10,
        previousBytes: 1500,
        previousContentLength: 100,
        userId: 'u1',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('passes a system write without asking the plan', async () => {
    await expect(
      assertDocumentWriteWithinSizeLimit({ bodyBytes: 5000, source: 'system', userId: 'u1' }),
    ).resolves.toEqual({ bodyBytes: 5000, limit: null, state: 'ok' });
    expect(check).not.toHaveBeenCalled();
  });

  it('reports ok when the deployment has no limit', async () => {
    check.mockResolvedValue({ limit: null });

    await expect(
      assertDocumentWriteWithinSizeLimit({ bodyBytes: 10 ** 9, userId: 'u1' }),
    ).resolves.toEqual({ bodyBytes: 10 ** 9, limit: null, state: 'ok' });
  });
});

describe('documentBodyBytes', () => {
  it('measures the UTF-8 bytes of the serialized editor data', () => {
    const editorData = { root: { children: [{ text: '中文 é', type: 'text' }], type: 'root' } };

    expect(documentBodyBytes({ content: 'ignored', editorData })).toBe(
      Buffer.byteLength(JSON.stringify(editorData)),
    );
  });

  it('measures the content of a body without editor data', () => {
    expect(documentBodyBytes({ content: '<p>中</p>', editorData: null })).toBe(10);
    expect(documentBodyBytes({})).toBe(0);
    expect(documentBodyBytes(undefined)).toBe(0);
  });
});

describe('formatDocumentSizeLimitMessage', () => {
  it('omits the plan when there is none and never groups digits', () => {
    expect(formatDocumentSizeLimitMessage({ bodyBytes: 1_234_567, limit: 524_288 })).toBe(
      'Document is too large: 1234567 bytes, over the 524288-byte limit per document. ' +
        'Split the content into several documents or shorten it.',
    );
  });
});

describe('assertDocumentCreateWithinCountLimit', () => {
  const getCurrentCount = vi.fn().mockResolvedValue(10);

  beforeEach(() => {
    checkCount.mockReset();
    checkCount.mockResolvedValue({ actual: 10, allowed: false, limit: 10, plan: 'free' });
  });

  it('refuses creation at or above the document count limit with structured error data', async () => {
    const error = await assertDocumentCreateWithinCountLimit({
      getCurrentCount,
      userId: 'u1',
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('BAD_REQUEST');
    expect(getDocumentCountLimitErrorData(error)).toEqual({
      actual: 10,
      code: 'DocumentCountLimitExceeded',
      limit: 10,
      plan: 'free',
    });
    expect(error.message).toBe(
      formatDocumentCountLimitMessage({ actual: 10, limit: 10, plan: 'free' }),
    );
    expect(checkCount).toHaveBeenCalledWith({
      addingCount: 1,
      getCurrentCount,
      source: 'user',
      userId: 'u1',
      workspaceId: undefined,
    });
  });

  it('skips folders, runtime plan/agent/skill file types, non-api source types and system writes', async () => {
    await assertDocumentCreateWithinCountLimit({
      fileType: 'custom/folder',
      getCurrentCount,
      userId: 'u1',
    });
    await assertDocumentCreateWithinCountLimit({
      fileType: 'agent/plan',
      getCurrentCount,
      userId: 'u1',
    });
    await assertDocumentCreateWithinCountLimit({
      fileType: 'skills/index',
      getCurrentCount,
      userId: 'u1',
    });
    await assertDocumentCreateWithinCountLimit({
      getCurrentCount,
      sourceType: 'web',
      userId: 'u1',
    });
    await assertDocumentCreateWithinCountLimit({
      getCurrentCount,
      source: 'system',
      userId: 'u1',
    });

    expect(checkCount).not.toHaveBeenCalled();
  });

  it('allows creation when the slot allows it and checks topic sourceType rows too', async () => {
    checkCount.mockResolvedValue({ allowed: true });
    await expect(
      assertDocumentCreateWithinCountLimit({
        fileType: 'note',
        getCurrentCount,
        sourceType: 'topic',
        userId: 'u1',
      }),
    ).resolves.toBeUndefined();
    expect(checkCount).toHaveBeenCalledTimes(1);
  });
});

describe('assertPersonalDocumentTransferWithinCountLimit', () => {
  beforeEach(() => {
    checkCount.mockReset();
    checkCount.mockResolvedValue({ actual: 9, allowed: false, limit: 10, plan: 'free' });
  });

  it('skips workspace destinations and empty subtrees without querying current count', async () => {
    const getAddingCount = vi.fn().mockResolvedValue(3);
    const getCurrentCount = vi.fn().mockResolvedValue(9);

    await assertPersonalDocumentTransferWithinCountLimit({
      getAddingCount,
      getCurrentCount,
      targetUserId: 'u1',
      targetWorkspaceId: 'ws-1',
    });
    expect(getAddingCount).not.toHaveBeenCalled();

    getAddingCount.mockResolvedValueOnce(0);
    await assertPersonalDocumentTransferWithinCountLimit({
      getAddingCount,
      getCurrentCount,
      targetUserId: 'u1',
      targetWorkspaceId: null,
    });
    expect(checkCount).not.toHaveBeenCalled();
  });

  it('enforces the personal document cap when moving or copying authored docs to personal', async () => {
    const getAddingCount = vi.fn().mockResolvedValue(2);
    const getCurrentCount = vi.fn().mockResolvedValue(9);

    const error = await assertPersonalDocumentTransferWithinCountLimit({
      getAddingCount,
      getCurrentCount,
      targetUserId: 'u1',
      targetWorkspaceId: null,
    }).catch((e) => e);

    expect(getDocumentCountLimitErrorData(error)).toEqual({
      actual: 9,
      code: 'DocumentCountLimitExceeded',
      limit: 10,
      plan: 'free',
    });
    expect(checkCount).toHaveBeenCalledWith({
      addingCount: 2,
      getCurrentCount,
      source: 'user',
      userId: 'u1',
      workspaceId: null,
    });
  });
});
