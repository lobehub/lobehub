// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, agentSkillBindings, agentSkills, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import {
  AgentSkillRegistryModel,
  type CreateOwnedSkillInput,
  type PublishVersionInput,
} from '../agentSkillRegistry';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'skreg-notes-cov-user';
const agentId = 'skreg-notes-cov-agent';
const workspaceId = 'skreg-notes-cov-ws';

const registry = new AgentSkillRegistryModel(serverDB, userId);

const operation = {
  agentId,
  kind: 'agent' as const,
  operationId: 'skreg-notes-cov-op',
};

const ownedSkill = (extra: Partial<CreateOwnedSkillInput> = {}): CreateOwnedSkillInput => ({
  agentId,
  content: '# notes',
  description: 'notes description',
  identifier: 'agent-skills:notes',
  manifest: { description: 'notes description', name: 'notes' },
  name: 'notes',
  origin: operation,
  resources: {},
  visibility: 'private',
  ...extra,
});

/** A write from the same operation as the version it revises. */
const sameOperationWrite = (content: string, note?: string): PublishVersionInput => ({
  content,
  description: 'notes description',
  manifest: { description: 'notes description', name: 'notes' },
  note,
  origin: operation,
  resources: {},
});

const versionNote = async (skillId: string) => {
  const versions = await registry.listVersions(skillId);
  // Every write below revises version 1 in place.
  expect(versions.map((v) => v.version)).toEqual([1]);
  return versions[0].note;
};

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, userId });
});

afterEach(async () => {
  // Agents, skills, versions, bindings and the workspace cascade from the user.
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('AgentSkillRegistryModel version notes', () => {
  it('keeps a version published without a note note-less until a revision gives a reason', async () => {
    const skill = await registry.createOwned(ownedSkill());
    expect(await versionNote(skill.id)).toBeNull();

    // No reason, and a blank one, leave the version without a note.
    await registry.publishVersion(skill.id, 1, sameOperationWrite('# revised once'));
    expect(await versionNote(skill.id)).toBeNull();
    await registry.publishVersion(skill.id, 1, sameOperationWrite('# revised twice', '   '));
    expect(await versionNote(skill.id)).toBeNull();

    // The first real reason becomes the note, trimmed.
    const revised = await registry.publishVersion(
      skill.id,
      1,
      sameOperationWrite('# revised thrice', '  tighten the steps  '),
    );

    expect(revised).toMatchObject({ content: '# revised thrice', latestVersion: 1 });
    expect(await versionNote(skill.id)).toBe('tighten the steps');
    expect((await registry.findVersion(skill.id, 1))?.content).toBe('# revised thrice');
  });

  it('keeps the note as is when a revision gives no new reason', async () => {
    const skill = await registry.createOwned(ownedSkill({ note: 'first draft' }));

    // No reason at all.
    await registry.publishVersion(skill.id, 1, sameOperationWrite('# a'));
    expect(await versionNote(skill.id)).toBe('first draft');

    // A reason the note already carries is not repeated.
    await registry.publishVersion(skill.id, 1, sameOperationWrite('# b', ' first draft '));
    expect(await versionNote(skill.id)).toBe('first draft');

    await registry.publishVersion(skill.id, 1, sameOperationWrite('# c', 'add tests'));
    await registry.publishVersion(skill.id, 1, sameOperationWrite('# d', 'tests'));
    expect(await versionNote(skill.id)).toBe('first draft · add tests');
    expect((await registry.findVersion(skill.id, 1))?.content).toBe('# d');
  });
});

describe('AgentSkillRegistryModel version summaries', () => {
  it('keeps the summary for people apart from the note, across revisions of one version', async () => {
    const skill = await registry.createOwned(ownedSkill({ note: 'first draft' }));
    expect((await registry.listVersions(skill.id))[0]).toMatchObject({
      note: 'first draft',
      summary: null,
    });

    await registry.publishVersion(skill.id, 1, {
      ...sameOperationWrite('# a', 'add the probe to recon.sh'),
      summary: '巡检会多查一类问题。',
    });
    // A repair that repeats the summary does not repeat it in the history.
    await registry.publishVersion(skill.id, 1, {
      ...sameOperationWrite('# b', 'quote the path'),
      summary: '巡检会多查一类问题。',
    });

    expect((await registry.listVersions(skill.id))[0]).toMatchObject({
      note: 'first draft · add the probe to recon.sh · quote the path',
      summary: '巡检会多查一类问题。',
    });
  });

  it('stores the summary of a new version', async () => {
    const skill = await registry.createOwned(ownedSkill({ summary: '每周生成一份周报。' }));
    await registry.publishVersion(skill.id, 1, {
      ...sameOperationWrite('# next', 'add charts'),
      origin: { ...operation, operationId: 'skreg-notes-cov-op-2' },
      summary: '周报里多了图表。',
    });

    expect((await registry.listVersions(skill.id)).map((v) => [v.version, v.summary])).toEqual([
      [2, '周报里多了图表。'],
      [1, '每周生成一份周报。'],
    ]);
  });

  it('files a summary given without an origin under the system origin', async () => {
    const skill = await registry.createOwned(
      ownedSkill({ origin: undefined, summary: '从命令行创建的技能。' }),
    );

    expect((await registry.listVersions(skill.id))[0].origin).toEqual({
      kind: 'system',
      summary: '从命令行创建的技能。',
    });
  });
});

describe('AgentSkillRegistryModel bind', () => {
  it('refuses to take over a binding of the same agent and skill left in another scope', async () => {
    await serverDB
      .insert(workspaces)
      .values({ id: workspaceId, name: 'ws', primaryOwnerId: userId, slug: workspaceId });
    const [skill] = await serverDB
      .insert(agentSkills)
      .values({
        description: 'lib description',
        identifier: 'skreg-notes-cov-lib',
        manifest: { description: 'lib description', name: 'lib' },
        name: 'lib',
        source: 'user',
        userId,
      })
      .returning();
    // Both ends are the caller's personal rows, but the pair's binding was
    // written in the workspace scope (e.g. while the agent lived there).
    await serverDB.insert(agentSkillBindings).values({
      agentId,
      skillId: skill.id,
      userId,
      versionPolicy: 'latest',
      workspaceId,
    });

    await expect(
      registry.bind({ agentId, pinnedVersion: 2, skillId: skill.id, versionPolicy: 'pinned' }),
    ).rejects.toThrow('Agent or skill not found');

    // The other scope's binding is untouched, and the caller's scope has none.
    const rows = await serverDB
      .select()
      .from(agentSkillBindings)
      .where(eq(agentSkillBindings.skillId, skill.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pinnedVersion: null, versionPolicy: 'latest', workspaceId });
    expect(await registry.listBindings(agentId)).toEqual([]);
  });
});
