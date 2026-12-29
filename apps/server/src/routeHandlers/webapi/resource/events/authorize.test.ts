// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getDocumentById = vi.hoisted(() => vi.fn());
const canReadDocument = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    canReadDocument = canReadDocument;
    getDocumentById = getDocumentById;
  },
}));
const assertTopicCommentReadAccess = vi.hoisted(() => vi.fn());
vi.mock('@/server/routers/lambda/_helpers/topicCommentAccess', () => ({
  assertTopicCommentReadAccess,
}));

const canReadAcceptance = vi.hoisted(() => vi.fn());
vi.mock('@/server/routers/lambda/_helpers/acceptanceReadScope', () => ({ canReadAcceptance }));

const { canReadResource, parseStreamableRef } = await import('./authorize');

const ACCEPTANCE_ID = '0b9a4c1e-2f3d-4a5b-8c6d-7e8f9a0b1c2d';

const input = { db: {} as never, userId: 'u1', workspaceId: 'ws1' };

describe('parseStreamableRef', () => {
  it('accepts the types that have a read rule', () => {
    expect(parseStreamableRef('document', 'd1')).toEqual({ id: 'd1', type: 'document' });
    expect(parseStreamableRef('topic', 't1')).toEqual({ id: 't1', type: 'topic' });
  });

  it('refuses a missing id, an unknown type and inherited keys', () => {
    expect(parseStreamableRef('document', null)).toBeUndefined();
    expect(parseStreamableRef('task', 'x')).toBeUndefined();
    expect(parseStreamableRef('toString', 'x')).toBeUndefined();
    expect(parseStreamableRef(null, 'x')).toBeUndefined();
  });
});

describe('canReadResource', () => {
  beforeEach(() => {
    canReadDocument.mockReset();
    getDocumentById.mockReset();
    assertTopicCommentReadAccess.mockReset();
  });

  it('checks a document through the workspace-scoped visibility check, never loading its body', async () => {
    canReadDocument.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(canReadResource({ id: 'd1', type: 'document' }, input)).resolves.toBe(true);
    await expect(canReadResource({ id: 'd2', type: 'document' }, input)).resolves.toBe(false);
    expect(getDocumentById).not.toHaveBeenCalled();
  });

  it('checks an acceptance by its own read rule, and refuses a missing or malformed one', async () => {
    const row = { id: ACCEPTANCE_ID, userId: 'u2' };
    const findFirst = vi.fn().mockResolvedValueOnce(row).mockResolvedValueOnce(undefined);
    const db = { query: { acceptances: { findFirst } } } as never;
    canReadAcceptance.mockResolvedValueOnce(true);

    await expect(
      canReadResource({ id: ACCEPTANCE_ID, type: 'acceptance' }, { ...input, db }),
    ).resolves.toBe(true);
    expect(canReadAcceptance).toHaveBeenCalledWith({ serverDB: db, userId: 'u1' }, row);
    await expect(
      canReadResource({ id: ACCEPTANCE_ID, type: 'acceptance' }, { ...input, db }),
    ).resolves.toBe(false);
    await expect(
      canReadResource({ id: 'not-a-uuid', type: 'acceptance' }, { ...input, db }),
    ).resolves.toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('treats a hidden topic as unreadable and rethrows anything else', async () => {
    assertTopicCommentReadAccess.mockRejectedValueOnce(new TRPCError({ code: 'NOT_FOUND' }));
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).resolves.toBe(false);
    assertTopicCommentReadAccess.mockRejectedValueOnce(new Error('db down'));
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).rejects.toThrow('db down');
    assertTopicCommentReadAccess.mockResolvedValueOnce(undefined);
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).resolves.toBe(true);
  });
});
