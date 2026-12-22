// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { AgentDeletionRepository } from '../../repositories/agentDeletion';
import { AgentGroupRepository } from '../../repositories/agentGroup';
import {
  agents,
  agentsToSessions,
  chatGroups,
  chatGroupsAgents,
  sessions,
  topics,
  users,
  workspaces,
} from '../../schemas';
import {
  type DeletionScope,
  prepareLoopDeletion,
  registerLoopDeletion,
} from '../../utils/loopDeletion';
import { ChatGroupModel } from '../chatGroup';
import { SessionModel } from '../session';

const db = await getTestDB();
const userId = 'loop-delete-owner';
const other = 'loop-delete-neighbor';
const workspaceId = 'loop-delete-workspace';
const sessionsModel = new SessionModel(db, userId);
const deletion = new AgentDeletionRepository(db, userId);
const groups = new AgentGroupRepository(db, userId);
const events: DeletionScope[] = [];

beforeEach(async () => {
  events.length = 0;
  await db.insert(users).values([{ id: userId }, { id: other }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: workspaceId, slug: workspaceId, primaryOwnerId: userId });
  registerLoopDeletion(async (tx, scope) => {
    // Even the final chunk must be prepared before its sources disappear.
    if ('agentIds' in scope) {
      expect(
        await tx.select({ id: agents.id }).from(agents).where(inArray(agents.id, scope.agentIds)),
      ).toHaveLength(scope.agentIds.length);
    }
    if ('sessionIds' in scope) {
      expect(
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(inArray(sessions.id, scope.sessionIds)),
      ).toHaveLength(scope.sessionIds.length);
    }
    if ('groupIds' in scope) {
      expect(
        await tx
          .select({ id: chatGroups.id })
          .from(chatGroups)
          .where(inArray(chatGroups.id, scope.groupIds)),
      ).toHaveLength(scope.groupIds.length);
    }
    events.push(scope);
  });
});

afterEach(async () => {
  registerLoopDeletion();
  await db.delete(users).where(inArray(users.id, [userId, other]));
});

const seedSessions = async () => {
  await db.insert(agents).values([
    { id: 'linked', userId },
    { id: 'orphan', userId },
    { id: 'hidden', userId, isDeleted: true },
    { id: 'neighbor', userId: other },
    { id: 'team', userId, workspaceId },
  ]);
  await db.insert(sessions).values([
    { id: 's1', userId },
    { id: 's2', userId },
    { id: 'hidden-shell', userId },
    { id: 'foreign', userId: other },
    { id: 'team-shell', userId, workspaceId },
  ]);
  await db.insert(agentsToSessions).values([
    { agentId: 'linked', sessionId: 's1', userId },
    { agentId: 'linked', sessionId: 's2', userId },
    { agentId: 'orphan', sessionId: 's1', userId },
    { agentId: 'hidden', sessionId: 'hidden-shell', userId },
    { agentId: 'neighbor', sessionId: 'foreign', userId: other },
    { agentId: 'team', sessionId: 'team-shell', userId, workspaceId },
  ]);
  await db.insert(topics).values([
    { id: 'legacy', sessionId: 's1', userId },
    { id: 'kept', sessionId: 's2', userId },
  ]);
};

describe('permanent agent and legacy session deletion', () => {
  it('authorizes the agent before following links and cleans both of its real cascades', async () => {
    await seedSessions();
    await db.insert(agents).values({ id: 'builtin', slug: 'inbox', userId });
    // Even a malformed own link cannot authorize deleting a foreign agent.
    await db.insert(agentsToSessions).values({ agentId: 'neighbor', sessionId: 's1', userId });
    for (const id of ['neighbor', 'hidden', 'team', 'missing']) await deletion.deleteAgent(id);
    await expect(deletion.deleteAgent('builtin')).rejects.toThrow('builtin');
    expect(events).toEqual([]);
    await deletion.deleteAgent('orphan');
    expect(events).toEqual([{ sessionIds: ['s1'] }, { agentIds: ['orphan'] }]);
    expect(await db.query.topics.findFirst({ where: eq(topics.id, 'legacy') })).toBeUndefined();
    expect(await db.query.topics.findFirst({ where: eq(topics.id, 'kept') })).toBeDefined();
  });

  it('does not commit a session cascade if preparing the agent fails', async () => {
    await seedSessions();
    registerLoopDeletion(async (tx, scope) => {
      if (!('agentIds' in scope)) return;
      expect(await tx.select().from(sessions).where(eq(sessions.id, 's1'))).toHaveLength(0);
      throw new Error('unavailable');
    });
    await expect(deletion.deleteAgent('orphan')).rejects.toThrow('unavailable');
    expect(await db.query.topics.findFirst({ where: eq(topics.id, 'legacy') })).toBeDefined();
    expect(
      await db.query.agentsToSessions.findFirst({ where: eq(agentsToSessions.agentId, 'orphan') }),
    ).toBeDefined();
  });

  it('locks and batches only the authorized subset, including the last partial page', async () => {
    const ids = Array.from({ length: 259 }, (_, i) => 'bulk-' + String(i).padStart(3, '0'));
    await db
      .insert(agents)
      .values([
        ...ids.map((id) => ({ id, slug: id, userId, virtual: true })),
        { id: 'other', userId: other },
        { id: 'bin', isDeleted: true, userId },
      ]);
    await deletion.batchDelete(['other', 'bin', ...ids, 'missing', ids[0]]);
    expect(events).toEqual([{ agentIds: ids.slice(0, 256) }, { agentIds: ids.slice(256) }]);
    expect(
      await db.select({ id: agents.id }).from(agents).where(inArray(agents.id, ids)),
    ).toHaveLength(0);
  });

  it('locks visible sessions before unlinking and leaves a shared agent live', async () => {
    await seedSessions();
    await sessionsModel.delete('foreign');
    await sessionsModel.delete('team-shell');
    await sessionsModel.delete('hidden-shell');
    expect(events).toEqual([]);
    expect(
      (await sessionsModel.batchDelete(['s1', 'foreign', 'hidden-shell', 's1'])).orphanedAgentIds,
    ).toEqual(['orphan']);
    expect(events).toEqual([{ sessionIds: ['s1'] }, { agentIds: ['orphan'] }]);
    expect((await sessionsModel.delete('s2')).orphanedAgentIds).toEqual(['linked']);
    expect(events.slice(2)).toEqual([{ sessionIds: ['s2'] }, { agentIds: ['linked'] }]);
  });

  it('deletes only the visible personal sessions and agents on deleteAll', async () => {
    await seedSessions();
    await sessionsModel.deleteAll();
    expect(events).toEqual([{ sessionIds: ['s1', 's2'] }, { agentIds: ['linked', 'orphan'] }]);
    expect(
      await db.query.sessions.findFirst({ where: eq(sessions.id, 'hidden-shell') }),
    ).toBeDefined();
    expect(await db.query.agents.findFirst({ where: eq(agents.id, 'team') })).toBeDefined();
  });

  it('does not report unauthorized or still-linked orphans to permission cleanup', async () => {
    await seedSessions();
    await db.insert(agents).values({ id: 'free', userId });
    const ids = await db.transaction((tx) =>
      sessionsModel.clearOrphanAgent(['neighbor', 'free', 'linked', 'team', 'free', 'hidden'], tx),
    );
    expect(ids).toEqual(['free']);
    expect(events).toEqual([{ agentIds: ['free'] }]);
  });

  it.runIf(process.env.TEST_SERVER_DB === '1')(
    'serializes concurrent unlinks of two shells sharing an agent',
    async () => {
      await seedSessions();
      const results = await Promise.all([sessionsModel.delete('s1'), sessionsModel.delete('s2')]);
      expect(results.flatMap((r) => r.orphanedAgentIds).sort()).toEqual(['linked', 'orphan']);
      expect(events.flatMap((item) => ('agentIds' in item ? item.agentIds : [])).sort()).toEqual([
        'linked',
        'orphan',
      ]);
    },
  );
});

const seedGroups = async () => {
  await db.insert(chatGroups).values([
    { id: 'g1', title: 'ours', userId },
    { id: 'g2', title: 'other', userId: other },
    { id: 'g3', title: 'also ours', userId },
  ]);
  await db.insert(agents).values([
    { id: 'owned', virtual: true, userId },
    { id: 'linked', userId },
    { id: 'builtin', slug: 'inbox', virtual: true, userId },
    { id: 'foreign', virtual: true, userId: other },
    { id: 'team', virtual: true, userId, workspaceId },
  ]);
  await db.insert(chatGroupsAgents).values(
    ['owned', 'linked', 'builtin', 'foreign', 'team'].map((agentId) => ({
      agentId,
      chatGroupId: 'g1',
      userId,
    })),
  );
  await db.insert(topics).values({ id: 'group-topic', groupId: 'g1', userId });
};

describe('group cascades', () => {
  it('retains referenced, builtin and cross-scope agents even on a malformed roster', async () => {
    await seedGroups();
    await expect(groups.deleteGroup('g2')).rejects.toThrow('access denied');
    expect(events).toEqual([]);
    expect((await groups.deleteGroup('g1')).deletedOwnedAgentIds).toEqual(['owned']);
    expect(events).toEqual([{ groupIds: ['g1'] }, { agentIds: ['owned'] }]);
    expect(await db.query.agents.findFirst({ where: eq(agents.id, 'team') })).toBeDefined();
    expect(
      await db.query.topics.findFirst({ where: eq(topics.id, 'group-topic') }),
    ).toBeUndefined();
  });

  it('collects group sources once when deleting all groups', async () => {
    await seedGroups();
    await groups.deleteAllGroups();
    expect(events).toEqual([{ groupIds: ['g1', 'g3'] }, { agentIds: ['owned'] }]);
    expect(await db.query.chatGroups.findFirst({ where: eq(chatGroups.id, 'g2') })).toBeDefined();
  });

  it('does not schedule a mere unlink, and cleans a removed owned member only once', async () => {
    await seedGroups();
    await groups.removeAgentsFromGroup('g1', ['linked', 'builtin']);
    await groups.removeAgentsFromGroup('g1', ['foreign'], false);
    expect(events).toEqual([]);
    await groups.removeAgentsFromGroup('g1', ['owned', 'team']);
    await groups.removeAgentsFromGroup('g1', ['owned']);
    expect(events).toEqual([{ agentIds: ['owned'] }]);
    expect(await db.query.topics.findFirst({ where: eq(topics.id, 'group-topic') })).toBeDefined();
  });

  it('covers direct model deletion without dropping surviving group agents', async () => {
    await seedGroups();
    const model = new ChatGroupModel(db, userId);
    await model.delete('g1');
    await model.deleteAll();
    expect(events).toEqual([{ groupIds: ['g1'] }, { groupIds: ['g3'] }]);
    expect(await db.query.agents.findFirst({ where: eq(agents.id, 'owned') })).toBeDefined();
  });
});

it('bounds a multi-account deletion and preserves the single-user contract', async () => {
  const userIds = Array.from({ length: 500 }, (_, i) => 'user-' + i);
  await db.transaction(async (tx) => {
    await prepareLoopDeletion(tx, { userIds: [...userIds, userIds[0]] });
    await prepareLoopDeletion(tx, { userIds: [] });
    await prepareLoopDeletion(tx, { userId });
  });
  expect(events).toEqual([
    { userIds: userIds.slice(0, 256) },
    { userIds: userIds.slice(256) },
    { userId },
  ]);
});
