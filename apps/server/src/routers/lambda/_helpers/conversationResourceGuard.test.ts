// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RbacModel } from '@/database/models/rbac';
import { agentsToSessions } from '@/database/schemas';
import {
  assertCanPerformResourceAction,
  canPerformResourceAction,
  getResourceMeta,
} from '@/server/services/resourcePermission';
import { resolveWorkspaceGrantedPermissions } from '@/server/services/workspacePermission';

import {
  assertCanUseConversationTargets,
  assertCanUseCreateMessageTargets,
  assertCanUseMessageTargets,
  assertCanUseSessionTargets,
  assertCanUseTopicTargets,
  assertCanViewConversationTargets,
  assertCanViewTopicTargets,
  canViewTopic,
  createConversationViewFilter,
  decideTopicVisibility,
  filterUserIdsByTopicViewAccess,
  type TopicAccessRow,
  topicViewRef,
} from './conversationResourceGuard';
import { getWorkspaceAgentParentGroupIds } from './workspaceAgentGuard';

vi.mock('@/server/services/resourcePermission', () => ({
  assertCanPerformResourceAction: vi.fn(),
  canPerformResourceAction: vi.fn(),
  getResourceMeta: vi.fn(),
}));
vi.mock('./workspaceAgentGuard', () => ({
  getWorkspaceAgentParentGroupIds: vi.fn(),
}));
vi.mock('@/server/services/workspacePermission', () => ({
  resolveWorkspaceGrantedPermissions: vi.fn(),
}));

const getResourceMetaMock = vi.mocked(getResourceMeta);
const assertActionMock = vi.mocked(assertCanPerformResourceAction);
const canPerformActionMock = vi.mocked(canPerformResourceAction);
const getParentGroupIdsMock = vi.mocked(getWorkspaceAgentParentGroupIds);
const resolveGrantsMock = vi.mocked(resolveWorkspaceGrantedPermissions);

/** Minimal drizzle stub: every select().from().where() resolves `rows`. */
const createDb = (rowsPerCall: any[][]) => {
  let call = 0;
  return {
    select: vi.fn(function () {
      return {
        from: () => ({
          where: async () => rowsPerCall[call++] ?? [],
        }),
      };
    }),
  } as any;
};

const baseCtx = (db: any, workspaceId: string | null = 'ws-1') => ({
  db,
  userId: 'user-1',
  workspaceId,
});

const wsMeta = { userId: 'creator', visibility: 'public', workspaceId: 'ws-1' };

beforeEach(() => {
  vi.clearAllMocks();
  // `clearAllMocks` keeps implementations; a refusal must not leak into the next test.
  assertActionMock.mockReset();
  canPerformActionMock.mockReset();
  getResourceMetaMock.mockResolvedValue(wsMeta as any);
  getParentGroupIdsMock.mockResolvedValue([]);
  resolveGrantsMock.mockResolvedValue(['agent:read:all']);
});

describe('assertCanUseConversationTargets', () => {
  it('no-ops in personal mode', async () => {
    await assertCanUseConversationTargets(baseCtx(createDb([]), null), [{ agentId: 'agent-1' }]);

    expect(getResourceMetaMock).not.toHaveBeenCalled();
    expect(assertActionMock).not.toHaveBeenCalled();
  });

  it('asserts `use` on the agent of each deduped target', async () => {
    await assertCanUseConversationTargets(baseCtx(createDb([])), [
      { agentId: 'agent-1' },
      { agentId: 'agent-1' },
    ]);

    expect(assertActionMock).toHaveBeenCalledTimes(1);
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'use',
        resourceId: 'agent-1',
        resourceType: 'agent',
        userId: 'user-1',
        workspaceId: 'ws-1',
      }),
    );
  });

  it('forwards request-resolved permission grants', async () => {
    await assertCanUseConversationTargets(
      { ...baseCtx(createDb([])), grantedPermissions: ['ai_model:invoke:owner'] },
      [{ agentId: 'agent-1' }],
    );

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ grantedPermissions: ['ai_model:invoke:owner'] }),
    );
  });

  it('checks both the group and agent when both contexts are supplied', async () => {
    await assertCanUseConversationTargets(baseCtx(createDb([])), [
      { agentId: 'supervisor-1', groupId: 'group-1' },
    ]);

    expect(assertActionMock).toHaveBeenCalledTimes(2);
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'group-1', resourceType: 'agentGroup' }),
    );
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'supervisor-1', resourceType: 'agent' }),
    );
  });

  it('also checks parent groups for an agent-only virtual member target', async () => {
    getParentGroupIdsMock.mockResolvedValueOnce(['group-1']);

    await assertCanUseConversationTargets(baseCtx(createDb([])), [{ agentId: 'agent-1' }]);

    expect(assertActionMock).toHaveBeenCalledTimes(2);
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'agent-1', resourceType: 'agent' }),
    );
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'group-1', resourceType: 'agentGroup' }),
    );
  });

  it('skips resources that do not belong to the current workspace', async () => {
    getResourceMetaMock.mockResolvedValueOnce({ ...wsMeta, workspaceId: 'other-ws' } as any);

    await assertCanUseConversationTargets(baseCtx(createDb([])), [{ agentId: 'agent-1' }]);

    expect(assertActionMock).not.toHaveBeenCalled();
  });

  it('propagates FORBIDDEN from the permission assert', async () => {
    assertActionMock.mockRejectedValueOnce(new TRPCError({ code: 'FORBIDDEN' }));

    await expect(
      assertCanUseConversationTargets(baseCtx(createDb([])), [{ agentId: 'agent-1' }]),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('assertCanViewConversationTargets', () => {
  it('checks authoritative agent/group context with view access and returns what was gated', async () => {
    const resolved = await assertCanViewConversationTargets(baseCtx(createDb([])), [
      { agentId: 'agent-1', groupId: 'group-1' },
    ]);

    expect(resolved.map(({ resourceId, resourceType }) => ({ resourceId, resourceType }))).toEqual([
      { resourceId: 'group-1', resourceType: 'agentGroup' },
      { resourceId: 'agent-1', resourceType: 'agent' },
    ]);
    expect(assertActionMock).toHaveBeenCalledTimes(2);
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'view', resourceId: 'agent-1' }),
    );
  });

  it('returns an empty result for an unbacked workspace target so callers can fail closed', async () => {
    getResourceMetaMock.mockResolvedValue(null);

    await expect(
      assertCanViewConversationTargets(baseCtx(createDb([])), [{ agentId: 'missing-agent' }]),
    ).resolves.toEqual([]);
    expect(assertActionMock).not.toHaveBeenCalled();
  });
});

describe('assertCanUseMessageTargets', () => {
  it('resolves the owning agent from the message rows', async () => {
    const db = createDb([[{ agentId: 'agent-1', groupId: null, topicId: 't-1' }]]);

    await assertCanUseMessageTargets(baseCtx(db), ['msg-1']);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'agent-1', resourceType: 'agent' }),
    );
  });

  it('falls back to the topic linkage when the row has no agent/group', async () => {
    const db = createDb([
      [{ agentId: null, groupId: null, topicId: 't-1' }],
      [{ agentId: 'agent-2', groupId: null }],
    ]);

    await assertCanUseMessageTargets(baseCtx(db), ['msg-1']);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'agent-2', resourceType: 'agent' }),
    );
  });

  it('no-ops without ids or workspace', async () => {
    await assertCanUseMessageTargets(baseCtx(createDb([]), null), ['msg-1']);
    await assertCanUseMessageTargets(baseCtx(createDb([])), []);

    expect(assertActionMock).not.toHaveBeenCalled();
  });
});

describe('assertCanUseTopicTargets', () => {
  it('resolves the owning group from the topic rows', async () => {
    const db = createDb([[{ agentId: null, groupId: 'group-1' }]]);

    await assertCanUseTopicTargets(baseCtx(db), ['t-1']);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'use',
        resourceId: 'group-1',
        resourceType: 'agentGroup',
      }),
    );
  });

  it('can require read-only view access to the owning resource', async () => {
    const db = createDb([[{ agentId: 'agent-1', groupId: null }]]);

    await assertCanViewTopicTargets(baseCtx(db), ['t-1']);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'view', resourceId: 'agent-1', resourceType: 'agent' }),
    );
  });
});

describe('filterUserIdsByTopicViewAccess', () => {
  it('resolves topic metadata and recipient grants once before evaluating users', async () => {
    const db = createDb([[{ agentId: 'agent-1', groupId: null, sessionId: null }]]);
    const grants = new Map([
      ['user-1', ['agent:read:all']],
      ['user-2', ['agent:read:all']],
    ]);
    const permissionsSpy = vi
      .spyOn(RbacModel, 'getWorkspaceUsersPermissions')
      .mockResolvedValueOnce(grants);
    canPerformActionMock.mockImplementation(async ({ userId }) => userId === 'user-1');

    await expect(
      filterUserIdsByTopicViewAccess(
        { db, workspaceId: 'ws-1' },
        ['topic-1'],
        ['user-1', 'user-2', 'former-user'],
      ),
    ).resolves.toEqual(['user-1']);

    expect(db.select).toHaveBeenCalledTimes(1);
    expect(getResourceMetaMock).toHaveBeenCalledTimes(1);
    expect(permissionsSpy).toHaveBeenCalledTimes(1);
    expect(permissionsSpy).toHaveBeenCalledWith({
      db,
      requireMembership: true,
      userIds: ['user-1', 'user-2', 'former-user'],
      workspaceId: 'ws-1',
    });
    expect(canPerformActionMock).toHaveBeenCalledTimes(2);
    expect(canPerformActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ effectiveAccessLevel: 'view', userId: 'user-1' }),
    );
  });
});

describe('assertCanUseSessionTargets', () => {
  it('resolves the linked agent from agentsToSessions and asserts use', async () => {
    const db = createDb([[{ agentId: 'agent-1' }]]);

    await assertCanUseSessionTargets(baseCtx(db), ['session-1']);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'use', resourceId: 'agent-1', resourceType: 'agent' }),
    );
  });

  it('no-ops without ids or workspace', async () => {
    await assertCanUseSessionTargets(baseCtx(createDb([]), null), ['session-1']);
    await assertCanUseSessionTargets(baseCtx(createDb([])), []);

    expect(assertActionMock).not.toHaveBeenCalled();
  });
});

describe('assertCanUseCreateMessageTargets', () => {
  it('guards topic and existing parent rows even when explicit context is omitted', async () => {
    const db = createDb([
      [{ agentId: null, groupId: 'group-1', sessionId: null }],
      [{ agentId: 'agent-2', groupId: null, topicId: 'topic-1' }],
    ]);

    await assertCanUseCreateMessageTargets(baseCtx(db), [
      { parentId: 'parent-1', topicId: 'topic-1' },
    ]);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'group-1', resourceType: 'agentGroup' }),
    );
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'agent-2', resourceType: 'agent' }),
    );
  });

  it('also guards the explicit target so forged context cannot replace row authority', async () => {
    const db = createDb([[], []]);

    await assertCanUseCreateMessageTargets(baseCtx(db), [
      { agentId: 'agent-1', parentId: 'parent-1', topicId: 'topic-1' },
    ]);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: 'agent-1', resourceType: 'agent' }),
    );
  });
});

describe('createConversationViewFilter', () => {
  it('resolves grants once and memoizes one verdict per conversation', async () => {
    canPerformActionMock.mockImplementation(async ({ resourceId }) => resourceId === 'agent-mine');

    const visible = await createConversationViewFilter(baseCtx(createDb([])), [
      { agentId: 'agent-mine' },
      { agentId: 'agent-other' },
      { agentId: 'agent-mine' },
    ]);

    expect(resolveGrantsMock).toHaveBeenCalledTimes(1);
    expect(canPerformActionMock).toHaveBeenCalledTimes(2);
    expect(visible({ agentId: 'agent-mine' })).toBe(true);
    expect(visible({ agentId: 'agent-other' })).toBe(false);
  });

  it("resolves the owner through a hit's topic when it carries no agent or group", async () => {
    const db = createDb([
      [{ agentId: 'agent-other', groupId: null, id: 'topic-1', sessionId: null }],
    ]);
    canPerformActionMock.mockResolvedValue(false);

    const visible = await createConversationViewFilter(baseCtx(db), [{ topicId: 'topic-1' }]);

    expect(getResourceMetaMock).toHaveBeenCalledWith(db, 'agent', 'agent-other');
    expect(visible({ topicId: 'topic-1' })).toBe(false);
  });

  it('is a no-op in personal mode', async () => {
    const visible = await createConversationViewFilter(baseCtx(createDb([]), null), [
      { agentId: 'agent-other' },
    ]);

    expect(visible({ agentId: 'agent-other' })).toBe(true);
    expect(resolveGrantsMock).not.toHaveBeenCalled();
    expect(canPerformActionMock).not.toHaveBeenCalled();
  });
});

const topicRow = (overrides: Partial<TopicAccessRow> = {}): TopicAccessRow => ({
  agentId: 'agent-1',
  groupId: null,
  id: 'topic-1',
  sessionId: null,
  userId: 'creator',
  visibility: null,
  workspaceId: 'ws-1',
  ...overrides,
});

describe('decideTopicVisibility', () => {
  const viewer = { userId: 'user-1', workspaceId: 'ws-1' };

  it('follows the agent / group while visibility is null', () => {
    expect(decideTopicVisibility(topicRow(), viewer, 'view')).toBe('inherit');
    expect(decideTopicVisibility(topicRow(), viewer, 'use')).toBe('inherit');
  });

  it("refuses somebody else's private topic for every action", () => {
    const row = topicRow({ visibility: 'private' });

    expect(decideTopicVisibility(row, viewer, 'view')).toBe('deny');
    expect(decideTopicVisibility(row, viewer, 'use')).toBe('deny');
  });

  it('lets the creator read their private topic but still gates writes on the agent', () => {
    const row = topicRow({ userId: 'user-1', visibility: 'private' });

    expect(decideTopicVisibility(row, viewer, 'view')).toBe('allow');
    expect(decideTopicVisibility(row, viewer, 'use')).toBe('inherit');
  });

  it('lets every member read a public topic but still gates writes on the agent', () => {
    const row = topicRow({ visibility: 'public' });

    expect(decideTopicVisibility(row, viewer, 'view')).toBe('allow');
    expect(decideTopicVisibility(row, viewer, 'use')).toBe('inherit');
  });

  it('ignores visibility outside the caller workspace and unknown values', () => {
    expect(
      decideTopicVisibility(topicRow({ visibility: 'private', workspaceId: null }), viewer, 'view'),
    ).toBe('inherit');
    expect(
      decideTopicVisibility(
        topicRow({ visibility: 'public', workspaceId: 'ws-2' }),
        viewer,
        'view',
      ),
    ).toBe('inherit');
    expect(decideTopicVisibility(topicRow({ visibility: 'link' as never }), viewer, 'view')).toBe(
      'inherit',
    );
  });
});

describe('topic guards with topic visibility', () => {
  it("refuses somebody else's private topic without consulting its agent", async () => {
    const db = createDb([[topicRow({ visibility: 'private' })]]);

    await expect(assertCanViewTopicTargets(baseCtx(db), ['topic-1'])).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(getResourceMetaMock).not.toHaveBeenCalled();
    expect(assertActionMock).not.toHaveBeenCalled();
  });

  it("reads a public topic of an agent the caller can't view", async () => {
    const db = createDb([[topicRow({ visibility: 'public' })]]);
    assertActionMock.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN' }));

    await expect(assertCanViewTopicTargets(baseCtx(db), ['topic-1'])).resolves.toEqual([]);
    expect(assertActionMock).not.toHaveBeenCalled();
  });

  it('still requires agent use access to write into a public topic', async () => {
    const db = createDb([[topicRow({ visibility: 'public' })]]);

    await assertCanUseTopicTargets(baseCtx(db), ['topic-1']);

    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'use', resourceId: 'agent-1', resourceType: 'agent' }),
    );
  });

  it('uses a loaded row as is instead of reading the topic again', async () => {
    const db = createDb([]);

    await assertCanViewTopicTargets(baseCtx(db), [topicRow()]);

    expect(db.select).not.toHaveBeenCalled();
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'view', resourceId: 'agent-1', resourceType: 'agent' }),
    );
  });

  it('filters comment recipients by private visibility without reading the agent', async () => {
    const db = createDb([[topicRow({ userId: 'user-1', visibility: 'private' })]]);
    vi.spyOn(RbacModel, 'getWorkspaceUsersPermissions').mockResolvedValueOnce(
      new Map([
        ['user-1', ['agent:read:all']],
        ['user-2', ['agent:read:all']],
      ]),
    );

    await expect(
      filterUserIdsByTopicViewAccess(
        { db, workspaceId: 'ws-1' },
        ['topic-1'],
        ['user-1', 'user-2'],
      ),
    ).resolves.toEqual(['user-1']);
    expect(getResourceMetaMock).not.toHaveBeenCalled();
    expect(canPerformActionMock).not.toHaveBeenCalled();
  });

  it('hides a search hit keyed by a private topic of somebody else', async () => {
    const db = createDb([[topicRow({ visibility: 'private' })]]);

    const visible = await createConversationViewFilter(baseCtx(db), [{ topicId: 'topic-1' }]);

    expect(visible({ topicId: 'topic-1' })).toBe(false);
    expect(canPerformActionMock).not.toHaveBeenCalled();
  });
});

describe('createConversationViewFilter with topic rows', () => {
  it("decides a topic search hit by the topic's own visibility before its agent", async () => {
    canPerformActionMock.mockResolvedValue(true);
    const secret = { agentId: 'agent-1', topic: topicRow({ visibility: 'private' }) };
    const published = {
      agentId: 'agent-hidden',
      topic: topicRow({ agentId: 'agent-hidden', visibility: 'public' }),
    };
    const plain = { agentId: 'agent-1', topic: topicRow() };

    const visible = await createConversationViewFilter(baseCtx(createDb([])), [
      secret,
      published,
      plain,
    ]);

    expect(visible(secret)).toBe(false);
    expect(visible(published)).toBe(true);
    expect(visible(plain)).toBe(true);
  });

  it('resolves only the agents of refs whose topic inherits access', async () => {
    canPerformActionMock.mockResolvedValue(true);
    const decided = [
      {
        agentId: 'agent-public',
        topic: topicRow({ agentId: 'agent-public', visibility: 'public' }),
      },
      {
        agentId: 'agent-private',
        topic: topicRow({ agentId: 'agent-private', visibility: 'private' }),
      },
    ];
    const inherited = { agentId: 'agent-1', topic: topicRow() };

    const visible = await createConversationViewFilter(baseCtx(createDb([])), [
      ...decided,
      inherited,
    ]);

    expect(getResourceMetaMock.mock.calls.map(([, , id]) => id)).toEqual(['agent-1']);
    expect(visible(decided[0])).toBe(true);
    expect(visible(decided[1])).toBe(false);
    expect(visible(inherited)).toBe(true);
  });

  it('reads no grants when every ref is decided by its own topic', async () => {
    const ref = { agentId: 'agent-1', topic: topicRow({ visibility: 'public' }) };

    const visible = await createConversationViewFilter(baseCtx(createDb([])), [ref]);

    expect(resolveGrantsMock).not.toHaveBeenCalled();
    expect(getResourceMetaMock).not.toHaveBeenCalled();
    expect(visible(ref)).toBe(true);
  });

  it('uses the row a session-only topic ref carries instead of reading the topic again', async () => {
    canPerformActionMock.mockResolvedValue(true);
    const readTables: unknown[] = [];
    const db = {
      select: vi.fn(() => ({
        from: (table: unknown) => {
          readTables.push(table);
          return {
            where: async () =>
              table === agentsToSessions ? [{ agentId: 'agent-from-session' }] : [],
          };
        },
      })),
    } as any;
    const ref = topicViewRef(topicRow({ agentId: null, sessionId: 'session-1' }));

    const visible = await createConversationViewFilter(baseCtx(db), [ref]);

    // The only read left is resolving the legacy session to its agent.
    expect(readTables).toEqual([agentsToSessions]);
    expect(getResourceMetaMock).toHaveBeenCalledWith(db, 'agent', 'agent-from-session');
    expect(visible(ref)).toBe(true);
  });

  it('reads the topic-only refs that carry no row in one query', async () => {
    canPerformActionMock.mockResolvedValue(true);
    const db = createDb([
      [topicRow({ id: 'topic-a' }), topicRow({ id: 'topic-b', visibility: 'private' })],
    ]);

    const visible = await createConversationViewFilter(baseCtx(db), [
      { topicId: 'topic-a' },
      { topicId: 'topic-b' },
    ]);

    expect(db.select).toHaveBeenCalledTimes(1);
    expect(visible({ topicId: 'topic-a' })).toBe(true);
    expect(visible({ topicId: 'topic-b' })).toBe(false);
  });
});

describe('canViewTopic', () => {
  it("is false for a topic under another member's private agent", async () => {
    assertActionMock.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN' }));

    await expect(canViewTopic(baseCtx(createDb([])), topicRow())).resolves.toBe(false);
  });

  it('is true when the agent grants view access', async () => {
    await expect(canViewTopic(baseCtx(createDb([])), topicRow())).resolves.toBe(true);
    expect(assertActionMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'view', resourceId: 'agent-1', workspaceId: 'ws-1' }),
    );
  });

  it('decides a group topic by the group', async () => {
    assertActionMock.mockImplementation(async ({ resourceType }) => {
      if (resourceType === 'agentGroup') throw new TRPCError({ code: 'FORBIDDEN' });
    });

    await expect(
      canViewTopic(baseCtx(createDb([])), topicRow({ agentId: null, groupId: 'group-1' })),
    ).resolves.toBe(false);
  });

  it("passes a personal topic reached through the caller's personal scope", async () => {
    await expect(
      canViewTopic(baseCtx(createDb([])), topicRow({ userId: 'user-1', workspaceId: null })),
    ).resolves.toBe(true);
    expect(assertActionMock).not.toHaveBeenCalled();
  });

  it("fails closed on a topic of a workspace other than the caller's", async () => {
    await expect(
      canViewTopic(baseCtx(createDb([])), topicRow({ visibility: 'public', workspaceId: 'ws-2' })),
    ).resolves.toBe(false);
  });

  it('rethrows unexpected errors instead of hiding them as a refusal', async () => {
    assertActionMock.mockRejectedValue(new Error('db down'));

    await expect(canViewTopic(baseCtx(createDb([])), topicRow())).rejects.toThrow('db down');
  });
});
