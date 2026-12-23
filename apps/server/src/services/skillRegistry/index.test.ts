// @vitest-environment node
import { eq } from 'drizzle-orm';
import { sha256 } from 'js-sha256';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentSkillModel } from '@/database/models/agentSkill';
import { ResourcePermissionModel } from '@/database/models/resourcePermission';
import {
  agents,
  agentSkills,
  agentSkillVersions,
  globalFiles,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { SkillRegistryError, SkillRegistryService } from './index';
import { skillRegistryStorage } from './storage';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'skill-registry-service-user';
const agentId = 'skill-registry-service-agent';

/** Object storage stand-in: uploads and per-file blobs by hash. */
let objects: Map<string, Uint8Array>;

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId }).onConflictDoNothing();
  await serverDB.insert(agents).values({ id: agentId, userId, visibility: 'private' });
  objects = new Map();
  vi.spyOn(skillRegistryStorage, 'storeZip').mockImplementation(async (_owner, hash, bytes) => {
    objects.set(`skills/zip/${hash}.zip`, bytes);
    await serverDB
      .insert(globalFiles)
      .values({
        creator: userId,
        fileType: 'application/zip',
        hashId: hash,
        size: bytes.length,
        url: `skills/zip/${hash}.zip`,
      })
      .onConflictDoNothing();
  });
  vi.spyOn(skillRegistryStorage, 'readByHash').mockImplementation(async (_owner, hash) => {
    const bytes = objects.get(`blob:${hash}`);
    if (!bytes) throw new Error(`missing ${hash}`);
    return bytes;
  });
  vi.spyOn(skillRegistryStorage, 'storeFiles').mockImplementation(
    async (_owner, _zipHash, files) => {
      const result: Record<string, { fileHash: string; size: number }> = {};
      for (const [path, buffer] of files) {
        const fileHash = sha256(buffer);
        objects.set(`blob:${fileHash}`, new Uint8Array(buffer));
        result[path] = { fileHash, size: buffer.length };
      }
      return result;
    },
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

const service = () => new SkillRegistryService(serverDB, userId);

const createBom = () =>
  service().createAgentSkill({
    agentId,
    body: '## Steps\n\nRun `scripts/dedupe.py`.',
    description: 'Deduplicate BOM materials',
    files: [
      { content: 'print("dedupe")', path: 'scripts/dedupe.py' },
      { content: '# Rules', path: 'references/rules.md' },
    ],
    name: 'bom-dedupe',
    note: 'first version',
    origin: { agentId, kind: 'agent' },
  });

describe('SkillRegistryService', () => {
  it('creates an agent-owned skill with its files in one package', async () => {
    const skill = await createBom();

    expect(skill).toMatchObject({
      identifier: 'agent-skills:bom-dedupe',
      latestVersion: 1,
      name: 'bom-dedupe',
      ownerAgentId: agentId,
      visibility: 'private',
    });
    expect(skill.content).toBe('## Steps\n\nRun `scripts/dedupe.py`.');
    expect(Object.keys(skill.resources ?? {}).sort()).toEqual([
      'references/rules.md',
      'scripts/dedupe.py',
    ]);
    expect(objects.has(`skills/zip/${skill.zipFileHash}.zip`)).toBe(true);

    // A run of this agent can load it; the library cannot see it.
    const forAgent = new AgentSkillModel(serverDB, userId, undefined, agentId);
    expect((await forAgent.findByName('bom-dedupe'))?.id).toBe(skill.id);
    expect((await new AgentSkillModel(serverDB, userId).findAll()).data).toHaveLength(0);
  });

  it('reads the skill back with its files and versions', async () => {
    const skill = await createBom();

    const detail = await service().getAgentSkill(
      agentId,
      { name: 'bom-dedupe' },
      { includeFiles: true, includeVersions: true },
    );

    expect(detail.id).toBe(skill.id);
    expect(detail.files).toContainEqual({ content: 'print("dedupe")', path: 'scripts/dedupe.py' });
    expect(detail.versions?.map((v) => v.version)).toEqual([1]);
  });

  it('finds the agent that owns a skill from its id alone', async () => {
    const skill = await createBom();

    expect(await service().locateAgentSkill(skill.id)).toEqual({
      agentId,
      id: skill.id,
      name: 'bom-dedupe',
    });
  });

  it('does not locate a skill outside the caller scope', async () => {
    const skill = await createBom();
    const otherUser = 'skill-registry-service-other';
    await serverDB.insert(users).values({ id: otherUser }).onConflictDoNothing();

    await expect(
      new SkillRegistryService(serverDB, otherUser).locateAgentSkill(skill.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('publishes a new version with file edits applied to the current package', async () => {
    await createBom();

    const updated = await service().updateAgentSkill({
      agentId,
      files: {
        remove: ['references/rules.md'],
        upsert: [{ content: 'print("v2")', path: 'scripts/dedupe.py' }],
      },
      note: 'simplify',
      target: { name: 'bom-dedupe' },
    });

    expect(updated.latestVersion).toBe(2);
    expect(updated.content).toBe('## Steps\n\nRun `scripts/dedupe.py`.');
    expect(Object.keys(updated.resources ?? {})).toEqual(['scripts/dedupe.py']);
    const detail = await service().getAgentSkill(
      agentId,
      { id: updated.id },
      { includeFiles: true, includeVersions: true },
    );
    expect(detail.files).toEqual([{ content: 'print("v2")', path: 'scripts/dedupe.py' }]);
    expect(detail.versions?.map((v) => [v.version, v.note])).toEqual([
      [2, 'simplify'],
      [1, 'first version'],
    ]);
  });

  it('refuses an update built on an older version', async () => {
    await createBom();
    await service().updateAgentSkill({ agentId, body: 'v2', target: { name: 'bom-dedupe' } });

    await expect(
      service().updateAgentSkill({
        agentId,
        baseVersion: 1,
        body: 'stale',
        target: { name: 'bom-dedupe' },
      }),
    ).rejects.toMatchObject({ code: 'STALE' });
  });

  it('re-applies an update on a newer version that changed other files', async () => {
    await createBom();
    // Another run edits the rules after this caller read version 1.
    await service().updateAgentSkill({
      agentId,
      files: { upsert: [{ content: '# Rules v2', path: 'references/rules.md' }] },
      target: { name: 'bom-dedupe' },
    });

    const updated = await service().updateAgentSkill({
      agentId,
      baseVersion: 1,
      description: 'Deduplicate BOM materials by part number',
      files: { upsert: [{ content: 'print("v3")', path: 'scripts/dedupe.py' }] },
      target: { name: 'bom-dedupe' },
    });

    expect(updated.latestVersion).toBe(3);
    expect(updated.description).toBe('Deduplicate BOM materials by part number');
    const detail = await service().getAgentSkill(
      agentId,
      { id: updated.id },
      { includeFiles: true },
    );
    // Both writes survive: neither run's change is lost to the other.
    expect(detail.files).toEqual(
      expect.arrayContaining([
        { content: '# Rules v2', path: 'references/rules.md' },
        { content: 'print("v3")', path: 'scripts/dedupe.py' },
      ]),
    );
  });

  it('refuses an update to a file a newer version changed, naming the file', async () => {
    await createBom();
    await service().updateAgentSkill({
      agentId,
      files: { upsert: [{ content: 'print("v2")', path: 'scripts/dedupe.py' }] },
      target: { name: 'bom-dedupe' },
    });

    await expect(
      service().updateAgentSkill({
        agentId,
        baseVersion: 1,
        files: { remove: ['scripts/dedupe.py'] },
        target: { name: 'bom-dedupe' },
      }),
    ).rejects.toMatchObject({
      code: 'STALE',
      message: expect.stringContaining('scripts/dedupe.py'),
    });
  });

  it('retries on a newer version when another write lands while publishing', async () => {
    const skill = await createBom();
    const racing = service();
    const model = (racing as unknown as { model: { publishVersion: (...args: any[]) => any } })
      .model;
    const publish = model.publishVersion;
    let raced = false;
    model.publishVersion = async (...args: any[]) => {
      if (!raced) {
        raced = true;
        // A concurrent run publishes version 2 between this caller's read and publish.
        await service().updateAgentSkill({
          agentId,
          files: { upsert: [{ content: '# Rules v2', path: 'references/rules.md' }] },
          target: { id: skill.id },
        });
      }
      return publish(...args);
    };

    const updated = await racing.updateAgentSkill({
      agentId,
      files: { upsert: [{ content: 'print("v3")', path: 'scripts/dedupe.py' }] },
      target: { id: skill.id },
    });

    expect(raced).toBe(true);
    expect(updated.latestVersion).toBe(3);
    expect(Object.keys(updated.resources ?? {}).sort()).toEqual([
      'references/rules.md',
      'scripts/dedupe.py',
    ]);
  });

  it('refuses a retry that would overwrite a racing write to the same file without baseVersion', async () => {
    const skill = await createBom();
    const racing = service();
    const model = (racing as unknown as { model: { publishVersion: (...args: any[]) => any } })
      .model;
    const publish = model.publishVersion;
    let raced = false;
    model.publishVersion = async (...args: any[]) => {
      if (!raced) {
        raced = true;
        // A concurrent run rewrites the same file between this caller's read and publish.
        await service().updateAgentSkill({
          agentId,
          files: { upsert: [{ content: 'print("theirs")', path: 'scripts/dedupe.py' }] },
          target: { id: skill.id },
        });
      }
      return publish(...args);
    };

    await expect(
      racing.updateAgentSkill({
        agentId,
        files: { upsert: [{ content: 'print("mine")', path: 'scripts/dedupe.py' }] },
        target: { id: skill.id },
      }),
    ).rejects.toMatchObject({
      code: 'STALE',
      message: expect.stringContaining('scripts/dedupe.py'),
    });

    const detail = await service().getAgentSkill(agentId, { id: skill.id }, { includeFiles: true });
    expect(detail.latestVersion).toBe(2);
    expect(detail.files).toEqual(
      expect.arrayContaining([{ content: 'print("theirs")', path: 'scripts/dedupe.py' }]),
    );
  });

  it('rejects a taken name, unsafe paths and unknown agents', async () => {
    await createBom();

    await expect(createBom()).rejects.toMatchObject({ code: 'NAME_TAKEN' });
    await expect(
      service().createAgentSkill({
        agentId,
        body: 'x',
        description: 'd',
        files: [{ content: 'x', path: '../escape.sh' }],
        name: 'other',
      }),
    ).rejects.toBeInstanceOf(SkillRegistryError);
    await expect(
      service().createAgentSkill({ agentId, body: 'x', description: 'd', name: 'Bad Name' }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    await expect(
      service().createAgentSkill({ agentId: 'missing', body: 'x', description: 'd', name: 'x' }),
    ).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND' });
  });

  it('refuses to promote over a library skill of the same name', async () => {
    const skill = await createBom();
    await serverDB.insert(agentSkills).values({
      description: 'library copy',
      identifier: 'bom-dedupe',
      manifest: { description: 'library copy', name: 'bom-dedupe' },
      name: 'bom-dedupe',
      source: 'user',
      userId,
    });

    await expect(service().promoteAgentSkill(agentId, skill.id, 'private')).rejects.toMatchObject({
      code: 'NAME_TAKEN',
    });
  });

  it('promotes a skill to the library and keeps it bound to its agent', async () => {
    const skill = await createBom();

    const promoted = await service().promoteAgentSkill(agentId, skill.id, 'public');

    expect(promoted.ownerAgentId).toBeNull();
    expect((await new AgentSkillModel(serverDB, userId).findAll()).data).toHaveLength(1);
    await expect(service().getAgentSkill(agentId, { id: skill.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('deletes an agent’s own skill and reports a missing one', async () => {
    const skill = await createBom();

    await expect(service().deleteAgentSkill(agentId, skill.id)).resolves.toMatchObject({
      id: skill.id,
    });
    expect(await service().listAgentSkills(agentId)).toEqual([]);
    await expect(service().deleteAgentSkill(agentId, skill.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  describe('rollbackAgentSkill', () => {
    it('republishes an earlier version’s package, files included, as the next version', async () => {
      const v1 = await createBom();
      await service().updateAgentSkill({
        agentId,
        body: 'Refined steps.',
        description: 'Refined description',
        files: { remove: ['references/rules.md'] },
        target: { id: v1.id },
      });

      const rolledBack = await service().rollbackAgentSkill({
        agentId,
        baseVersion: 2,
        skillId: v1.id,
        toVersion: 1,
      });

      expect(rolledBack).toMatchObject({
        content: v1.content,
        description: 'Deduplicate BOM materials',
        latestVersion: 3,
        zipFileHash: v1.zipFileHash,
      });
      expect(Object.keys(rolledBack.resources ?? {}).sort()).toEqual([
        'references/rules.md',
        'scripts/dedupe.py',
      ]);
      const [latest] = await service()
        .getAgentSkill(agentId, { id: v1.id }, { includeVersions: true })
        .then((detail) => detail.versions ?? []);
      expect(latest).toMatchObject({
        note: 'Rolled back to version 1.',
        origin: { fromVersion: 1, kind: 'rollback' },
        version: 3,
      });
    });

    it('refuses when another version was published after the expected one', async () => {
      const v1 = await createBom();
      await service().updateAgentSkill({ agentId, body: 'v2', target: { id: v1.id } });
      await service().updateAgentSkill({ agentId, body: 'v3', target: { id: v1.id } });

      await expect(
        service().rollbackAgentSkill({ agentId, baseVersion: 2, skillId: v1.id, toVersion: 1 }),
      ).rejects.toMatchObject({ code: 'STALE' });
      await expect(
        service().rollbackAgentSkill({ agentId, baseVersion: 3, skillId: v1.id, toVersion: 9 }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  it('releases the packages of the versions an update and a rollback drop', async () => {
    const release = vi.spyOn(skillRegistryStorage, 'releaseVersions').mockResolvedValue();
    const v1 = await createBom();
    // 99 more versions, each sharing the current package.
    await serverDB.insert(agentSkillVersions).values(
      Array.from({ length: 99 }, (_, index) => ({
        content: v1.content ?? '',
        manifest: v1.manifest,
        resources: v1.resources,
        skillId: v1.id,
        userId,
        version: index + 2,
        zipFileHash: v1.zipFileHash,
      })),
    );
    await serverDB.update(agentSkills).set({ latestVersion: 100 }).where(eq(agentSkills.id, v1.id));

    await service().updateAgentSkill({ agentId, body: 'v101', target: { id: v1.id } });
    expect(release).toHaveBeenLastCalledWith(expect.objectContaining({ userId }), [
      { resources: v1.resources, zipFileHash: v1.zipFileHash },
    ]);

    release.mockClear();
    await service().rollbackAgentSkill({
      agentId,
      baseVersion: 101,
      skillId: v1.id,
      toVersion: 50,
    });
    expect(release).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { resources: v1.resources, zipFileHash: v1.zipFileHash },
    ]);
  });

  describe('in a workspace', () => {
    const memberId = 'skill-registry-service-member';
    const ownerAgent = 'skill-registry-service-ws-agent';

    const setup = async (memberRole: 'member' | 'owner') => {
      await serverDB.insert(users).values({ id: memberId }).onConflictDoNothing();
      const [ws] = await serverDB
        .insert(workspaces)
        .values({ name: 'skill ws', primaryOwnerId: userId, slug: `skill-ws-${memberRole}` })
        .returning();
      await serverDB.insert(workspaceMembers).values([
        // One owner per workspace: the agent's creator is the owner unless the
        // other member is.
        { role: memberRole === 'owner' ? 'member' : 'owner', userId, workspaceId: ws.id },
        { role: memberRole, userId: memberId, workspaceId: ws.id },
      ]);
      await serverDB
        .insert(agents)
        .values({ id: ownerAgent, userId, visibility: 'public', workspaceId: ws.id });
      return ws.id;
    };

    const create = (actor: string, workspaceId: string) =>
      new SkillRegistryService(serverDB, actor, workspaceId).createAgentSkill({
        agentId: ownerAgent,
        body: 'steps',
        description: 'd',
        name: `skill-by-${actor}`,
      });

    const asMember = (workspaceId: string) =>
      new SkillRegistryService(serverDB, memberId, workspaceId);

    it('lets a member with edit access to the agent write its skills', async () => {
      const workspaceId = await setup('member');

      // A shared agent defaults to `edit` for members, as its other settings do.
      const skill = await create(memberId, workspaceId);
      await expect(
        asMember(workspaceId).updateAgentSkill({
          agentId: ownerAgent,
          body: 'v2',
          target: { id: skill.id },
        }),
      ).resolves.toMatchObject({ latestVersion: 2 });
      await expect(
        asMember(workspaceId).rollbackAgentSkill({
          agentId: ownerAgent,
          baseVersion: 2,
          skillId: skill.id,
          toVersion: 1,
        }),
      ).resolves.toMatchObject({ latestVersion: 3 });

      // The skill stays the agent's: its creator keeps maintaining it.
      await expect(
        new SkillRegistryService(serverDB, userId, workspaceId).updateAgentSkill({
          agentId: ownerAgent,
          body: 'v4',
          target: { id: skill.id },
        }),
      ).resolves.toMatchObject({ latestVersion: 4 });
      await expect(
        asMember(workspaceId).deleteAgentSkill(ownerAgent, skill.id),
      ).resolves.toBeTruthy();
    });

    it('refuses writes from a member the agent is shared with for use only', async () => {
      const workspaceId = await setup('member');
      const skill = await create(userId, workspaceId);
      await new ResourcePermissionModel(serverDB, workspaceId).setAccessLevel(
        'agent',
        ownerAgent,
        'use',
        userId,
      );

      await expect(create(memberId, workspaceId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        asMember(workspaceId).updateAgentSkill({
          agentId: ownerAgent,
          body: 'hijack',
          target: { id: skill.id },
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        asMember(workspaceId).deleteAgentSkill(ownerAgent, skill.id),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // Reading follows the agent's (public) visibility.
      const read = await asMember(workspaceId).listAgentSkills(ownerAgent);
      expect(read.map((s) => s.id)).toEqual([skill.id]);
    });

    it('lets a member with edit access promote a skill into the library', async () => {
      const workspaceId = await setup('member');
      const skill = await create(userId, workspaceId);

      await expect(
        asMember(workspaceId).promoteAgentSkill(ownerAgent, skill.id, 'public'),
      ).resolves.toMatchObject({ id: skill.id });
    });

    it('refuses promoting from a member the agent is shared with for use only', async () => {
      const workspaceId = await setup('member');
      const skill = await create(userId, workspaceId);
      await new ResourcePermissionModel(serverDB, workspaceId).setAccessLevel(
        'agent',
        ownerAgent,
        'use',
        userId,
      );

      await expect(
        asMember(workspaceId).promoteAgentSkill(ownerAgent, skill.id, 'public'),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('lets a workspace owner write another member’s agent skills', async () => {
      const workspaceId = await setup('owner');

      await expect(create(memberId, workspaceId)).resolves.toMatchObject({
        ownerAgentId: ownerAgent,
      });
    });
  });
});
