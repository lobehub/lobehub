// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assertCanUseMessageTargets,
  assertCanUseTopicTargets,
} from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

import { assertCanControlOperation, assertCanUseAgentRunConversation } from './guards';

const { mockRuntimeMetadata } = vi.hoisted(() => ({ mockRuntimeMetadata: vi.fn() }));
vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createAgentStateManager: () => ({ getOperationMetadata: mockRuntimeMetadata }),
}));
vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', () => ({
  assertCanUseWorkspaceAgent: vi.fn(async () => {}),
}));

vi.mock('@/server/routers/lambda/_helpers/conversationResourceGuard', () => ({
  assertCanUseMessageTargets: vi.fn(async () => []),
  assertCanUseTopicTargets: vi.fn(async () => []),
}));

const db = {} as any;

describe('assertCanUseAgentRunConversation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('authorizes the topic a new topic is opened from, alongside the conversation', async () => {
    await assertCanUseAgentRunConversation({
      db,
      openedByTopicId: 'tpc_opener',
      topicId: 'tpc_conversation',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

    expect(assertCanUseTopicTargets).toHaveBeenCalledWith(
      { db, userId: 'user-1', workspaceId: 'ws-1' },
      ['tpc_conversation', 'tpc_opener'],
    );
  });

  it('authorizes the opener of a brand-new topic on its own', async () => {
    await assertCanUseAgentRunConversation({
      db,
      openedByTopicId: 'tpc_opener',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

    expect(assertCanUseTopicTargets).toHaveBeenCalledWith(expect.anything(), ['tpc_opener']);
  });

  it('refuses when the caller may not use the opener', async () => {
    vi.mocked(assertCanUseTopicTargets).mockRejectedValueOnce(new Error('FORBIDDEN'));

    await expect(
      assertCanUseAgentRunConversation({
        db,
        openedByTopicId: 'tpc_view_only',
        userId: 'user-1',
        workspaceId: 'ws-1',
      }),
    ).rejects.toThrow('FORBIDDEN');
  });

  it('checks nothing outside a workspace, where every topic is the caller own', async () => {
    await assertCanUseAgentRunConversation({ db, openedByTopicId: 'tpc_opener', userId: 'user-1' });

    expect(assertCanUseTopicTargets).not.toHaveBeenCalled();
    expect(assertCanUseMessageTargets).not.toHaveBeenCalled();
  });
});

describe('assertCanControlOperation', () => {
  type Row = {
    agentId: string | null;
    shareVisitorId?: string | null;
    userId: string;
    workspaceId: string | null;
  };
  const dbWith = (row?: Row) => {
    const query: any = {
      from: () => query,
      leftJoin: () => query,
      limit: async () => (row ? [row] : []),
      where: () => query,
    };
    return { select: () => query } as any;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRuntimeMetadata.mockResolvedValue(null);
  });

  // Nothing to check `use` against: only the starter may control it.
  it("refuses a teammate on another member's agent-less workspace run", async () => {
    const db = dbWith({ agentId: null, userId: 'owner', workspaceId: 'ws-1' });

    await expect(
      assertCanControlOperation({
        db,
        operationId: 'op-1',
        userId: 'teammate',
        workspaceId: 'ws-1',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      assertCanControlOperation({ db, operationId: 'op-1', userId: 'owner', workspaceId: 'ws-1' }),
    ).resolves.toBeUndefined();
    expect(assertCanUseWorkspaceAgent).not.toHaveBeenCalled();
  });

  // An unknown id can still reach a device run through the topic marker, and a
  // workspace topic is visible to every member.
  it('checks the named topic before passing an unknown id to a workspace stop', async () => {
    await assertCanControlOperation({
      db: dbWith(),
      operationId: 'op-unknown',
      topicId: 'tpc-1',
      userId: 'teammate',
      workspaceId: 'ws-1',
    });
    expect(assertCanUseTopicTargets).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'teammate', workspaceId: 'ws-1' }),
      ['tpc-1'],
    );

    vi.mocked(assertCanUseTopicTargets).mockRejectedValueOnce(new Error('FORBIDDEN'));
    await expect(
      assertCanControlOperation({
        db: dbWith(),
        operationId: 'op-unknown',
        topicId: 'tpc-view-only',
        userId: 'teammate',
        workspaceId: 'ws-1',
      }),
    ).rejects.toThrow('FORBIDDEN');
  });

  it('still refuses an unknown id outright when the endpoint requires a known run', async () => {
    await expect(
      assertCanControlOperation({
        db: dbWith(),
        operationId: 'op-unknown',
        requireKnownOperation: true,
        topicId: 'tpc-1',
        userId: 'teammate',
        workspaceId: 'ws-1',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(assertCanUseTopicTargets).not.toHaveBeenCalled();
  });
});
