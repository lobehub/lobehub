// @vitest-environment node
import { unzipSync } from 'fflate';
import { sha256 } from 'js-sha256';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentSkillRegistryModel } from '@/database/models/agentSkillRegistry';
import {
  agentDocuments,
  agents,
  agentSkills,
  agentSkillVersions,
  DOCUMENT_FOLDER_TYPE,
  documents,
  globalFiles,
  SKILL_BUNDLE_FILE_TYPE,
  SKILL_FILE_FILE_TYPE,
  SKILL_INDEX_FILE_TYPE,
  SKILL_MANAGEMENT_SOURCE,
  SKILL_SCRIPT_FILE_TYPE,
  SKILL_VERSION_FILE_TYPE,
  USER_SKILL_SOURCE,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { UserSkillService } from '../../userSkill';
import { mockSkillStorage } from '../../userSkill/testUtils';
import { SkillRegistryService } from '../index';
import { skillRegistryStorage } from '../storage';
import { backfillSkillRegistry } from './index';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'skill-backfill-user';
const memberId = 'skill-backfill-member';
const agentA = 'skill-backfill-agent-a';
const agentB = 'skill-backfill-agent-b';

/** Registry object storage stand-in, by key. */
let objects: Map<string, Uint8Array>;
/** User-skill archive storage stand-in, by key. */
let userSkillObjects: Map<string, Uint8Array>;

beforeEach(async () => {
  await serverDB
    .insert(users)
    .values([{ id: userId }, { id: memberId }])
    .onConflictDoNothing();
  await serverDB.insert(agents).values([
    { id: agentA, userId, visibility: 'private' },
    { id: agentB, userId, visibility: 'public' },
  ]);
  objects = new Map();
  userSkillObjects = mockSkillStorage();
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
  await serverDB.delete(documents);
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

const doc = (values: {
  content?: string;
  description?: string;
  fileType: string;
  filename: string;
  parentId?: string;
  source?: string;
  userId?: string;
  workspaceId?: string;
}) => ({
  content: values.content ?? '',
  description: values.description,
  fileType: values.fileType,
  filename: values.filename,
  parentId: values.parentId,
  source: values.source ?? SKILL_MANAGEMENT_SOURCE,
  sourceType: 'agent' as const,
  title: values.filename,
  totalCharCount: values.content?.length ?? 0,
  totalLineCount: 0,
  userId: values.userId ?? userId,
  workspaceId: values.workspaceId,
});

/** An Agent Signal skill bundle: the bundle, its SKILL.md, and a script in a folder. */
const insertAgentBundle = async (
  name: string,
  agentId: string,
  options: { deleted?: boolean; userId?: string; workspaceId?: string } = {},
) => {
  const { workspaceId } = options;
  const author = options.userId ?? userId;
  const [bundle] = await serverDB
    .insert(documents)
    .values(doc({ fileType: SKILL_BUNDLE_FILE_TYPE, filename: name, userId: author, workspaceId }))
    .returning();
  await serverDB.insert(documents).values(
    doc({
      content: `---\nname: ${name}\ndescription: |\n  Deduplicate\n  BOM rows\n---\n\n## Steps\n\nRun the script.\n`,
      fileType: SKILL_INDEX_FILE_TYPE,
      filename: 'SKILL.md',
      parentId: bundle.id,
      userId: author,
      workspaceId,
    }),
  );
  const [folder] = await serverDB
    .insert(documents)
    .values(
      doc({
        fileType: DOCUMENT_FOLDER_TYPE,
        filename: 'scripts',
        parentId: bundle.id,
        userId: author,
        workspaceId,
      }),
    )
    .returning();
  await serverDB.insert(documents).values(
    doc({
      content: 'print("dedupe")',
      fileType: 'custom/document',
      filename: 'dedupe.py',
      parentId: folder.id,
      userId: author,
      workspaceId,
    }),
  );
  await serverDB.insert(agentDocuments).values({
    agentId,
    deletedAt: options.deleted ? new Date() : null,
    documentId: bundle.id,
    userId: author,
    workspaceId,
  });
  return bundle;
};

const createUserSkill = async () => {
  const service = new UserSkillService(serverDB, userId);
  const skill = await service.createSkill({
    body: 'v1 body',
    description: 'How each unit is done',
    files: [{ content: 'echo ok', path: 'scripts/check.sh' }],
    name: 'plan',
    origin: { batchNodeId: 'node-1' },
    title: 'Plan',
  });
  await service.reviseSkill(skill.id, { body: 'v2 body', note: 'second' });
  return (await service.getSkill(skill.id))!;
};

const run = (execute: boolean) =>
  backfillSkillRegistry(serverDB, { batchSize: 2, execute, log: () => {} });

const allSkills = () => serverDB.select().from(agentSkills);

describe('backfillSkillRegistry', () => {
  it('plans in a dry run without writing anything', async () => {
    await insertAgentBundle('bom-dedupe', agentA);
    await insertAgentBundle('stale', agentA, { deleted: true });
    await createUserSkill();
    const zipsBefore = (await serverDB.select().from(globalFiles)).length;

    const result = await run(false);

    expect(result['agent-documents']).toMatchObject({
      migrated: 1,
      scanned: 2,
      skipped: { unbound: 1 },
    });
    expect(result['user-skills']).toMatchObject({ migrated: 1, scanned: 1 });
    expect(await allSkills()).toEqual([]);
    expect(objects.size).toBe(0);
    expect((await serverDB.select().from(globalFiles)).length).toBe(zipsBefore);
  });

  it('moves a bound agent-document skill to the agent’s own skill, files included', async () => {
    const bundle = await insertAgentBundle('bom-dedupe', agentA);
    // Bound to a second agent too: each gets its own copy.
    await serverDB
      .insert(agentDocuments)
      .values({ agentId: agentB, documentId: bundle.id, userId });

    const result = await run(true);

    expect(result['agent-documents']).toMatchObject({ failed: 0, migrated: 2 });
    const model = new AgentSkillRegistryModel(serverDB, userId);
    const skill = await model.findOwned(agentA, { name: 'bom-dedupe' });
    expect(skill).toMatchObject({
      content: '## Steps\n\nRun the script.',
      description: 'Deduplicate BOM rows',
      identifier: 'agent-skills:bom-dedupe',
      latestVersion: 1,
      visibility: 'private',
    });
    expect(Object.keys(skill!.resources ?? {})).toEqual(['scripts/dedupe.py']);
    expect((await model.findVersion(skill!.id, 1))?.origin).toEqual({
      agentId: agentA,
      kind: 'migration',
      sourceDocumentId: bundle.id,
    });
    expect((await model.findOwned(agentB, { name: 'bom-dedupe' }))?.visibility).toBe('public');

    // The legacy documents stay as they were.
    expect((await serverDB.select().from(documents)).length).toBe(4);
  });

  it('keeps a skill the agent already has under that name', async () => {
    await insertAgentBundle('bom-dedupe', agentA);
    const own = await new SkillRegistryService(serverDB, userId).createAgentSkill({
      agentId: agentA,
      body: 'mine',
      description: 'Mine',
      name: 'bom-dedupe',
    });

    const result = await run(true);

    expect(result['agent-documents']).toMatchObject({ migrated: 0, skipped: { nameTaken: 1 } });
    expect((await allSkills()).map((s) => s.id)).toEqual([own.id]);
  });

  it('keeps the workspace of the source rows', async () => {
    const [ws] = await serverDB
      .insert(workspaces)
      .values({ name: 'skill-backfill-ws', primaryOwnerId: userId, slug: 'skill-backfill-ws' })
      .returning();
    await serverDB.update(agents).set({ workspaceId: ws.id });
    await insertAgentBundle('ws-skill', agentA, { workspaceId: ws.id });

    await run(true);

    const [skill] = await allSkills();
    expect(skill).toMatchObject({ ownerAgentId: agentA, userId, workspaceId: ws.id });
    const [version] = await serverDB.select().from(agentSkillVersions);
    expect(version.workspaceId).toBe(ws.id);
  });

  it('writes a workspace agent’s skill as the agent’s creator, whoever wrote the bundle', async () => {
    const [ws] = await serverDB
      .insert(workspaces)
      .values({ name: 'skill-backfill-ws3', primaryOwnerId: userId, slug: 'skill-backfill-ws3' })
      .returning();
    // The bundle's author is a plain member: the registry lets only the
    // agent's creator or a workspace owner change the agent's skills.
    await serverDB.insert(workspaceMembers).values([
      { role: 'owner', userId, workspaceId: ws.id },
      { role: 'member', userId: memberId, workspaceId: ws.id },
    ]);
    await serverDB.update(agents).set({ workspaceId: ws.id });
    const bundle = await insertAgentBundle('their-notes', agentB, {
      userId: memberId,
      workspaceId: ws.id,
    });

    const result = await run(true);

    expect(result['agent-documents']).toMatchObject({ failed: 0, migrated: 1 });
    const [skill] = await allSkills();
    expect(skill).toMatchObject({ ownerAgentId: agentB, userId, workspaceId: ws.id });
    expect(Object.keys(skill.resources ?? {})).toEqual(['scripts/dedupe.py']);
    const [version] = await serverDB.select().from(agentSkillVersions);
    expect(version.origin).toMatchObject({ sourceDocumentId: bundle.id });
    expect((await run(true))['agent-documents']).toMatchObject({ alreadyMigrated: 1 });
  });

  it('carries a pre-archive user skill’s current files into its latest version', async () => {
    const [bundle] = await serverDB
      .insert(documents)
      .values(
        doc({
          description: 'Old checks',
          fileType: SKILL_BUNDLE_FILE_TYPE,
          filename: 'old-checks',
          source: USER_SKILL_SOURCE,
        }),
      )
      .returning();
    const skillMd = (body: string) =>
      `---\nname: old-checks\ndescription: Old checks\n---\n\n${body}\n`;
    await serverDB.insert(documents).values([
      doc({
        content: skillMd('v2 body'),
        fileType: SKILL_INDEX_FILE_TYPE,
        filename: 'SKILL.md',
        parentId: bundle.id,
        source: USER_SKILL_SOURCE,
      }),
      doc({
        content: 'echo legacy',
        fileType: SKILL_SCRIPT_FILE_TYPE,
        filename: 'scripts/check.sh',
        parentId: bundle.id,
        source: USER_SKILL_SOURCE,
      }),
      doc({
        content: '# Notes',
        fileType: SKILL_FILE_FILE_TYPE,
        filename: 'references/notes.md',
        parentId: bundle.id,
        source: USER_SKILL_SOURCE,
      }),
      ...[1, 2].map((version) => ({
        ...doc({
          content: skillMd(`v${version} body`),
          fileType: SKILL_VERSION_FILE_TYPE,
          filename: `v${version}`,
          parentId: bundle.id,
          source: USER_SKILL_SOURCE,
        }),
        metadata: { version },
      })),
    ]);

    const result = await run(true);

    expect(result['user-skills']).toMatchObject({ failed: 0, migrated: 1 });
    const model = new AgentSkillRegistryModel(serverDB, userId);
    const skill = await model.findLibraryByName('old-checks');
    expect(skill).toMatchObject({ content: 'v2 body', latestVersion: 2 });
    expect(Object.keys(skill!.resources ?? {}).sort()).toEqual([
      'references/notes.md',
      'scripts/check.sh',
    ]);
    const v2 = await model.findVersion(skill!.id, 2);
    expect(Object.keys(v2!.resources ?? {}).sort()).toEqual([
      'references/notes.md',
      'scripts/check.sh',
    ]);
    // The zip the latest version points at holds the files too.
    const zip = unzipSync(objects.get(`skills/zip/${v2!.zipFileHash}.zip`)!);
    expect(new TextDecoder().decode(zip['scripts/check.sh'])).toBe('echo legacy');
    // An older pre-archive version never recorded its files: SKILL.md alone.
    const v1 = await model.findVersion(skill!.id, 1);
    expect(v1).toMatchObject({ content: 'v1 body', resources: {} });
  });

  it('moves a user skill into the library with every version, reusing its archives', async () => {
    const legacy = await createUserSkill();
    const archives = [...userSkillObjects.keys()];

    const result = await run(true);

    expect(result['user-skills']).toMatchObject({ failed: 0, migrated: 1 });
    const model = new AgentSkillRegistryModel(serverDB, userId);
    const skill = await model.findLibraryByName('plan');
    expect(skill).toMatchObject({
      content: 'v2 body',
      description: 'How each unit is done',
      identifier: 'user-skills:plan',
      latestVersion: 2,
      ownerAgentId: null,
      visibility: 'private',
    });
    const versions = await model.listVersions(skill!.id);
    expect(versions.map((v) => [v.version, v.note])).toEqual([
      [2, 'second'],
      [1, null],
    ]);
    // Each version points at the archive it was published as; nothing re-zipped.
    expect(versions.map((v) => `skills/user/${v.zipFileHash}.zip`).sort()).toEqual(archives.sort());
    expect([...objects.keys()].some((key) => key.startsWith('skills/zip/'))).toBe(false);
    const v1 = await model.findVersion(skill!.id, 1);
    expect(v1).toMatchObject({ content: 'v1 body' });
    expect(Object.keys(v1!.resources ?? {})).toEqual(['scripts/check.sh']);
    expect(v1!.origin).toEqual({
      kind: 'migration',
      sourceDocumentId: legacy.id,
      sourceOrigin: { batchNodeId: 'node-1' },
    });
  });

  it('skips a user skill whose name the library already holds', async () => {
    await createUserSkill();
    await serverDB.insert(agentSkills).values({
      description: 'imported',
      identifier: 'plan',
      name: 'plan',
      source: 'market',
      userId,
    });

    const result = await run(true);

    expect(result['user-skills']).toMatchObject({ migrated: 0, skipped: { nameTaken: 1 } });
  });

  it('does nothing on a second run', async () => {
    await insertAgentBundle('bom-dedupe', agentA);
    await createUserSkill();
    await run(true);
    const skills = await allSkills();
    const versions = await serverDB.select().from(agentSkillVersions);

    const again = await run(true);

    expect(again['agent-documents']).toMatchObject({ alreadyMigrated: 1, migrated: 0 });
    expect(again['user-skills']).toMatchObject({ alreadyMigrated: 1, migrated: 0 });
    expect(await allSkills()).toHaveLength(skills.length);
    expect(await serverDB.select().from(agentSkillVersions)).toHaveLength(versions.length);
    // A dry run after it has nothing left to plan either.
    const planned = await run(false);
    expect(planned['agent-documents']?.migrated).toBe(0);
    expect(planned['user-skills']?.migrated).toBe(0);
  });

  it('stops at the limit and picks up the rest on the next run', async () => {
    await insertAgentBundle('one', agentA);
    await insertAgentBundle('two', agentA);
    await insertAgentBundle('three', agentA);

    const first = await backfillSkillRegistry(serverDB, {
      batchSize: 2,
      execute: true,
      limit: 2,
      stores: ['agent-documents'],
    });
    expect(first['agent-documents']?.migrated).toBe(2);

    const second = await run(true);
    expect(second['agent-documents']).toMatchObject({ alreadyMigrated: 2, migrated: 1 });
    expect(await allSkills()).toHaveLength(3);
  });
});
