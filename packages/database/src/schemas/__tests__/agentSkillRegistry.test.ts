// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, agentSkillBindings, agentSkills, agentSkillVersions, users } from '..';

const serverDB = await getTestDB();
const userId = 'agent-skill-registry-schema-user';
const agentA = 'agent-skill-registry-a';
const agentB = 'agent-skill-registry-b';

const skill = (name: string, extra: Partial<typeof agentSkills.$inferInsert> = {}) => ({
  description: `${name} description`,
  identifier: name,
  name,
  source: 'user' as const,
  userId,
  ...extra,
});

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values([
    { id: agentA, userId },
    { id: agentB, userId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('agent skill registry schema', () => {
  it('defaults a skill to public with no versions, owner agent or fork source', async () => {
    const [row] = await serverDB.insert(agentSkills).values(skill('defaults')).returning();

    expect(row.visibility).toBe('public');
    expect(row.ownerAgentId).toBeNull();
    expect(row.latestVersion).toBeNull();
    expect(row.draftDocumentId).toBeNull();
    expect(row.forkedFrom).toBeNull();
  });

  it('scopes names: a library name, and the same name on each agent, coexist', async () => {
    await serverDB
      .insert(agentSkills)
      .values([
        skill('bom-dedupe'),
        skill('bom-dedupe', { identifier: 'a', ownerAgentId: agentA }),
        skill('bom-dedupe', { identifier: 'b', ownerAgentId: agentB }),
      ]);

    await expect(
      serverDB.insert(agentSkills).values(skill('bom-dedupe', { identifier: 'library-again' })),
    ).rejects.toThrow();
    await expect(
      serverDB
        .insert(agentSkills)
        .values(skill('bom-dedupe', { identifier: 'a-again', ownerAgentId: agentA })),
    ).rejects.toThrow();
  });

  it('keeps one row per version of a skill', async () => {
    const [row] = await serverDB.insert(agentSkills).values(skill('versioned')).returning();
    const version = (n: number) => ({ content: `v${n}`, skillId: row.id, userId, version: n });

    await serverDB.insert(agentSkillVersions).values([version(1), version(2)]);

    await expect(serverDB.insert(agentSkillVersions).values(version(2))).rejects.toThrow();
  });

  it('binds a library skill to an agent once, following latest by default', async () => {
    const [row] = await serverDB.insert(agentSkills).values(skill('shared')).returning();

    const [binding] = await serverDB
      .insert(agentSkillBindings)
      .values({ agentId: agentA, skillId: row.id, userId })
      .returning();

    expect(binding.versionPolicy).toBe('latest');
    expect(binding.pinnedVersion).toBeNull();
    await expect(
      serverDB.insert(agentSkillBindings).values({ agentId: agentA, skillId: row.id, userId }),
    ).rejects.toThrow();
  });

  it('removing an agent drops its own skills and its bindings, not the library skill', async () => {
    const [library] = await serverDB.insert(agentSkills).values(skill('library')).returning();
    const [own] = await serverDB
      .insert(agentSkills)
      .values(skill('own', { ownerAgentId: agentA }))
      .returning();
    await serverDB
      .insert(agentSkillVersions)
      .values({ content: 'v1', skillId: own.id, userId, version: 1 });
    await serverDB
      .insert(agentSkillBindings)
      .values({ agentId: agentA, skillId: library.id, userId });

    await serverDB.delete(agents).where(eq(agents.id, agentA));

    const remaining = await serverDB.select({ id: agentSkills.id }).from(agentSkills);
    expect(remaining.map((r) => r.id)).toEqual([library.id]);
    expect(await serverDB.select().from(agentSkillBindings)).toHaveLength(0);
    expect(await serverDB.select().from(agentSkillVersions)).toHaveLength(0);
  });
});
