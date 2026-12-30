// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CompressionGroupScopeError } from '@/database/repositories/compression';

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => ({})) }));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cloudWorkspaceAuth: (opts: any) => opts.next({ ctx: opts.ctx }),
}));
vi.mock('../_helpers/conversationResourceGuard', () => ({
  assertCanUseConversationTargets: vi.fn(),
  assertCanUseCreateMessageTargets: vi.fn(),
  assertCanUseMessageTargets: vi.fn(),
  assertCanUseTopicTargets: vi.fn(),
  assertCanViewMessageTargets: vi.fn(),
  assertCanViewTopicTargets: vi.fn(),
}));
vi.mock('../_helpers/shareVisitorTargetGuard', () => ({
  assertCreatorMessageTargets: vi.fn(),
  assertCreatorTopicTargets: vi.fn(),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {};
  }),
}));

const { cancelCompression } = vi.hoisted(() => ({ cancelCompression: vi.fn() }));
vi.mock('@/server/services/message', () => ({
  MessageService: vi.fn(function () {
    return { cancelCompression };
  }),
}));

const { messageRouter } = await import('../message');

const cancel = () =>
  messageRouter
    .createCaller({ serverDB: {}, userId: 'owner' } as any)
    .cancelCompression({ agentId: 'agent', messageGroupId: 'group', topicId: 'topic' });

beforeEach(() => {
  vi.clearAllMocks();
});

// ROOT CAUSE:
//
// The compression repository rejected a group named under the wrong topic or
// thread (or one already cancelled) with a plain Error, which tRPC answered as
// a 500 although nothing on the server was wrong.
//
// Before: INTERNAL_SERVER_ERROR. After: BAD_REQUEST / NOT_FOUND.
describe('message.cancelCompression', () => {
  it('answers a group from another conversation as a bad request', async () => {
    cancelCompression.mockRejectedValueOnce(
      new CompressionGroupScopeError(
        'foreign_conversation',
        'Compression source group belongs to another conversation',
      ),
    );

    await expect(cancel()).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Compression source group belongs to another conversation',
    });
  });

  it('answers a group that no longer exists as not found', async () => {
    cancelCompression.mockRejectedValueOnce(
      new CompressionGroupScopeError('unavailable', 'Compression source group is unavailable'),
    );

    await expect(cancel()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps an unexpected failure a server error', async () => {
    cancelCompression.mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));

    await expect(cancel()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });
});
