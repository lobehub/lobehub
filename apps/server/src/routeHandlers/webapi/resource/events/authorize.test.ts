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

const { canReadResource, parseStreamableRef } = await import('./authorize');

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

  it('treats a hidden topic as unreadable and rethrows anything else', async () => {
    assertTopicCommentReadAccess.mockRejectedValueOnce(new TRPCError({ code: 'NOT_FOUND' }));
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).resolves.toBe(false);
    assertTopicCommentReadAccess.mockRejectedValueOnce(new Error('db down'));
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).rejects.toThrow('db down');
    assertTopicCommentReadAccess.mockResolvedValueOnce(undefined);
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).resolves.toBe(true);
  });
});
