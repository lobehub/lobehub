// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, agentSkills, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentSkillModel } from '../agentSkill';
import { AgentSkillRegistryModel, type CreateOwnedSkillInput } from '../agentSkillRegistry';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'skill-registry-model-user';
const otherUserId = 'skill-registry-model-other';
const agentA = 'skill-registry-agent-a';
const agentB = 'skill-registry-agent-b';

const registry = new AgentSkillRegistryModel(serverDB, userId);

const owned = (
  agentId: string,
  name: string,
  extra: Partial<CreateOwnedSkillInput> = {},
): CreateOwnedSkillInput => ({
  agentId,
  content: `# ${name}`,
  description: `${name} description`,
  identifier: `agent-skills:${name}`,
  manifest: { description: `${name} description`, name },
  name,
  resources: {},
  visibility: 'private',
  ...extra,
});

const library = (name: string) => ({
  description: `${name} description`,
  identifier: name,
  manifest: { description: `${name} description`, name },
  name,
  source: 'user' as const,
  userId,
});

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(agents).values([
    { id: agentA, userId },
    { id: agentB, userId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentSkillModel ownership scope', () => {
  it('reads the library alone without an agent, and the agent’s own skills with one', async () => {
    await serverDB.insert(agentSkills).values(library('lib'));
    await registry.createOwned(owned(agentA, 'own-a'));
    await registry.createOwned(owned(agentB, 'own-b'));

    const names = async (model: AgentSkillModel) =>
      (await model.findAll()).data.map((s) => s.name).sort();

    expect(await names(new AgentSkillModel(serverDB, userId))).toEqual(['lib']);
    expect(await names(new AgentSkillModel(serverDB, userId, undefined, agentA))).toEqual([
      'lib',
      'own-a',
    ]);
  });

  it('resolves a shared name to the agent’s own skill', async () => {
    await serverDB.insert(agentSkills).values(library('shared'));
    const own = await registry.createOwned(owned(agentA, 'shared'));

    const forAgent = new AgentSkillModel(serverDB, userId, undefined, agentA);
    expect((await forAgent.findByName('SHARED'))?.id).toBe(own.id);

    const libraryOnly = new AgentSkillModel(serverDB, userId);
    expect((await libraryOnly.findByName('shared'))?.ownerAgentId).toBeNull();
    expect(await libraryOnly.findById(own.id)).toBeUndefined();
  });
});

describe('AgentSkillRegistryModel', () => {
  it('creates an owned skill at version 1 with its version row', async () => {
    const skill = await registry.createOwned(owned(agentA, 'bom', { note: 'first' }));

    expect(skill).toMatchObject({ latestVersion: 1, ownerAgentId: agentA, visibility: 'private' });
    expect(await registry.listOwned(agentA)).toHaveLength(1);
    expect(await registry.listOwned(agentB)).toHaveLength(0);
    expect((await registry.findOwned(agentA, { name: 'BOM' }))?.id).toBe(skill.id);

    const versions = await registry.listVersions(skill.id);
    expect(versions.map((v) => [v.version, v.note])).toEqual([[1, 'first']]);
  });

  it('publishes the next version and mirrors it on the skill row', async () => {
    const skill = await registry.createOwned(owned(agentA, 'bom'));

    const next = await registry.publishVersion(skill.id, 1, {
      content: '# v2',
      description: 'v2 description',
      manifest: { description: 'v2 description', name: 'bom' },
      resources: { 'scripts/run.sh': { content: 'echo', fileHash: 'h', size: 4 } },
    });

    expect(next).toMatchObject({ content: '# v2', latestVersion: 2 });
    expect((await registry.findVersion(skill.id, 2))?.resources).toHaveProperty('scripts/run.sh');
    expect((await registry.findVersion(skill.id, 1))?.content).toBe('# bom');
  });

  it('refuses a write built from an older version', async () => {
    const skill = await registry.createOwned(owned(agentA, 'bom'));
    const pkg = {
      content: 'x',
      description: 'd',
      manifest: { description: 'd', name: 'bom' },
      resources: {},
    };

    expect(await registry.publishVersion(skill.id, 1, pkg)).not.toBe('stale');
    expect(await registry.publishVersion(skill.id, 1, pkg)).toBe('stale');
  });

  it('does not publish to another user’s skill', async () => {
    const skill = await registry.createOwned(owned(agentA, 'bom'));
    const other = new AgentSkillRegistryModel(serverDB, otherUserId);

    expect(
      await other.publishVersion(skill.id, 1, {
        content: 'x',
        description: 'd',
        manifest: { description: 'd', name: 'bom' },
        resources: {},
      }),
    ).toBeUndefined();
    expect(await other.listVersions(skill.id)).toEqual([]);
  });

  it('promotes an owned skill to the library and binds it back to its agent', async () => {
    const skill = await registry.createOwned(owned(agentA, 'bom'));

    const promoted = await registry.promoteToLibrary(agentA, skill.id, 'public');

    expect(promoted).toMatchObject({ ownerAgentId: null, visibility: 'public' });
    expect(await registry.listOwned(agentA)).toHaveLength(0);
    expect((await registry.listBindings(agentA)).map((b) => b.skillId)).toEqual([skill.id]);
    expect(await registry.promoteToLibrary(agentA, skill.id, 'public')).toBeUndefined();
  });

  it('binds with a version policy and updates it in place', async () => {
    const [lib] = await serverDB.insert(agentSkills).values(library('lib')).returning();

    await registry.bind({ agentId: agentB, skillId: lib.id });
    const pinned = await registry.bind({
      agentId: agentB,
      pinnedVersion: 3,
      skillId: lib.id,
      versionPolicy: 'pinned',
    });

    expect(pinned).toMatchObject({ pinnedVersion: 3, versionPolicy: 'pinned' });
    expect(await registry.listBindings(agentB)).toHaveLength(1);
    await expect(
      registry.bind({ agentId: agentB, skillId: lib.id, versionPolicy: 'pinned' }),
    ).rejects.toThrow();

    expect(await registry.unbind(agentB, lib.id)).toBe(true);
    expect(await registry.listBindings(agentB)).toHaveLength(0);
  });

  it('keeps owned skills at the agent’s visibility', async () => {
    await registry.createOwned(owned(agentA, 'bom'));

    await registry.syncOwnedVisibility(agentA, 'public');

    expect((await registry.listOwned(agentA))[0].visibility).toBe('public');
  });

  it('scopes owned skills to the workspace', async () => {
    const [ws] = await serverDB
      .insert(workspaces)
      .values({ name: 'skill-registry-ws', primaryOwnerId: userId, slug: 'skill-registry-ws' })
      .returning();
    const workspaceId = ws.id;
    const wsRegistry = new AgentSkillRegistryModel(serverDB, userId, workspaceId);

    await wsRegistry.createOwned(owned(agentA, 'ws-skill'));

    expect(await wsRegistry.listOwned(agentA)).toHaveLength(1);
    expect(await registry.listOwned(agentA)).toHaveLength(0);
  });

  it('refuses to bind or update a binding outside the caller’s scope', async () => {
    const [lib] = await serverDB.insert(agentSkills).values(library('lib')).returning();
    await registry.bind({ agentId: agentB, skillId: lib.id });
    const other = new AgentSkillRegistryModel(serverDB, otherUserId);

    await expect(
      other.bind({ agentId: agentB, pinnedVersion: 1, skillId: lib.id, versionPolicy: 'pinned' }),
    ).rejects.toThrow();
    expect((await registry.listBindings(agentB))[0]).toMatchObject({ versionPolicy: 'latest' });
  });

  it('refuses to bind an agent-owned skill', async () => {
    const own = await registry.createOwned(owned(agentA, 'own'));

    await expect(registry.bind({ agentId: agentB, skillId: own.id })).rejects.toThrow();
  });

  it('syncs every owned skill of a workspace agent, whoever wrote it', async () => {
    const [ws] = await serverDB
      .insert(workspaces)
      .values({ name: 'sync-ws', primaryOwnerId: userId, slug: 'sync-ws' })
      .returning();
    const mine = new AgentSkillRegistryModel(serverDB, userId, ws.id);
    const theirs = new AgentSkillRegistryModel(serverDB, otherUserId, ws.id);
    await theirs.createOwned(owned(agentA, 'theirs', { visibility: 'public' }));

    await mine.syncOwnedVisibility(agentA, 'private');
    await mine.syncOwnedVisibility(agentA, 'public');

    expect((await theirs.listOwned(agentA))[0].visibility).toBe('public');
    expect((await mine.listOwned(agentA))[0]?.visibility).toBe('public');
  });

  it('finds a library name in its unique-index scope, trashed or another member’s', async () => {
    const [ws] = await serverDB
      .insert(workspaces)
      .values({ name: 'skill-registry-ws2', primaryOwnerId: userId, slug: 'skill-registry-ws2' })
      .returning();
    await serverDB.insert(agentSkills).values({
      ...library('theirs'),
      userId: otherUserId,
      visibility: 'private',
      workspaceId: ws.id,
    });
    await serverDB.insert(agentSkills).values({ ...library('gone'), isDeleted: true });
    await registry.createOwned(owned(agentA, 'own'));

    expect(
      (await new AgentSkillRegistryModel(serverDB, userId, ws.id).findLibraryByName('theirs'))
        ?.userId,
    ).toBe(otherUserId);
    expect(await registry.findLibraryByName('theirs')).toBeUndefined();
    expect(await registry.findLibraryByName('gone')).toBeDefined();
    expect(await registry.findLibraryByName('own')).toBeUndefined();
  });

  it('imports a library skill with its versions under their own numbers', async () => {
    const createdAt = new Date('2026-01-02T00:00:00Z');
    const version = (n: number) => ({
      content: `# v${n}`,
      createdAt,
      description: `v${n} description`,
      manifest: { description: `v${n} description`, name: 'imported' },
      origin: { kind: 'migration' as const, sourceDocumentId: 'docs_1' },
      resources: {},
      version: n,
    });

    const skill = await registry.importLibrarySkill({
      identifier: 'user-skills:imported',
      name: 'imported',
      versions: [version(2), version(1)],
      visibility: 'private',
    });

    expect(skill).toMatchObject({
      content: '# v2',
      description: 'v2 description',
      latestVersion: 2,
      ownerAgentId: null,
      visibility: 'private',
    });
    const versions = await registry.listVersions(skill.id);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[1]).toMatchObject({
      createdAt,
      origin: { kind: 'migration', sourceDocumentId: 'docs_1' },
    });
    await expect(
      registry.importLibrarySkill({
        identifier: 'user-skills:imported',
        name: 'imported',
        versions: [version(1)],
        visibility: 'private',
      }),
    ).rejects.toThrow();
    await expect(
      registry.importLibrarySkill({
        identifier: 'user-skills:empty',
        name: 'empty',
        versions: [],
        visibility: 'private',
      }),
    ).rejects.toThrow('at least one version');
  });
});
