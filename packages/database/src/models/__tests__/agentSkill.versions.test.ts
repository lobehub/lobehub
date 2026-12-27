// @vitest-environment node
import type { SkillManifest } from '@lobechat/types';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentSkills, agentSkillVersions, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentSkillModel } from '../agentSkill';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-skill-library-versions-user';
const model = new AgentSkillModel(serverDB, userId);

const manifest = (overrides?: Partial<SkillManifest>): SkillManifest => ({
  description: 'Library skill',
  name: 'library-skill',
  ...overrides,
});

const versionsOf = (skillId: string) =>
  serverDB
    .select()
    .from(agentSkillVersions)
    .where(eq(agentSkillVersions.skillId, skillId))
    .orderBy(asc(agentSkillVersions.version));

const createSkill = () =>
  model.create({
    content: '# v1',
    description: 'Library skill',
    identifier: 'user.library-skill',
    manifest: manifest(),
    name: 'library-skill',
    source: 'user',
  });

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('AgentSkillModel library versions', () => {
  it('creates a library skill at version 1 with its package snapshotted', async () => {
    const skill = await createSkill();

    expect(skill.latestVersion).toBe(1);
    const versions = await versionsOf(skill.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      content: '# v1',
      manifest: manifest(),
      origin: { kind: 'editor' },
      version: 1,
    });
  });

  it('records the origin a caller gives', async () => {
    const skill = await model.create(
      {
        content: '# imported',
        description: 'Imported',
        identifier: 'user.imported',
        manifest: manifest({ name: 'imported' }),
        name: 'imported',
        source: 'market',
      },
      { origin: { kind: 'import' } },
    );

    const [version] = await versionsOf(skill.id);
    expect(version.origin).toEqual({ kind: 'import' });
  });

  it('publishes the next version when an edit changes the package', async () => {
    const skill = await createSkill();

    const updated = await model.update(
      skill.id,
      { content: '# v2', manifest: manifest({ description: 'Edited' }) },
      { note: 'Tightened the steps' },
    );

    expect(updated.latestVersion).toBe(2);
    const versions = await versionsOf(skill.id);
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    expect(versions[1]).toMatchObject({
      content: '# v2',
      manifest: { description: 'Edited', name: 'library-skill' },
      note: 'Tightened the steps',
    });
  });

  it('publishes no version when the package is unchanged', async () => {
    const skill = await createSkill();

    const updated = await model.update(skill.id, { content: '# v1', description: 'Same body' });

    expect(updated.latestVersion).toBe(1);
    expect(await versionsOf(skill.id)).toHaveLength(1);
  });

  it('starts a skill written before versions existed at version 1', async () => {
    const [legacy] = await serverDB
      .insert(agentSkills)
      .values({
        content: '# legacy',
        description: 'Legacy',
        identifier: 'user.legacy',
        manifest: manifest({ name: 'legacy' }),
        name: 'legacy',
        source: 'user',
        userId,
      })
      .returning();
    expect(legacy.latestVersion).toBeNull();

    const updated = await model.update(legacy.id, { content: '# edited' });

    expect(updated.latestVersion).toBe(1);
    const versions = await versionsOf(legacy.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ content: '# edited', version: 1 });
  });

  it('keeps a promoted skill history in step with library edits', async () => {
    const skill = await createSkill();
    await model.update(skill.id, { content: '# v2' });
    const updated = await model.update(skill.id, { content: '# v3' });

    const versions = await versionsOf(skill.id);
    expect(updated.latestVersion).toBe(3);
    expect(versions.at(-1)?.content).toBe(updated.content);
  });

  it('publishes a version when an import replaces the package', async () => {
    const skill = await createSkill();

    const replaced = await model.replaceImportedSkill(skill, { content: '# upstream' });

    expect(replaced?.latestVersion).toBe(2);
    const versions = await versionsOf(skill.id);
    expect(versions[1]).toMatchObject({ content: '# upstream', origin: { kind: 'import' } });
  });

  it('publishes no version when an import only changes tracking', async () => {
    const skill = await createSkill();

    const replaced = await model.replaceImportedSkill(skill, {
      upstream: { owner: 'lobehub', path: '', ref: 'main', repo: 'skills' },
    });

    expect(replaced?.latestVersion).toBe(1);
    expect(await versionsOf(skill.id)).toHaveLength(1);
  });
});
