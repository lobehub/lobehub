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
  /** The operation row, then (for an unknown id) the named topic row. */
  const dbWith = (row?: Row, topicRow?: Record<string, unknown>) => {
    const results = [row ? [row] : [], topicRow ? [topicRow] : []];
    let call = 0;
    const query: any = {
      from: () => query,
      leftJoin: () => query,
      limit: async () => results[call++] ?? [],
      where: () => query,
    };
    return { select: () => query } as any;
  };
  const topicRow = (overrides: Record<string, unknown> = {}) => ({
    agentId: 'agt-1',
    groupId: null,
    id: 'tpc-1',
    sessionId: null,
    userId: 'owner',
    visibility: null,
    workspaceId: 'ws-1',
    ...overrides,
  });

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
    const topic = topicRow();
    vi.mocked(assertCanUseTopicTargets).mockResolvedValueOnce([
      { resourceId: 'agt-1', resourceType: 'agent' } as any,
    ]);
    await assertCanControlOperation({
      db: dbWith(undefined, topic),
      operationId: 'op-unknown',
      topicId: 'tpc-1',
      userId: 'teammate',
      workspaceId: 'ws-1',
    });
    expect(assertCanUseTopicTargets).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'teammate', workspaceId: 'ws-1' }),
      [topic],
    );

    vi.mocked(assertCanUseTopicTargets).mockRejectedValueOnce(new Error('FORBIDDEN'));
    await expect(
      assertCanControlOperation({
        db: dbWith(undefined, topicRow({ id: 'tpc-view-only' })),
        operationId: 'op-unknown',
        topicId: 'tpc-view-only',
        userId: 'teammate',
        workspaceId: 'ws-1',
      }),
    ).rejects.toThrow('FORBIDDEN');
  });

  // A topic with no agent, group or session resolves to no resource: the empty
  // `use` result is nothing checked, not an approval.
  it("refuses a teammate's stop through another member's resource-less topic", async () => {
    const unlinked = topicRow({ agentId: null });

    await expect(
      assertCanControlOperation({
        db: dbWith(undefined, unlinked),
        operationId: 'op-unknown',
        topicId: 'tpc-1',
        userId: 'teammate',
        workspaceId: 'ws-1',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      assertCanControlOperation({
        db: dbWith(undefined, unlinked),
        operationId: 'op-unknown',
        topicId: 'tpc-1',
        userId: 'owner',
        workspaceId: 'ws-1',
      }),
    ).resolves.toBeUndefined();
  });

  it('passes an unknown id whose topic is not in the caller workspace', async () => {
    await expect(
      assertCanControlOperation({
        db: dbWith(),
        operationId: 'op-unknown',
        topicId: 'tpc-elsewhere',
        userId: 'teammate',
        workspaceId: 'ws-1',
      }),
    ).resolves.toBeUndefined();
    expect(assertCanUseTopicTargets).not.toHaveBeenCalled();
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
