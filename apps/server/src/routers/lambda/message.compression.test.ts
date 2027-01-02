// @vitest-environment node
import { expect, it, vi } from 'vitest';

import {
  CompressionBranchBusyError,
  CompressionGroupScopeError,
} from '@/database/repositories/compression';

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: () => ({}) }));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (original) => ({
  ...(await original<object>()),
  cloudWorkspaceAuth: (opts: any) => opts.next({ ctx: opts.ctx }),
}));
vi.mock('./_helpers/conversationResourceGuard', () => ({ assertCanUseTopicTargets: vi.fn() }));
vi.mock('@/database/utils/agentEngine', async (original) => ({
  ...(await original<object>()),
  servesGo: () => true,
}));
const goTopics = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock('./_helpers/legacyTurnGuard', () => ({
  assertLegacyMessageTargets: vi.fn(),
  readGoTopics: goTopics,
}));
vi.mock('./_helpers/shareVisitorTargetGuard', () => ({
  assertCreatorMessageTargets: vi.fn(),
  assertCreatorTopicTargets: vi.fn(),
}));
vi.mock('@/server/services/file', () => ({ FileService: class {} }));
const createCompressionGroup = vi.hoisted(() => vi.fn());
const finalizeCompression = vi.hoisted(() =>
  vi.fn(async (_id: string, _content: string, input: { sourceGroupIds?: string[] }) => ({
    messages: input.sourceGroupIds?.includes('prior-summary')
      ? [{ id: 'new-summary' }]
      : [{ id: 'prior-summary' }, { id: 'new-summary' }],
    success: true,
  })),
);
vi.mock('@/server/services/message', () => ({
  MessageService: class {
    createCompressionGroup = createCompressionGroup;
    finalizeCompression = finalizeCompression;
  },
}));

const { messageRouter } = await import('./message');
const { CompressionSourceRevokedError } = await import('@/server/services/message/errors');

it('passes the selected prior groups through the public compression endpoint', async () => {
  const caller = messageRouter.createCaller({ userId: 'owner' } as never);
  const result = await caller.finalizeCompression({
    agentId: 'agent',
    topicId: 'topic',
    messageGroupId: 'new-summary',
    content: 'combined',
    sourceGroupIds: ['prior-summary'],
  });
  expect(result.messages).toEqual([{ id: 'new-summary' }]);
});

it('asks for an idle branch only in a conversation of the Go engine', async () => {
  createCompressionGroup.mockResolvedValue({ messageGroupId: 'group' });
  const caller = messageRouter.createCaller({ userId: 'owner' } as never);
  const compress = () =>
    caller.createCompressionGroup({ agentId: 'agent', messageIds: ['msg'], topicId: 'topic' });
  await compress();
  goTopics.mockResolvedValueOnce([{ id: 'topic' }]);
  await compress();
  expect(
    createCompressionGroup.mock.calls.map(([, , options]) => options.requireIdleBranch),
  ).toEqual([false, true]);
});

it.each([
  [new CompressionGroupScopeError('unavailable', 'gone'), 'INTERNAL_SERVER_ERROR'],
  [new CompressionBranchBusyError(), 'PRECONDITION_FAILED'],
  [new CompressionSourceRevokedError(), 'UNPROCESSABLE_CONTENT'],
])('reports %s as %s', async (error, code) => {
  createCompressionGroup.mockRejectedValue(error);
  const caller = messageRouter.createCaller({ userId: 'owner' } as never);
  await expect(
    caller.createCompressionGroup({ agentId: 'agent', messageIds: ['msg'], topicId: 'topic' }),
  ).rejects.toMatchObject({ code });
});

it('reports a source lost while the summary was written the same way', async () => {
  finalizeCompression.mockRejectedValueOnce(new CompressionSourceRevokedError());
  const caller = messageRouter.createCaller({ userId: 'owner' } as never);
  await expect(
    caller.finalizeCompression({
      agentId: 'agent',
      content: 'summary',
      messageGroupId: 'group',
      topicId: 'topic',
    }),
  ).rejects.toMatchObject({ code: 'UNPROCESSABLE_CONTENT' });
});
