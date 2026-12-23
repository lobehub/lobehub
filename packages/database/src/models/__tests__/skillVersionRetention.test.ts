// @vitest-environment node
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, agentSkills, agentSkillVersions, globalFiles, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import {
  MAX_DROPPED_VERSIONS_PER_PUBLISH,
  MAX_SKILL_VERSIONS,
} from '../../utils/skillVersionRetention';
import { AgentSkillModel } from '../agentSkill';
import { AgentSkillRegistryModel } from '../agentSkillRegistry';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'skill-version-retention-user';
const agentId = 'skill-version-retention-agent';
const registry = new AgentSkillRegistryModel(serverDB, userId);
const library = new AgentSkillModel(serverDB, userId);

const pkg = (content: string) => ({
  content,
  description: 'd',
  manifest: { description: 'd', name: 'skill' },
  resources: {},
});

/** A skill that already published versions 1 to `count`, written straight to the tables. */
const seedSkill = async (name: string, count: number, ownerAgentId: string | null = null) => {
  const [skill] = await serverDB
    .insert(agentSkills)
    .values({
      ...pkg(`# v${count}`),
      identifier: name,
      latestVersion: count,
      name,
      ownerAgentId,
      source: 'user',
      userId,
    })
    .returning();
  await serverDB.insert(agentSkillVersions).values(
    Array.from({ length: count }, (_, index) => ({
      content: `# v${index + 1}`,
      skillId: skill.id,
      userId,
      version: index + 1,
    })),
  );
  return skill;
};

const versionsOf = async (skillId: string) =>
  (
    await serverDB
      .select({ version: agentSkillVersions.version })
      .from(agentSkillVersions)
      .where(eq(agentSkillVersions.skillId, skillId))
      .orderBy(asc(agentSkillVersions.version))
  ).map((row) => row.version);

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, userId });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(globalFiles).where(eq(globalFiles.hashId, 'same'));
});

describe('skill version retention', () => {
  it('keeps every version up to the limit', async () => {
    const skill = await seedSkill('own', MAX_SKILL_VERSIONS - 1, agentId);

    await registry.publishVersion(skill.id, MAX_SKILL_VERSIONS - 1, pkg('# next'));

    expect(await versionsOf(skill.id)).toEqual(range(1, MAX_SKILL_VERSIONS));
  });

  it('drops the oldest version of an agent’s own skill past the limit', async () => {
    const skill = await seedSkill('own', MAX_SKILL_VERSIONS, agentId);

    const next = await registry.publishVersion(skill.id, MAX_SKILL_VERSIONS, pkg('# next'));

    expect(next).toMatchObject({ content: '# next', latestVersion: MAX_SKILL_VERSIONS + 1 });
    expect(await versionsOf(skill.id)).toEqual(range(2, MAX_SKILL_VERSIONS + 1));
  });

  it('drops the oldest version of a library skill on an edit and on an import', async () => {
    const skill = await seedSkill('lib', MAX_SKILL_VERSIONS);

    const edited = await library.update(skill.id, { content: '# edited' });
    expect(await versionsOf(skill.id)).toEqual(range(2, MAX_SKILL_VERSIONS + 1));

    await library.replaceImportedSkill(edited, { content: '# imported' });
    expect(await versionsOf(skill.id)).toEqual(range(3, MAX_SKILL_VERSIONS + 2));
  });

  it('brings a skill far over the limit back to it over several publishes', async () => {
    const start = MAX_SKILL_VERSIONS + 45;
    const skill = await seedSkill('runaway', start, agentId);
    const other = await seedSkill('other', MAX_SKILL_VERSIONS + 5, agentId);

    const counts: number[] = [];
    for (let version = start; version < start + 4; version++) {
      await registry.publishVersion(skill.id, version, pkg(`# ${version + 1}`));
      counts.push((await versionsOf(skill.id)).length);
    }

    // Each publish adds one version and drops at most a batch of the oldest.
    const perPublish = MAX_DROPPED_VERSIONS_PER_PUBLISH - 1;
    expect(counts).toEqual([start - perPublish, start - 2 * perPublish, 100, 100]);
    expect(await versionsOf(skill.id)).toEqual(range(start + 5 - 100, start + 4));
    expect(await versionsOf(other.id)).toHaveLength(MAX_SKILL_VERSIONS + 5);
  });

  it('keeps an old version an agent pins', async () => {
    const skill = await seedSkill('pinned', MAX_SKILL_VERSIONS + 5);
    await registry.bind({ agentId, pinnedVersion: 3, skillId: skill.id, versionPolicy: 'pinned' });

    await library.update(skill.id, { content: '# next' });

    expect(await versionsOf(skill.id)).toEqual([3, ...range(7, MAX_SKILL_VERSIONS + 6)]);
    expect((await registry.findVersion(skill.id, 3))?.content).toBe('# v3');
  });

  it('still drops versions that share a package stored again on every publish', async () => {
    await serverDB
      .insert(globalFiles)
      .values({ creator: userId, fileType: 'application/zip', hashId: 'same', size: 1, url: 'u' });
    const skill = await seedSkill('repeat', MAX_SKILL_VERSIONS + 5, agentId);
    await serverDB
      .update(agentSkillVersions)
      .set({ zipFileHash: 'same' })
      .where(eq(agentSkillVersions.skillId, skill.id));

    await registry.publishVersion(skill.id, MAX_SKILL_VERSIONS + 5, {
      ...pkg('# next'),
      zipFileHash: 'same',
    });

    expect(await versionsOf(skill.id)).toEqual(range(7, MAX_SKILL_VERSIONS + 6));
  });
});
