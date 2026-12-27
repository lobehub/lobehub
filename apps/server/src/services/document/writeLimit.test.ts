import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkDocumentCountLimit } from '@/business/server/document/countLimit';
import { checkDocumentCharLimit } from '@/business/server/document/writeLimit';

import {
  assertDocumentCreateWithinCountLimit,
  assertDocumentWriteWithinLimit,
  assertPersonalDocumentTransferWithinCountLimit,
  formatDocumentCharLimitMessage,
  formatDocumentCountLimitMessage,
  getDocumentCountLimitErrorData,
} from './writeLimit';

vi.mock('@/business/server/document/countLimit', () => ({
  checkDocumentCountLimit: vi.fn(),
}));

vi.mock('@/business/server/document/writeLimit', () => ({
  checkDocumentCharLimit: vi.fn(),
}));

const check = vi.mocked(checkDocumentCharLimit);
const checkCount = vi.mocked(checkDocumentCountLimit);

describe('assertDocumentWriteWithinLimit', () => {
  beforeEach(() => {
    check.mockReset();
    check.mockResolvedValue({ allowed: false, limit: 100, plan: 'free' });
  });

  it('refuses a write past the limit with structured error data', async () => {
    const error = await assertDocumentWriteWithinLimit({ charCount: 150, userId: 'u1' }).catch(
      (e) => e,
    );

    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.cause).toMatchObject({
      data: { actual: 150, code: 'DocumentCharLimitExceeded', limit: 100, plan: 'free' },
    });
    expect(error.message).toContain('150 characters');
    expect(error.message).toContain('100-character limit');
    expect(check).toHaveBeenCalledWith({
      charCount: 150,
      source: 'user',
      userId: 'u1',
      workspaceId: undefined,
    });
  });

  it('passes when the slot allows the write', async () => {
    check.mockResolvedValue({ allowed: true });
    await expect(
      assertDocumentWriteWithinLimit({ charCount: 150, userId: 'u1' }),
    ).resolves.toBeUndefined();
  });

  it('skips system writes without asking the slot', async () => {
    await assertDocumentWriteWithinLimit({ charCount: 150, source: 'system', userId: 'u1' });
    expect(check).not.toHaveBeenCalled();
  });

  it('lets a write that does not make the document longer through', async () => {
    await assertDocumentWriteWithinLimit({ charCount: 150, previousCharCount: 200, userId: 'u1' });
    await assertDocumentWriteWithinLimit({ charCount: 200, previousCharCount: 200, userId: 'u1' });
    expect(check).not.toHaveBeenCalled();
  });

  it('checks a write that grows a document already over the limit', async () => {
    await expect(
      assertDocumentWriteWithinLimit({ charCount: 201, previousCharCount: 200, userId: 'u1' }),
    ).rejects.toThrow(TRPCError);
  });
});

describe('formatDocumentCharLimitMessage', () => {
  it('omits the plan when there is none and never groups digits', () => {
    const message = formatDocumentCharLimitMessage({ actual: 1_234_567, limit: 500_000 });
    expect(message).toBe(
      'Document is too long: 1234567 characters, over the 500000-character limit per document. ' +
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
