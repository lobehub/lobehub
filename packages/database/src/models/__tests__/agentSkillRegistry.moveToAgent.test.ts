// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agents,
  agentShares,
  agentSkillBindings,
  agentSkills,
  agentSkillVersions,
  globalFiles,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';
import { AgentSkillModel } from '../agentSkill';
import { AgentSkillRegistryModel } from '../agentSkillRegistry';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'move-skill-user';
const memberId = 'move-skill-member';
const workspaceId = 'move-skill-workspace';
const agentA = 'move-skill-agent-a';
const agentB = 'move-skill-agent-b';
const MARKET_ID = 'lobehub-papercraft';
const OWN_ID = 'agent-skills:papercraft';
const ZIP = 'a'.repeat(64);

const registry = new AgentSkillRegistryModel(serverDB, userId);
const inWorkspace = (user = userId) => new AgentSkillRegistryModel(serverDB, user, workspaceId);

const resources = {
  'assets/gallery/01.jpg': { fileHash: 'jpg-hash', size: 210_000 },
  'references/gallery.md': { fileHash: 'md-hash', size: 1200 },
};
const manifest = { description: 'Paper pop-up books', name: 'papercraft', version: '1.2.0' };

const install = async (scope: { userId?: string; workspaceId?: string } = {}) =>
  new AgentSkillModel(serverDB, scope.userId ?? userId, scope.workspaceId).create({
    content: '# Papercraft',
    description: manifest.description,
    identifier: MARKET_ID,
    manifest,
    name: 'papercraft',
    resources,
    source: 'market',
    visibility: 'public',
    zipFileHash: ZIP,
  });

const move = (skillId: string, model = registry, visibility: 'private' | 'public' = 'private') =>
  model.moveToAgent({
    agentId: agentA,
    identifier: (name) => `agent-skills:${name}`,
    skillId,
    visibility,
  });

const rowOf = async (id: string) =>
  (await serverDB.select().from(agentSkills).where(eq(agentSkills.id, id)))[0];
const pluginsOf = async (id: string) =>
  (await serverDB.select({ plugins: agents.plugins }).from(agents).where(eq(agents.id, id)))[0]
    .plugins;
const shareOf = async (agentId: string) =>
  (await serverDB.select().from(agentShares).where(eq(agentShares.agentId, agentId)))[0]
    .shareConfig;

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: memberId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'Team', primaryOwnerId: userId, slug: workspaceId });
  await serverDB
    .insert(globalFiles)
    .values({ creator: userId, fileType: 'application/zip', hashId: ZIP, size: 1, url: 'x.zip' });
  await serverDB.insert(agents).values([
    { id: agentA, plugins: ['web', { identifier: MARKET_ID, mode: 'pinned' }], userId },
    { id: agentB, title: 'Story teller', userId },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

describe('moveToAgent', () => {
  it('hands the row to the agent with its package and history as they were', async () => {
    const skill = await install();
    await registry.bind({ agentId: agentA, skillId: skill.id });
    const before = await serverDB
      .select()
      .from(agentSkillVersions)
      .where(eq(agentSkillVersions.skillId, skill.id));

    expect(await move(skill.id)).toMatchObject({
      skill: { id: skill.id, identifier: OWN_ID, ownerAgentId: agentA, visibility: 'private' },
    });

    expect(await rowOf(skill.id)).toMatchObject({
      content: '# Papercraft',
      latestVersion: 1,
      manifest,
      resources,
      source: 'market',
      userId,
      zipFileHash: ZIP,
    });
    expect(
      await serverDB
        .select()
        .from(agentSkillVersions)
        .where(eq(agentSkillVersions.skillId, skill.id)),
    ).toEqual(before);

    // Gone from the library, still there for the agent's runs.
    expect((await new AgentSkillModel(serverDB, userId).findAll()).data).toEqual([]);
    const forAgent = new AgentSkillModel(serverDB, userId, undefined, agentA);
    expect((await forAgent.findByName('papercraft'))?.id).toBe(skill.id);
    expect(await registry.listBindings(agentA)).toEqual([]);
    expect(await pluginsOf(agentA)).toEqual(['web']);
  });

  it('comes back from promoteToLibrary as it was, still on for the agent', async () => {
    const skill = await install();
    const before = await rowOf(skill.id);
    await move(skill.id);

    await registry.promoteToLibrary(agentA, skill.id, 'public');

    const touched = { accessedAt: expect.any(Date), updatedAt: expect.any(Date) };
    expect(await rowOf(skill.id)).toEqual({ ...before, ...touched });
    expect(await pluginsOf(agentA)).toEqual(['web', { identifier: MARKET_ID, mode: 'pinned' }]);
    expect((await registry.listBindings(agentA)).map((b) => b.skillId)).toEqual([skill.id]);
  });

  it('keeps the source a skill already had through the round trip', async () => {
    const skill = await install();
    const fork = { identifier: 'upstream', kind: 'market' as const, version: '1' };
    await serverDB
      .update(agentSkills)
      .set({ forkedFrom: fork })
      .where(eq(agentSkills.id, skill.id));

    await move(skill.id);
    expect((await rowOf(skill.id)).forkedFrom).toEqual({
      identifier: MARKET_ID,
      kind: 'library',
      previous: fork,
    });
    await registry.promoteToLibrary(agentA, skill.id, 'private');
    expect((await rowOf(skill.id)).forkedFrom).toEqual(fork);
  });

  it('keeps what the share opens and what it withholds, both ways', async () => {
    const skill = await install();
    await serverDB.insert(agentShares).values({
      agentId: agentA,
      shareConfig: { declinedGrantIds: [MARKET_ID, 'other'], skillGrants: ['first', MARKET_ID] },
    });

    await move(skill.id);
    expect(await shareOf(agentA)).toEqual({
      declinedGrantIds: [OWN_ID, 'other'],
      skillGrants: ['first', OWN_ID],
    });

    await registry.promoteToLibrary(agentA, skill.id, 'private');
    expect(await shareOf(agentA)).toEqual({
      declinedGrantIds: [MARKET_ID, 'other'],
      skillGrants: ['first', MARKET_ID],
    });
  });

  it.each([
    ['a legacy bare entry', MARKET_ID],
    ['a pinned entry', { identifier: MARKET_ID, mode: 'pinned' as const }],
    ['an on-demand entry', { identifier: MARKET_ID, mode: 'auto' as const }],
  ])('refuses while another agent has it on through %s, and writes nothing', async (_, entry) => {
    const skill = await install();
    await registry.bind({ agentId: agentA, skillId: skill.id });
    await serverDB
      .update(agents)
      .set({ plugins: [entry] })
      .where(eq(agents.id, agentB));
    const before = await rowOf(skill.id);

    expect(await move(skill.id)).toEqual({
      blocker: {
        agents: [expect.objectContaining({ id: agentB, name: 'Story teller' })],
        hidden: 0,
        kind: 'in-use',
      },
    });

    expect(await rowOf(skill.id)).toEqual(before);
    expect(await pluginsOf(agentB)).toEqual([entry]);
    expect(await pluginsOf(agentA)).toHaveLength(2);
    expect(await registry.listBindings(agentA)).toHaveLength(1);
  });

  it('is not held up by an agent that turned it off, was trashed or runs elsewhere', async () => {
    const skill = await install();
    await registry.bind({ agentId: agentB, skillId: skill.id });
    await serverDB
      .update(agents)
      .set({ plugins: [{ identifier: MARKET_ID, mode: 'disabled' }] })
      .where(eq(agents.id, agentB));
    await serverDB.insert(agents).values([
      { id: 'move-skill-trashed', isDeleted: true, plugins: [MARKET_ID], userId },
      {
        agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } as never,
        id: 'move-skill-external',
        plugins: [MARKET_ID],
        userId,
      },
    ]);

    expect(await move(skill.id)).toHaveProperty('skill');
  });

  it('refuses while only the visitors of another agent’s live share use it', async () => {
    const skill = await install();
    const [share] = await serverDB
      .insert(agentShares)
      .values({ agentId: agentB, shareConfig: { skillGrants: [MARKET_ID] }, visibility: 'link' })
      .returning();
    const setShare = (visibility: 'card' | 'private') =>
      serverDB.update(agentShares).set({ visibility }).where(eq(agentShares.id, share.id));
    const blocked = {
      blocker: {
        agents: [expect.objectContaining({ id: agentB, visitorsOnly: true })],
        hidden: 0,
        kind: 'in-use',
      },
    };

    expect(await move(skill.id)).toEqual(blocked);
    await setShare('card');
    expect(await move(skill.id)).toEqual(blocked);
    expect((await rowOf(skill.id)).ownerAgentId).toBeNull();

    // A paused share opens nothing to anyone.
    await setShare('private');
    expect(await move(skill.id)).toHaveProperty('skill');
  });

  it('is not held up by a share when the agent explicitly turned the skill off', async () => {
    const skill = await install();
    await serverDB
      .insert(agentShares)
      .values({ agentId: agentB, shareConfig: { skillGrants: [MARKET_ID] }, visibility: 'link' });
    await serverDB
      .update(agents)
      .set({ plugins: [{ identifier: MARKET_ID, mode: 'disabled' }] })
      .where(eq(agents.id, agentB));

    expect(await move(skill.id)).toHaveProperty('skill');
  });

  it('is not held up by an agent whose own skill of that name runs instead', async () => {
    const skill = await install();
    const own = await registry.createOwned({
      agentId: agentB,
      content: 'theirs',
      description: 'd',
      identifier: 'agent-skills:PaperCraft',
      manifest: { description: 'd', name: 'PaperCraft' },
      name: 'PaperCraft',
      resources: {},
      visibility: 'private',
    });
    await serverDB
      .update(agents)
      .set({ plugins: [MARKET_ID] })
      .where(eq(agents.id, agentB));
    await serverDB
      .insert(agentShares)
      .values({ agentId: agentB, shareConfig: { skillGrants: [MARKET_ID] }, visibility: 'link' });

    // In the recycle bin it no longer runs, so the library one does.
    const setTrashed = (isDeleted: boolean) =>
      serverDB.update(agentSkills).set({ isDeleted }).where(eq(agentSkills.id, own.id));
    await setTrashed(true);
    expect(await move(skill.id)).toMatchObject({ blocker: { kind: 'in-use' } });

    await setTrashed(false);
    expect(await move(skill.id)).toHaveProperty('skill');
  });

  it('refuses when the agent has a skill of that name, whatever its case', async () => {
    const skill = await install();
    await registry.createOwned({
      agentId: agentA,
      content: 'mine',
      description: 'd',
      identifier: 'agent-skills:PaperCraft',
      manifest: { description: 'd', name: 'PaperCraft' },
      name: 'PaperCraft',
      resources: {},
      visibility: 'private',
    });

    expect(await move(skill.id)).toEqual({ blocker: { kind: 'name-taken' } });
    expect((await rowOf(skill.id)).ownerAgentId).toBeNull();
  });

  it('rolls everything back when a later step fails', async () => {
    const skill = await install();
    await registry.bind({ agentId: agentA, skillId: skill.id });
    await serverDB
      .insert(agentShares)
      .values({ agentId: agentA, shareConfig: { skillGrants: [MARKET_ID] } });
    const before = await rowOf(skill.id);
    // The share is the last write: break it after the row, binding and plugins changed.
    vi.spyOn(
      registry as unknown as { renameSharedSkill: () => Promise<void> },
      'renameSharedSkill',
    ).mockRejectedValue(new Error('share write failed'));

    await expect(move(skill.id)).rejects.toThrow('share write failed');

    expect(await rowOf(skill.id)).toEqual(before);
    expect(await registry.listBindings(agentA)).toHaveLength(1);
    expect(await pluginsOf(agentA)).toHaveLength(2);
    expect(await shareOf(agentA)).toEqual({ skillGrants: [MARKET_ID] });
  });

  it('reaches neither another user’s skill nor one an agent already owns', async () => {
    const theirs = await install({ userId: memberId });
    expect(await move(theirs.id)).toBeUndefined();

    const mine = await install();
    await move(mine.id);
    expect(await move(mine.id)).toBeUndefined();
  });
});

describe('turning on a skill that became another agent’s own', () => {
  const agentModel = new AgentModel(serverDB, userId);

  it('is refused by the switch, and works again once the skill is back', async () => {
    const skill = await install();
    await move(skill.id);

    await expect(agentModel.setPluginMode(MARKET_ID, 'pinned', [agentB])).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(await pluginsOf(agentB)).toBeNull();
    // Anything that is no library skill is not affected.
    await agentModel.setPluginMode('web', 'pinned', [agentB]);
    expect(await pluginsOf(agentB)).toEqual([{ identifier: 'web', mode: 'pinned' }]);

    await registry.promoteToLibrary(agentA, skill.id, 'private');
    expect(await agentModel.setPluginMode(MARKET_ID, 'pinned', [agentB])).toHaveLength(1);
  });

  it('is left out of a config saved from a page opened before the move', async () => {
    const skill = await install();
    await move(skill.id);

    await agentModel.updateConfig(agentB, {
      plugins: ['web', { identifier: MARKET_ID, mode: 'pinned' }] as never,
      title: 'Renamed',
    });

    expect(await pluginsOf(agentB)).toEqual(['web']);
    const [agent] = await serverDB.select().from(agents).where(eq(agents.id, agentB));
    expect(agent.title).toBe('Renamed');
  });

  it('is saved with a config while the skill is in the library', async () => {
    await install();
    const plugins = ['web', { identifier: MARKET_ID, mode: 'pinned' }];
    await agentModel.updateConfig(agentB, { plugins: plugins as never });
    expect(await pluginsOf(agentB)).toEqual(plugins);
  });

  // PGlite has one connection, so two open transactions need a server.
  describe.skipIf(process.env.TEST_SERVER_DB !== '1')('at the same moment as the move', () => {
    const pending = (promise: Promise<unknown>) =>
      Promise.race([
        promise.then(
          () => 'settled',
          () => 'settled',
        ),
        new Promise((resolve) => setTimeout(() => resolve('pending'), 300)),
      ]);
    const turnOn = {
      config: (model: AgentModel) =>
        model.updateConfig(agentB, {
          plugins: [{ identifier: MARKET_ID, mode: 'pinned' }] as never,
        }),
      switch: (model: AgentModel) => model.setPluginMode(MARKET_ID, 'pinned', [agentB]),
    };

    it.each(['switch', 'config'] as const)('makes the move wait for the %s', async (way) => {
      const skill = await install();
      let moving: ReturnType<typeof move> | undefined;
      await serverDB.transaction(async (tx) => {
        await turnOn[way](new AgentModel(tx as unknown as LobeChatDatabase, userId));
        moving = move(skill.id);
        expect(await pending(moving)).toBe('pending');
      });

      expect(await moving).toMatchObject({ blocker: { agents: [{ id: agentB }] } });
      expect((await rowOf(skill.id)).ownerAgentId).toBeNull();
    });

    it.each(['switch', 'config'] as const)('makes the %s wait for the move', async (way) => {
      const skill = await install();
      let turning: Promise<unknown> | undefined;
      await serverDB.transaction(async (tx) => {
        await move(
          skill.id,
          new AgentSkillRegistryModel(tx as unknown as LobeChatDatabase, userId),
        );
        turning = turnOn[way](agentModel);
        expect(await pending(turning)).toBe('pending');
      });

      if (way === 'switch') await expect(turning).rejects.toMatchObject({ code: 'CONFLICT' });
      else await turning;
      expect((await pluginsOf(agentB)) ?? []).toEqual([]);
      expect((await rowOf(skill.id)).ownerAgentId).toBe(agentA);
    });
  });
});

describe('moveToAgent in a workspace', () => {
  beforeEach(async () => {
    await serverDB
      .update(agents)
      .set({ visibility: 'public', workspaceId })
      .where(eq(agents.id, agentA));
  });

  it('counts other members’ private agents without naming them', async () => {
    const skill = await install({ workspaceId });
    await serverDB.insert(agents).values([
      {
        id: 'move-skill-ws-public',
        plugins: [MARKET_ID],
        title: 'Shared one',
        userId: memberId,
        visibility: 'public',
        workspaceId,
      },
      {
        id: 'move-skill-ws-private',
        plugins: [MARKET_ID],
        title: 'Secret one',
        userId: memberId,
        visibility: 'private',
        workspaceId,
      },
    ]);

    const result = await move(skill.id, inWorkspace(), 'public');

    expect(result).toMatchObject({
      blocker: { agents: [{ name: 'Shared one' }], hidden: 1, kind: 'in-use' },
    });
    expect(JSON.stringify(result)).not.toContain('Secret');
  });

  it('ignores the same skill in another space', async () => {
    const skill = await install({ workspaceId });
    await serverDB
      .update(agents)
      .set({ plugins: [MARKET_ID] })
      .where(eq(agents.id, agentB));

    expect(await move(skill.id, inWorkspace(), 'public')).toHaveProperty('skill');
    expect(await pluginsOf(agentB)).toEqual([MARKET_ID]);
  });

  it('does not let a private agent take a skill another member added', async () => {
    const skill = await install({ userId: memberId, workspaceId });

    expect(await move(skill.id, inWorkspace(), 'private')).toEqual({
      blocker: { kind: 'other-member' },
    });
    expect(await move(skill.id, inWorkspace(), 'public')).toMatchObject({
      skill: { userId: memberId, visibility: 'public' },
    });
  });
});

describe('checkMoveToAgent', () => {
  const librarySkill = { identifier: MARKET_ID, name: 'papercraft', userId };

  it('reports nothing while no other agent uses the skill', async () => {
    await install();

    expect(await registry.checkMoveToAgent(agentA, librarySkill, 'private')).toBeUndefined();
  });

  it('reports the agent that still uses it', async () => {
    await install();
    await serverDB
      .update(agents)
      .set({ plugins: [{ identifier: MARKET_ID, mode: 'pinned' }] })
      .where(eq(agents.id, agentB));

    expect(await registry.checkMoveToAgent(agentA, librarySkill, 'private')).toMatchObject({
      agents: [{ id: agentB }],
      hidden: 0,
      kind: 'in-use',
    });
  });

  it('reports a skill of the same name already on the agent, whatever its case', async () => {
    await install();
    await registry.createOwned({
      agentId: agentA,
      content: 'mine',
      description: 'd',
      identifier: 'agent-skills:PaperCraft',
      manifest: { description: 'd', name: 'PaperCraft' },
      name: 'PaperCraft',
      resources: {},
      visibility: 'private',
    });

    expect(await registry.checkMoveToAgent(agentA, librarySkill, 'private')).toEqual({
      kind: 'name-taken',
    });
  });

  it('reports a private move of another member’s skill in a workspace', async () => {
    const theirs = { identifier: MARKET_ID, name: 'papercraft', userId: memberId };

    expect(await inWorkspace().checkMoveToAgent(agentA, theirs, 'private')).toEqual({
      kind: 'other-member',
    });
    expect(await inWorkspace().checkMoveToAgent(agentA, theirs, 'public')).toBeUndefined();
  });
});

describe('promoteToLibrary', () => {
  it('turns a skill the agent wrote on for it, and leaves an off switch off', async () => {
    const own = (name: string) =>
      registry.createOwned({
        agentId: agentB,
        content: name,
        description: 'd',
        identifier: `agent-skills:${name}`,
        manifest: { description: 'd', name },
        name,
        resources: {},
        visibility: 'private',
      });
    const [on, off] = [await own('on'), await own('off')];
    await serverDB
      .update(agents)
      .set({ plugins: [{ identifier: 'agent-skills:off', mode: 'disabled' }] })
      .where(eq(agents.id, agentB));

    await registry.promoteToLibrary(agentB, on.id, 'private');
    await registry.promoteToLibrary(agentB, off.id, 'private');

    expect(await pluginsOf(agentB)).toEqual([
      { identifier: 'agent-skills:on', mode: 'pinned' },
      { identifier: 'agent-skills:off', mode: 'disabled' },
    ]);
    expect(
      await serverDB
        .select()
        .from(agentSkillBindings)
        .where(eq(agentSkillBindings.agentId, agentB)),
    ).toHaveLength(2);
  });
});

describe('share and plugin guards', () => {
  it('leaves a share alone when it names neither the old nor the new skill', async () => {
    const skill = await install();
    await serverDB
      .insert(agentShares)
      .values({ agentId: agentA, shareConfig: { skillGrants: ['first'] } });

    await move(skill.id);

    expect(await shareOf(agentA)).toEqual({ skillGrants: ['first'] });
  });

  it('promotes the skill when its agent no longer belongs to the caller', async () => {
    const skill = await install();
    await move(skill.id);
    await serverDB.update(agents).set({ userId: memberId }).where(eq(agents.id, agentA));

    expect(await registry.promoteToLibrary(agentA, skill.id, 'public')).toMatchObject({
      ownerAgentId: null,
    });
  });
});
