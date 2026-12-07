// @vitest-environment node
import { sha256 } from 'js-sha256';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentSkillModel } from '@/database/models/agentSkill';
import { agents, agentSkills, globalFiles, users } from '@/database/schemas';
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
      [1, null],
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
});
