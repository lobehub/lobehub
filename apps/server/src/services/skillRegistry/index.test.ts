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

const emitChange = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/realtime/emitChange', () => ({ emitChange }));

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
    const bytes = objects.get(`blob:${hash}`) ?? objects.get(`skills/zip/${hash}.zip`);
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
    // Zips are materialized lazily on execution/download, not eagerly on write.
    expect(skill.zipFileHash).toBeNull();
    expect(skillRegistryStorage.storeZip).not.toHaveBeenCalled();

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

  it('updates a skill of many files incrementally without re-reading unchanged files or zipping', async () => {
    const files = Array.from({ length: 40 }, (_, i) => ({
      content: `# Note ${i}`,
      path: `learnings/${i}.md`,
    }));
    const v1 = await service().createAgentSkill({
      agentId,
      body: 'Read the notes.',
      description: 'Notes',
      files,
      name: 'notes',
    });
    vi.mocked(skillRegistryStorage.readByHash).mockClear();
    vi.mocked(skillRegistryStorage.storeFiles).mockClear();
    vi.mocked(skillRegistryStorage.storeZip).mockClear();

    const v2 = await service().updateAgentSkill({
      agentId,
      files: {
        remove: ['learnings/0.md'],
        upsert: [{ content: '# Note 1, again', path: 'learnings/1.md' }],
      },
      target: { id: v1.id },
    });

    // Incremental write: zero storage reads for unchanged files, only the 1 changed file stored, no zip built.
    expect(skillRegistryStorage.readByHash).not.toHaveBeenCalled();
    expect(skillRegistryStorage.storeZip).not.toHaveBeenCalled();
    expect(v2.zipFileHash).toBeNull();
    const storedMap = vi.mocked(skillRegistryStorage.storeFiles).mock.lastCall?.[2];
    expect([...(storedMap?.keys() ?? [])]).toEqual(['learnings/1.md']);
    expect(vi.mocked(skillRegistryStorage.storeFiles).mock.lastCall?.[3]).toEqual(v1.resources);

    const detail = await service().getAgentSkill(agentId, { id: v1.id }, { includeFiles: true });
    expect(detail.files).toHaveLength(39);
    expect(detail.files).toContainEqual({ content: '# Note 1, again', path: 'learnings/1.md' });
    expect(detail.files).toContainEqual({ content: '# Note 39', path: 'learnings/39.md' });
  });

  it('short-circuits a no-op update without publishing a duplicate version', async () => {
    const v1 = await createBom();
    vi.mocked(skillRegistryStorage.storeFiles).mockClear();

    const same = await service().updateAgentSkill({
      agentId,
      body: v1.content ?? '',
      description: v1.description,
      files: { upsert: [{ content: '# Rules', path: 'references/rules.md' }] },
      note: 'no actual change',
      target: { id: v1.id },
    });

    expect(same.latestVersion).toBe(1);
    const detail = await service().getAgentSkill(agentId, { id: v1.id }, { includeVersions: true });
    expect(detail.versions?.map((v) => v.version)).toEqual([1]);
  });

  it('caps version history when versionLimit is specified', async () => {
    const v1 = await createBom();
    await service().updateAgentSkill({ agentId, body: 'v2', target: { id: v1.id } });
    await service().updateAgentSkill({ agentId, body: 'v3', target: { id: v1.id } });

    const detail = await service().getAgentSkill(
      agentId,
      { id: v1.id },
      { includeVersions: true, versionLimit: 2 },
    );

    expect(detail.versions?.map((v) => v.version)).toEqual([3, 2]);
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

  // Production: three runs of one task agent appended to the same log within
  // minutes; each got STALE three times and gave up on the skill.
  it('merges runs that add to the same log and edit different steps', async () => {
    const log = '# Log\n\n- v1\n';
    const created = await service().createAgentSkill({
      agentId,
      body: 'step one\n\nstep two\n\nstep three',
      description: 'Weekly report',
      files: [{ content: log, path: 'learnings/LOG.md' }],
      name: 'weekly-report',
    });
    const target = { id: created.id };
    const append = (body: string, entry: string) =>
      service().updateAgentSkill({
        agentId,
        baseVersion: 1,
        body,
        files: { upsert: [{ content: `${log}- ${entry}\n`, path: 'learnings/LOG.md' }] },
        target,
      });

    await append('step 1\n\nstep two\n\nstep three', 'run a');
    const updated = await append('step one\n\nstep two\n\nstep 3', 'run b');

    expect(updated.latestVersion).toBe(3);
    expect(updated.content).toBe('step 1\n\nstep two\n\nstep 3');
    const detail = await service().getAgentSkill(agentId, target, { includeFiles: true });
    expect(detail.files).toEqual([
      { content: `${log}- run a\n- run b\n`, path: 'learnings/LOG.md' },
    ]);
  });

  it('answers an edit to the same lines with the text that is there now', async () => {
    const skill = await createBom();
    const edit = (content: string) =>
      service().updateAgentSkill({
        agentId,
        baseVersion: 1,
        files: { upsert: [{ content, path: 'scripts/dedupe.py' }] },
        target: { id: skill.id },
      });
    await edit('print("theirs")');

    await expect(edit('print("mine")')).rejects.toMatchObject({
      code: 'STALE',
      latest: { content: 'print("theirs")', path: 'scripts/dedupe.py', version: 2 },
    });
  });

  it('gives no text to redo on when more parts of the update changed', async () => {
    const skill = await createBom();
    const edit = (who: string) =>
      service().updateAgentSkill({
        agentId,
        baseVersion: 1,
        body: `rewritten by ${who}`,
        files: { upsert: [{ content: `print("${who}")`, path: 'scripts/dedupe.py' }] },
        target: { id: skill.id },
      });
    await edit('theirs');

    // With the body alone, a retry would overwrite the script unchecked.
    const error = await edit('mine').catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'STALE' });
    expect((error as { latest?: unknown }).latest).toBeUndefined();
  });

  it('does not join two additions to one place in a script', async () => {
    const skill = await createBom();
    const append = (line: string) =>
      service().updateAgentSkill({
        agentId,
        baseVersion: 1,
        files: { upsert: [{ content: `print("dedupe")\n${line}`, path: 'scripts/dedupe.py' }] },
        target: { id: skill.id },
      });
    await append('main()');

    await expect(append('run()')).rejects.toMatchObject({ code: 'STALE' });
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
      service().createAgentSkill({
        agentId,
        body: 'x',
        description: 'd',
        files: [{ content: 'x', path: 'scripts/constructor/run.py' }],
        name: 'other-proto',
      }),
    ).rejects.toMatchObject({ code: 'INVALID' });
    await expect(
      service().updateAgentSkill({
        agentId,
        files: { upsert: [{ content: 'x', path: 'scripts/__proto__/run.py' }] },
        target: { name: 'bom-dedupe' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID' });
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

  describe('moveSkillToAgent', () => {
    // Not UTF-8: a rebuild through the text-only create API would lose it.
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

    const installPapercraft = async () => {
      const fileHash = sha256(jpg);
      objects.set(`blob:${fileHash}`, jpg);
      await serverDB.insert(globalFiles).values({
        creator: userId,
        fileType: 'application/zip',
        hashId: 'papercraft-zip',
        size: 1,
        url: 'papercraft.zip',
      });
      return new AgentSkillModel(serverDB, userId).create({
        content: 'See `assets/gallery/01.jpg`.',
        description: 'Paper pop-up books',
        identifier: 'lobehub-papercraft',
        manifest: { description: 'Paper pop-up books', name: 'papercraft' },
        name: 'papercraft',
        resources: { 'assets/gallery/01.jpg': { fileHash, size: jpg.length } },
        source: 'market',
        zipFileHash: 'papercraft-zip',
      });
    };
    const bytesOf = async (resources: Record<string, { fileHash: string }> | null) =>
      skillRegistryStorage.readByHash(
        { db: serverDB, userId },
        resources!['assets/gallery/01.jpg'].fileHash,
      );

    it('keeps binary files through the move, an edit by the agent and the way back', async () => {
      const skill = await installPapercraft();

      const moved = await service().moveSkillToAgent(agentId, skill.id);
      expect(moved).toMatchObject({
        id: skill.id,
        identifier: 'agent-skills:papercraft',
        latestVersion: 1,
        ownerAgentId: agentId,
        // The agent's visibility.
        visibility: 'private',
        zipFileHash: 'papercraft-zip',
      });
      expect(moved.resources).toEqual(skill.resources);
      expect(skillRegistryStorage.storeZip).not.toHaveBeenCalled();
      expect(skillRegistryStorage.storeFiles).not.toHaveBeenCalled();

      const edited = await service().updateAgentSkill({
        agentId,
        body: 'v2',
        target: { id: skill.id },
      });
      expect(edited.latestVersion).toBe(2);
      expect(await bytesOf(edited.resources)).toEqual(jpg);

      const back = await service().promoteAgentSkill(agentId, skill.id, 'private');
      expect(back).toMatchObject({ identifier: 'lobehub-papercraft', ownerAgentId: null });
      expect(await bytesOf(back.resources)).toEqual(jpg);
    });

    it('names the refusals', async () => {
      const skill = await installPapercraft();
      await serverDB
        .insert(agents)
        .values({ id: 'skill-registry-other-agent', plugins: ['lobehub-papercraft'], userId });
      await expect(service().moveSkillToAgent(agentId, skill.id)).rejects.toMatchObject({
        code: 'IN_USE',
      });
      await expect(service().checkMoveToAgent(agentId, skill)).resolves.toMatchObject({
        agents: [{ id: 'skill-registry-other-agent' }],
        kind: 'in-use',
      });

      await serverDB.delete(agents).where(eq(agents.id, 'skill-registry-other-agent'));
      await service().createAgentSkill({
        agentId,
        body: 'x',
        description: 'd',
        name: 'papercraft',
      });
      await expect(service().moveSkillToAgent(agentId, skill.id)).rejects.toMatchObject({
        code: 'NAME_TAKEN',
      });
      await expect(service().moveSkillToAgent(agentId, 'missing')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(service().moveSkillToAgent('missing', skill.id)).rejects.toMatchObject({
        code: 'AGENT_NOT_FOUND',
      });
    });
  });

  it('deletes an agent’s own skill and reports a missing one', async () => {
    const skill = await createBom();
    emitChange.mockClear();

    await expect(service().deleteAgentSkill(agentId, skill.id)).resolves.toMatchObject({
      id: skill.id,
    });
    expect(await service().listAgentSkills(agentId)).toEqual([]);
    // Open clients listing the agent's skills are told to read them again; a refused delete is not news.
    expect(emitChange).toHaveBeenCalledExactlyOnceWith('agentskills', { userIds: [userId] });
    await expect(service().deleteAgentSkill(agentId, skill.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(emitChange).toHaveBeenCalledTimes(1);
  });

  it('announces a published version but not an update that changes nothing', async () => {
    const skill = await createBom();
    expect(emitChange).toHaveBeenCalledWith('agentskills', { userIds: [userId] });
    emitChange.mockClear();

    await service().updateAgentSkill({ agentId, body: 'next', target: { id: skill.id } });
    expect(emitChange).toHaveBeenCalledTimes(1);
    await service().updateAgentSkill({ agentId, body: 'next', target: { id: skill.id } });
    expect(emitChange).toHaveBeenCalledTimes(1);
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
    const release = vi.spyOn(skillRegistryStorage, 'releaseZips').mockResolvedValue();
    const v1 = await createBom();
    const materializedZip = 'materialized-v1-zip-hash';
    await serverDB
      .insert(globalFiles)
      .values({
        creator: userId,
        fileType: 'application/zip',
        hashId: materializedZip,
        size: 128,
        url: `skills/zip/${materializedZip}.zip`,
      })
      .onConflictDoNothing();
    await serverDB
      .update(agentSkillVersions)
      .set({ zipFileHash: materializedZip })
      .where(eq(agentSkillVersions.skillId, v1.id));
    // 99 more versions, each sharing the materialized package.
    await serverDB.insert(agentSkillVersions).values(
      Array.from({ length: 99 }, (_, index) => ({
        content: v1.content ?? '',
        manifest: v1.manifest,
        resources: v1.resources,
        skillId: v1.id,
        userId,
        version: index + 2,
        zipFileHash: materializedZip,
      })),
    );
    await serverDB
      .update(agentSkills)
      .set({ latestVersion: 100, zipFileHash: materializedZip })
      .where(eq(agentSkills.id, v1.id));

    await service().updateAgentSkill({ agentId, body: 'v101', target: { id: v1.id } });
    expect(release).toHaveBeenLastCalledWith(expect.objectContaining({ userId }), [
      materializedZip,
    ]);

    release.mockClear();
    await service().rollbackAgentSkill({
      agentId,
      baseVersion: 101,
      skillId: v1.id,
      toVersion: 50,
    });
    expect(release).toHaveBeenCalledExactlyOnceWith(expect.anything(), [materializedZip]);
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

    it('gives a library skill to an agent only for members who can edit the agent', async () => {
      const workspaceId = await setup('member');
      const skill = await new AgentSkillModel(serverDB, memberId, workspaceId).create({
        content: 'steps',
        description: 'd',
        identifier: 'shared-steps',
        manifest: { description: 'd', name: 'shared-steps' },
        name: 'shared-steps',
        source: 'user',
      });
      const access = new ResourcePermissionModel(serverDB, workspaceId);

      await access.setAccessLevel('agent', ownerAgent, 'use', userId);
      await expect(
        asMember(workspaceId).moveSkillToAgent(ownerAgent, skill.id),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(asMember(workspaceId).checkMoveToAgent(ownerAgent, skill)).rejects.toMatchObject(
        { code: 'FORBIDDEN' },
      );

      await access.setAccessLevel('agent', ownerAgent, 'edit', userId);
      await expect(
        asMember(workspaceId).moveSkillToAgent(ownerAgent, skill.id),
      ).resolves.toMatchObject({ ownerAgentId: ownerAgent, visibility: 'public' });
    });

    it('lets a workspace owner write another member’s agent skills', async () => {
      const workspaceId = await setup('owner');

      await expect(create(memberId, workspaceId)).resolves.toMatchObject({
        ownerAgentId: ownerAgent,
      });
    });
  });
});
