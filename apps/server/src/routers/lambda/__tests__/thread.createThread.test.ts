// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertCanUseCreateMessageTargets: vi.fn(),
  assertCanUseMessageTargets: vi.fn(),
  assertCanUseTopicTargets: vi.fn(),
  assertCanViewTopicTargets: vi.fn(),
  assertCreatorTopicTargets: vi.fn(),
  createMessage: vi.fn(),
  createThread: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => ({})) }));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cloudWorkspaceAuth: (opts: any) => opts.next({ ctx: opts.ctx }),
}));
vi.mock('../_helpers/conversationResourceGuard', () => ({
  assertCanUseCreateMessageTargets: mocks.assertCanUseCreateMessageTargets,
  assertCanUseMessageTargets: mocks.assertCanUseMessageTargets,
  assertCanUseTopicTargets: mocks.assertCanUseTopicTargets,
  assertCanViewTopicTargets: mocks.assertCanViewTopicTargets,
}));
vi.mock('../_helpers/shareVisitorTargetGuard', () => ({
  assertCreatorTopicTargets: mocks.assertCreatorTopicTargets,
}));
vi.mock('@/database/models/thread', () => ({
  ThreadModel: vi.fn(function () {
    return { create: mocks.createThread };
  }),
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn(function () {
    return { create: mocks.createMessage };
  }),
}));

const { threadRouter } = await import('../thread');

const caller = () =>
  threadRouter.createCaller({
    serverDB: {},
    userId: 'member-1',
    workspaceId: 'ws-1',
    workspaceRole: 'member',
  } as any);

const forbidden = () => new TRPCError({ code: 'FORBIDDEN' });

beforeEach(() => {
  vi.clearAllMocks();
  for (const guard of [
    mocks.assertCanUseCreateMessageTargets,
    mocks.assertCanUseMessageTargets,
    mocks.assertCanUseTopicTargets,
    mocks.assertCreatorTopicTargets,
  ])
    guard.mockResolvedValue(undefined);
  mocks.createThread.mockResolvedValue({ id: 'thd_1' });
  mocks.createMessage.mockResolvedValue({ id: 'msg_1' });
});

describe('thread.createThread', () => {
  it('checks the conversation it branches from before creating', async () => {
    await expect(
      caller().createThread({ sourceMessageId: 'msg_src', topicId: 'tpc_1', type: 'continuation' }),
    ).resolves.toBe('thd_1');

    const guardCtx = expect.objectContaining({ userId: 'member-1', workspaceId: 'ws-1' });
    expect(mocks.assertCanUseTopicTargets).toHaveBeenCalledWith(guardCtx, ['tpc_1']);
    expect(mocks.assertCreatorTopicTargets).toHaveBeenCalledWith(guardCtx, ['tpc_1']);
    expect(mocks.assertCanUseMessageTargets).toHaveBeenCalledWith(guardCtx, ['msg_src']);
  });

  it('does not create a thread in a conversation the caller cannot use', async () => {
    mocks.assertCanUseTopicTargets.mockRejectedValueOnce(forbidden());

    await expect(
      caller().createThread({ sourceMessageId: 'msg_src', topicId: 'tpc_1', type: 'continuation' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.createThread).not.toHaveBeenCalled();
  });

  it('does not branch from a message the caller cannot use', async () => {
    mocks.assertCanUseMessageTargets.mockRejectedValueOnce(forbidden());

    await expect(
      caller().createThread({ sourceMessageId: 'msg_src', topicId: 'tpc_1', type: 'continuation' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.createThread).not.toHaveBeenCalled();
  });
});

describe('thread.createThreadWithMessage', () => {
  const input = (message: Record<string, unknown>) => ({
    message: { content: 'hello', role: 'user', ...message },
    sourceMessageId: 'msg_src',
    topicId: 'tpc_1',
    type: 'continuation' as const,
  });

  it('creates the thread and its first message once both targets pass', async () => {
    await expect(
      caller().createThreadWithMessage(input({ agentId: 'agt_1', topicId: 'tpc_1' })),
    ).resolves.toEqual({ messageId: 'msg_1', threadId: 'thd_1' });

    expect(mocks.assertCanUseCreateMessageTargets).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ agentId: 'agt_1', topicId: 'tpc_1' }),
    ]);
    expect(mocks.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'hello', threadId: 'thd_1' }),
    );
  });

  it('writes nothing into a conversation the caller cannot use', async () => {
    mocks.assertCanUseTopicTargets.mockRejectedValueOnce(forbidden());

    await expect(caller().createThreadWithMessage(input({}))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.createThread).not.toHaveBeenCalled();
    expect(mocks.createMessage).not.toHaveBeenCalled();
  });

  it('checks the first message’s own conversation fields too', async () => {
    mocks.assertCanUseCreateMessageTargets.mockRejectedValueOnce(forbidden());

    await expect(
      caller().createThreadWithMessage(input({ agentId: 'agt_other', topicId: 'tpc_other' })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.createThread).not.toHaveBeenCalled();
    expect(mocks.createMessage).not.toHaveBeenCalled();
  });

  it('keeps a first message naming another topic out of a share visitor topic', async () => {
    mocks.assertCreatorTopicTargets.mockImplementation(async (_ctx, ids: string[]) => {
      if (ids.includes('tpc_visitor')) throw forbidden();
    });

    await expect(
      caller().createThreadWithMessage(input({ topicId: 'tpc_visitor' })),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.createMessage).not.toHaveBeenCalled();
  });
});
