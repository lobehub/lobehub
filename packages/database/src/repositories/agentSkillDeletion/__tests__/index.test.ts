// @vitest-environment node
import type { SkillManifest } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agents,
  agentSkills,
  agentSkillVersions,
  globalFiles,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentSkillDeletionRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();

const owner = 'skill-delete-owner';
const teammate = 'skill-delete-teammate';
const workspaceId = 'ws-skill-delete';
const manifest: SkillManifest = { description: 'd', name: 'n' };

const addSkill = async (
  userId: string,
  identifier: string,
  name: string,
  workspace?: string,
  ownerAgentId?: string,
) => {
  const [row] = await serverDB
    .insert(agentSkills)
    .values({
      description: name,
      identifier,
      manifest,
      name,
      ownerAgentId,
      source: 'user',
      userId,
      workspaceId: workspace,
    })
    .returning();
  return row.id;
};

const addAgent = async (userId: string, plugins: unknown[], workspace?: string) => {
  const [row] = await serverDB
    .insert(agents)
    .values({ plugins: plugins as never, userId, workspaceId: workspace })
    .returning();
  return row;
};

const deleteSkill = (userId: string, id: string, workspace?: string) =>
  new AgentSkillDeletionRepository(serverDB, userId, workspace).deleteSkill(id);

const pluginsOf = async (id: string) =>
  (await serverDB.query.agents.findFirst({ where: eq(agents.id, id) }))?.plugins;

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: owner }, { id: teammate }]);
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'Skill delete', primaryOwnerId: owner, slug: workspaceId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentSkillDeletionRepository.deleteSkill clears agent settings for the skill', () => {
  it("removes the skill from the owner's agents, in either entry form, and keeps the rest", async () => {
    const id = await addSkill(owner, 'user.removed', 'Removed');
    const agent = await addAgent(owner, [
      { identifier: 'user.removed', mode: 'auto' },
      'user.removed',
      { identifier: 'web-search', mode: 'pinned' },
    ]);
    const othersAgent = await addAgent(teammate, [{ identifier: 'user.removed', mode: 'auto' }]);

    await expect(deleteSkill(owner, id)).resolves.toEqual({ droppedZips: [], success: true });

    expect(await pluginsOf(agent.id)).toEqual([{ identifier: 'web-search', mode: 'pinned' }]);
    // Another user's agent is outside the scope.
    expect(await pluginsOf(othersAgent.id)).toEqual([{ identifier: 'user.removed', mode: 'auto' }]);
    // Clearing a reference is not an edit: the agent keeps its place in recent lists.
    const after = await serverDB.query.agents.findFirst({ where: eq(agents.id, agent.id) });
    expect(after?.updatedAt).toEqual(agent.updatedAt);
  });

  it("keeps the workspace's settings while a member's copy of the skill remains", async () => {
    const ownersCopy = await addSkill(owner, 'market.shared', 'Shared', workspaceId);
    const teammatesCopy = await addSkill(teammate, 'market.shared', 'Shared copy', workspaceId);
    const agent = await addAgent(
      teammate,
      [{ identifier: 'market.shared', mode: 'auto' }],
      workspaceId,
    );
    const personal = await addAgent(owner, [{ identifier: 'market.shared', mode: 'auto' }]);

    await deleteSkill(owner, ownersCopy, workspaceId);
    expect(await pluginsOf(agent.id)).toEqual([{ identifier: 'market.shared', mode: 'auto' }]);

    await deleteSkill(teammate, teammatesCopy, workspaceId);
    expect(await pluginsOf(agent.id)).toEqual([]);
    // The owner's personal space is a different scope.
    expect(await pluginsOf(personal.id)).toEqual([{ identifier: 'market.shared', mode: 'auto' }]);
  });

  it("keeps the settings while an agent's own skill with the identifier remains", async () => {
    const agent = await addAgent(owner, [{ identifier: 'user.both', mode: 'auto' }]);
    const librarySkill = await addSkill(owner, 'user.both', 'Both');
    await addSkill(owner, 'user.both', 'Both', undefined, agent.id);

    await expect(deleteSkill(owner, librarySkill)).resolves.toEqual({
      droppedZips: [],
      success: true,
    });
    expect(await pluginsOf(agent.id)).toEqual([{ identifier: 'user.both', mode: 'auto' }]);
  });

  it('keeps the settings while a trashed copy can still be restored', async () => {
    const agent = await addAgent(owner, [{ identifier: 'user.trashed', mode: 'auto' }]);
    const live = await addSkill(owner, 'user.trashed', 'Live');
    const trashed = await addSkill(owner, 'user.trashed', 'Trashed');
    await serverDB.update(agentSkills).set({ isDeleted: true }).where(eq(agentSkills.id, trashed));

    await expect(deleteSkill(owner, live)).resolves.toEqual({ droppedZips: [], success: true });
    expect(await pluginsOf(agent.id)).toEqual([{ identifier: 'user.trashed', mode: 'auto' }]);
  });

  it('changes nothing when the skill is not in scope', async () => {
    const id = await addSkill(teammate, 'user.not-mine', 'Not mine');
    const agent = await addAgent(teammate, [{ identifier: 'user.not-mine', mode: 'auto' }]);

    await expect(deleteSkill(owner, id)).resolves.toEqual({ droppedZips: [], success: false });
    expect(await pluginsOf(agent.id)).toEqual([{ identifier: 'user.not-mine', mode: 'auto' }]);
  });

  it('names the packages its versions held, so they can be released', async () => {
    const id = await addSkill(owner, 'user.packaged', 'Packaged');
    const hashes = ['zip-a', 'zip-b'];
    await serverDB
      .insert(globalFiles)
      .values(
        hashes.map((hashId) => ({
          creator: owner,
          fileType: 'application/zip',
          hashId,
          size: 1,
          url: hashId,
        })),
      )
      .onConflictDoNothing();
    await serverDB.insert(agentSkillVersions).values(
      ['zip-a', 'zip-b', 'zip-b', null].map((zipFileHash, index) => ({
        content: '#',
        skillId: id,
        userId: owner,
        version: index + 1,
        zipFileHash,
      })),
    );

    const { droppedZips } = await deleteSkill(owner, id);

    expect(droppedZips.sort()).toEqual(hashes);
    await serverDB.delete(globalFiles).where(inArray(globalFiles.hashId, hashes));
  });
});
