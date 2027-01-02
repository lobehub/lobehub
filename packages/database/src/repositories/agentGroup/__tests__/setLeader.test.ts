// @vitest-environment node
import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { ChatGroupModel } from '../../../models/chatGroup';
import { agents, chatGroups, chatGroupsAgents, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentGroupRepository } from '../index';

const userId = 'set-leader-user';
const serverDB: LobeChatDatabase = await getTestDB();
const repo = new AgentGroupRepository(serverDB, userId);
const model = new ChatGroupModel(serverDB, userId);

const roleOf = async (groupId: string, agentId: string) => {
  const [row] = await serverDB
    .select()
    .from(chatGroupsAgents)
    .where(and(eq(chatGroupsAgents.chatGroupId, groupId), eq(chatGroupsAgents.agentId, agentId)));
  return row?.role;
};

const exists = async (id: string) =>
  (await serverDB.select({ id: agents.id }).from(agents).where(eq(agents.id, id))).length === 1;

/** A group with its synthetic leader, a linked agent and a member built for it. */
const createGroup = async () => {
  const { group, supervisorAgentId } = await repo.createGroupWithSupervisor({ title: 'Weekly' }, [
    'editor',
    'built-in-group',
  ]);
  return { groupId: group.id, systemLeaderId: supervisorAgentId };
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values([
    { id: 'editor', slug: 'my-editor', title: 'Editor', userId, virtual: false },
    { id: 'outsider', title: 'Outsider', userId, virtual: false },
    { id: 'built-in-group', title: 'Built for the group', userId, virtual: true },
    { id: 'elsewhere', title: 'Built for another group', userId, virtual: true },
  ]);
});

describe('setLeader', () => {
  it('puts a standalone agent in charge and hides the synthetic leader', async () => {
    const { groupId, systemLeaderId } = await createGroup();
    await repo.setLeader(groupId, 'outsider');

    const detail = await repo.findByIdWithAgents(groupId);
    expect(detail?.supervisorAgentId).toBe('outsider');
    expect(detail?.agents.map((agent) => agent.id)).not.toContain(systemLeaderId);
    expect(detail?.agents.filter((agent) => agent.isSupervisor)).toHaveLength(1);
    const roster = await model.getGroupAgentsWithMeta(groupId);
    expect(roster.map((row) => row.agentId)).not.toContain(systemLeaderId);
    expect((await model.getGroupAgents(groupId)).map((row) => row.agentId)).not.toContain(
      systemLeaderId,
    );
  });

  it('leaves the slug of a standalone agent alone', async () => {
    const { groupId } = await createGroup();
    const before = await repo.findByIdWithAgents(groupId);
    expect(before?.agents.find((agent) => agent.isSupervisor)?.slug).toBe(
      BUILTIN_AGENT_SLUGS.groupSupervisor,
    );
    await repo.setLeader(groupId, 'editor');
    const after = await repo.findByIdWithAgents(groupId);
    expect(after?.agents.find((agent) => agent.isSupervisor)?.slug).toBe('my-editor');
  });

  it('keeps a former leader as a member and brings the same synthetic leader back', async () => {
    const { groupId, systemLeaderId } = await createGroup();
    await repo.setLeader(groupId, 'outsider');
    await repo.setLeader(groupId, 'editor');
    expect(await roleOf(groupId, 'outsider')).toBe('participant');
    expect(await roleOf(groupId, systemLeaderId)).toBe('standby');

    await expect(repo.setLeader(groupId, null)).resolves.toEqual({ leaderAgentId: systemLeaderId });
    const detail = await repo.findByIdWithAgents(groupId);
    expect(detail?.supervisorAgentId).toBe(systemLeaderId);
    expect(detail?.agents.map((agent) => agent.id).sort()).toEqual(
      ['built-in-group', 'editor', 'outsider', systemLeaderId].sort(),
    );
  });

  it('lets a member built for the group lead it, but not one built for another group', async () => {
    const { groupId, systemLeaderId } = await createGroup();
    await repo.setLeader(groupId, 'built-in-group');
    expect((await repo.findByIdWithAgents(groupId))?.supervisorAgentId).toBe('built-in-group');
    await repo.setLeader(groupId, null);
    expect(await roleOf(groupId, 'built-in-group')).toBe('participant');
    expect(await roleOf(groupId, systemLeaderId)).toBe('supervisor');

    await expect(repo.setLeader(groupId, 'elsewhere')).rejects.toThrow('another group');
  });

  it('lets one agent lead several groups', async () => {
    const first = await createGroup();
    const second = await repo.createGroupWithSupervisor({ title: 'Other' });
    await repo.setLeader(first.groupId, 'outsider');
    await repo.setLeader(second.group.id, 'outsider');
    expect((await repo.findByIdWithAgents(first.groupId))?.supervisorAgentId).toBe('outsider');
    expect((await repo.findByIdWithAgents(second.group.id))?.supervisorAgentId).toBe('outsider');
  });

  it('does not delete a standalone leader with the group, only what was built for it', async () => {
    const { groupId, systemLeaderId } = await createGroup();
    await repo.setLeader(groupId, 'outsider');
    await repo.deleteGroup(groupId);
    expect(await exists('outsider')).toBe(true);
    expect(await exists('editor')).toBe(true);
    expect(await exists(systemLeaderId)).toBe(false);
    expect(await exists('built-in-group')).toBe(false);
  });

  it('falls back to the synthetic leader when the agent in charge is deleted', async () => {
    const { groupId, systemLeaderId } = await createGroup();
    await repo.setLeader(groupId, 'outsider');
    await serverDB.delete(agents).where(eq(agents.id, 'outsider'));
    const detail = await repo.findByIdWithAgents(groupId);
    expect(detail?.supervisorAgentId).toBe(systemLeaderId);
    expect(await roleOf(groupId, systemLeaderId)).toBe('supervisor');
  });

  it('refuses a private leader for a group others can open', async () => {
    const { groupId } = await createGroup();
    await serverDB.update(agents).set({ visibility: 'private' }).where(eq(agents.id, 'outsider'));
    await expect(repo.setLeader(groupId, 'outsider')).rejects.toThrow('private agent');
  });

  it('duplicates a group with the same standalone leader and its own copies in the flow', async () => {
    const { groupId } = await createGroup();
    await repo.setLeader(groupId, 'outsider');
    await model.mergeConfig(groupId, {
      flow: {
        steps: [
          {
            agentIds: ['editor', 'built-in-group'],
            id: 'draft',
            title: 'Draft',
            type: 'agents',
          },
        ],
      },
    });

    const copy = await repo.duplicate(groupId);
    expect(copy?.supervisorAgentId).toBe('outsider');
    const [group] = await serverDB
      .select()
      .from(chatGroups)
      .where(eq(chatGroups.id, copy!.groupId));
    const [editor, built] = group.config!.flow!.steps[0].agentIds!;
    expect(editor).toBe('editor');
    expect(built).not.toBe('built-in-group');
    expect(await roleOf(copy!.groupId, built)).toBe('participant');
  });
});

describe('mergeConfig', () => {
  it('changes the named keys only', async () => {
    const { groupId } = await createGroup();
    await model.update(groupId, { config: { openingMessage: 'hi' } });
    await model.mergeConfig(groupId, { limits: { maxCost: 1 } });
    await model.mergeConfig(groupId, { flow: { steps: [] } });
    expect((await model.findById(groupId))?.config).toEqual({
      flow: { steps: [] },
      limits: { maxCost: 1 },
      openingMessage: 'hi',
    });
  });
});
