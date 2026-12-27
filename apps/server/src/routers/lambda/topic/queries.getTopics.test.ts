// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, chatGroups, topics, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as WorkspacePermission from '@/server/services/workspacePermission';

import { cleanupTestUser, createTestUser } from '../__tests__/integration/setup';

// Every member holds the workspace's capabilities, so only a resource's own visibility can refuse.
vi.mock('@/server/services/workspacePermission', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspacePermission>()),
  getWorkspaceScopedPermissionMatches: vi.fn(async () => ({
    hasAllScope: true,
    hasOwnerScope: true,
  })),
  resolveWorkspaceGrantedPermissions: vi.fn(async () => []),
}));

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const { recentRouter } = await import('../recent');
const { topicRouter } = await import('./index');

/** A member once rebuilt the ids of others' private agents from the workspace-wide topic list. */
describe('topic.getTopics keeps private agents of other members hidden', () => {
  let ownerId: string;
  let memberId: string;
  let workspaceId: string;
  let privateAgentId: string;
  let sharedAgentId: string;
  let privateGroupId: string;

  const caller = (userId: string) => topicRouter.createCaller({ userId, workspaceId } as any);
  const byId = (items: any[], id: string) => items.find((item) => item.id === `${id}-${ownerId}`);

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    memberId = await createTestUser(testDB);
    workspaceId = `ws-list-${ownerId}`;
    privateAgentId = `agt-private-${ownerId}`;
    sharedAgentId = `agt-shared-${ownerId}`;
    privateGroupId = `cg-private-${ownerId}`;
    await testDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });
    const scope = { userId: ownerId, workspaceId };
    await testDB.insert(agents).values([
      { ...scope, id: privateAgentId, visibility: 'private' },
      { ...scope, id: sharedAgentId, visibility: 'public' },
    ]);
    await testDB.insert(chatGroups).values({ ...scope, id: privateGroupId, visibility: 'private' });
    await testDB.insert(topics).values([
      {
        ...scope,
        agentId: privateAgentId,
        id: `secret-${ownerId}`,
        metadata: { boundDeviceId: 'device-secret' },
        title: 'secret plan',
      },
      { ...scope, groupId: privateGroupId, id: `group-${ownerId}`, title: 'secret group' },
      {
        ...scope,
        agentId: sharedAgentId,
        id: `build-${ownerId}`,
        metadata: {
          boundDeviceId: 'device-shared',
          credentialAllowances: {
            [privateAgentId]: { TOKEN: { allowedAt: '2026-12-01T00:00:00Z' } },
          } as any,
          credentialRequests: [{ agentId: privateAgentId, id: 'card', keys: ['TOKEN'] }] as any,
          editingAgentId: privateAgentId,
          editingGroupId: privateGroupId,
          openedBy: { agentId: privateAgentId, at: '2026-12-01T00:00:00Z', topicId: 'tpc-parent' },
        },
        title: 'shared build',
      },
      {
        agentId: sharedAgentId,
        id: `mine-${ownerId}`,
        metadata: { boundDeviceId: 'device-mine', editingAgentId: sharedAgentId },
        title: 'mine',
        userId: memberId,
        workspaceId,
      },
    ]);
  });

  afterEach(async () => {
    await testDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await cleanupTestUser(testDB, ownerId);
    await cleanupTestUser(testDB, memberId);
  });

  it('lists the workspace without them, by row and by metadata', async () => {
    const result = await caller(memberId).getTopics({});

    expect(result.total).toBe(2);
    expect(result.items).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain(privateAgentId);
    expect(byId(result.items, 'build').metadata).toBeNull();
    expect(byId(result.items, 'mine').metadata).toMatchObject({
      boundDeviceId: 'device-mine',
      editingAgentId: sharedAgentId,
    });
  });

  it('keeps run state in one agent’s list and removes only the hidden references', async () => {
    const member = caller(memberId);
    const { items } = await member.getTopics({ agentId: sharedAgentId });
    const visible = {
      boundDeviceId: 'device-shared',
      credentialAllowances: {},
      credentialRequests: [],
      openedBy: { at: '2026-12-01T00:00:00Z', topicId: 'tpc-parent' },
    };

    expect(byId(items, 'build').metadata).toEqual(visible);
    expect((await member.getTopicDetail({ id: `build-${ownerId}` }))?.metadata).toEqual(visible);
    expect(byId(await member.queryTopics(), 'build').metadata).toEqual(visible);
    const { topic } = await member.getTopicTranscript({ topicId: `build-${ownerId}` });
    expect(topic.metadata).toEqual(visible);

    const recents = await recentRouter
      .createCaller({ userId: memberId, workspaceId } as any)
      .getAll();
    expect(byId(recents, 'build').metadata).toEqual(visible);
    expect(JSON.stringify(recents)).not.toContain(privateAgentId);
  });

  it('refuses the topics of a private group', async () => {
    await expect(caller(memberId).getTopics({ groupId: privateGroupId })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('changes nothing for the owner', async () => {
    const own = caller(ownerId);

    const everything = await own.getTopics({});
    expect(everything.total).toBe(3);
    expect(byId(everything.items, 'secret').metadata).toEqual({ boundDeviceId: 'device-secret' });
    expect((await own.getTopics({ agentId: privateAgentId })).total).toBe(1);
    expect((await own.getTopics({ groupId: privateGroupId })).total).toBe(1);
    expect(
      byId((await own.getTopics({ agentId: sharedAgentId })).items, 'build').metadata,
    ).toMatchObject({ editingAgentId: privateAgentId, editingGroupId: privateGroupId });
  });
});
