// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentSkills,
  agentSkillVersions,
  globalFiles,
  users,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentSkillModel } from '@/database/models/agentSkill';
import { FileModel } from '@/database/models/file';

import { SkillImporter } from './importer';

const mocks = vi.hoisted(() => ({
  deleteFiles: vi.fn(),
  file: {} as Record<string, unknown>,
  parseZipPackage: vi.fn(),
  uploadBuffer: vi.fn(),
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    deleteFiles = mocks.deleteFiles;
    downloadFileToLocal = async () => ({
      cleanup: async () => {},
      file: mocks.file,
      filePath: '/tmp/skill.zip',
    });
    uploadBuffer = mocks.uploadBuffer;
  },
}));
vi.mock('./parser', () => ({
  SkillParser: class {
    parseZipPackage = mocks.parseZipPackage;
  },
}));
vi.mock(import('node:fs/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  readFile: vi.fn().mockResolvedValue(Buffer.from('zip')),
}));

describe('SkillImporter.publishPackage', () => {
  let db: LobeChatDatabase;
  let userId: string;
  let importer: SkillImporter;

  /** The next upload holds this package. */
  const upload = async (content: string, name = 'deploy') => {
    const zipHash = `${userId}-${name}-${content}`.slice(0, 64);
    await db
      .insert(globalFiles)
      .values({ creator: userId, fileType: 'application/zip', hashId: zipHash, size: 1, url: 'z' })
      .onConflictDoNothing();
    mocks.parseZipPackage.mockResolvedValue({
      content,
      manifest: { description: `About ${name}`, name },
      resources: new Map(),
      zipHash,
    });
  };
  const versions = (skillId: string) =>
    db.query.agentSkillVersions.findMany({
      orderBy: asc(agentSkillVersions.version),
      where: eq(agentSkillVersions.skillId, skillId),
    });

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.file = {};
    db = await getTestDB();
    userId = `publish-${Date.now()}`;
    await db.insert(users).values({ id: userId });
    importer = new SkillImporter(db, userId);
  });

  afterEach(async () => {
    await db.delete(users).where(eq(users.id, userId));
    await db.delete(globalFiles);
  });

  it('publishes each package as the next version of the same skill', async () => {
    await upload('v1');
    const first = await importer.publishPackage({ note: 'first', zipFileId: 'f' });
    await upload('v2');
    const second = await importer.publishPackage({
      baseVersion: 1,
      id: first.skill.id,
      zipFileId: 'f',
    });

    expect(first).toMatchObject({ skill: { latestVersion: 1 }, status: 'created' });
    expect(second).toMatchObject({
      skill: { id: first.skill.id, identifier: first.skill.identifier, latestVersion: 2 },
      status: 'updated',
    });
    expect(await versions(first.skill.id)).toMatchObject([
      { content: 'v1', note: 'first', origin: { kind: 'import' } },
      { content: 'v2', note: null },
    ]);
  });

  it('refuses a package made from an older version, unless forced', async () => {
    await upload('v1');
    const { skill } = await importer.publishPackage({ zipFileId: 'f' });
    await upload('from the desktop');
    await importer.publishPackage({ baseVersion: 1, id: skill.id, zipFileId: 'f' });
    await upload('from the laptop');

    await expect(
      importer.publishPackage({ baseVersion: 1, id: skill.id, zipFileId: 'f' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    // The folder was never linked, so it cannot say what it was made from.
    await expect(importer.publishPackage({ zipFileId: 'f' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    const forced = await importer.publishPackage({ force: true, id: skill.id, zipFileId: 'f' });
    expect(forced.skill.latestVersion).toBe(3);
    expect((await versions(skill.id)).map(({ content }) => content)).toEqual([
      'v1',
      'from the desktop',
      'from the laptop',
    ]);
  });

  it('adds no version for a package the library already has', async () => {
    await upload('v1');
    const { skill } = await importer.publishPackage({ zipFileId: 'f' });

    const again = await importer.publishPackage({ zipFileId: 'f' });

    expect(again).toMatchObject({ skill: { id: skill.id, latestVersion: 1 }, status: 'unchanged' });
  });

  it('does not take a package for unchanged once its front matter was edited in the app', async () => {
    await upload('v1');
    const { skill } = await importer.publishPackage({ zipFileId: 'f' });
    await new AgentSkillModel(db, userId).update(skill.id, {
      manifest: { ...skill.manifest, license: 'MIT' },
    });

    await expect(
      importer.publishPackage({ baseVersion: 1, id: skill.id, zipFileId: 'f' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const forced = await importer.publishPackage({ force: true, id: skill.id, zipFileId: 'f' });
    expect(forced).toMatchObject({ skill: { latestVersion: 3 }, status: 'updated' });
    expect(forced.skill.manifest).not.toHaveProperty('license');
  });

  describe('the upload a package came through', () => {
    /** As `lh skill push` uploads it: a file record of its own, on the object it was put at. */
    const uploadFile = async (
      content: string,
      ref: { kind?: 'skill'; type: 'library' | 'other' },
    ) => {
      await upload(content);
      const { zipHash } = await mocks.parseZipPackage();
      const url = `files/2026-12-26/${zipHash}.zip`;
      await db.update(globalFiles).set({ url }).where(eq(globalFiles.hashId, zipHash));
      const model = new FileModel(db, userId);
      const { id } = await model.create({
        fileHash: zipHash,
        fileType: 'application/zip',
        name: 'deploy.zip',
        ref,
        size: 1000,
        url,
      });
      mocks.file = (await model.findById(id))!;
      return { url, usage: () => model.countUsage(), zipHash };
    };
    const storedAt = async (hash: string) =>
      (await db.query.globalFiles.findFirst({ where: eq(globalFiles.hashId, hash) }))?.url;

    it('is removed once the package is stored, and no longer counts as storage', async () => {
      const { url, usage, zipHash } = await uploadFile('v1', { kind: 'skill', type: 'other' });
      expect(await usage()).toBe(1000);

      const { skill } = await importer.publishPackage({ zipFileId: 'f' });

      expect(await usage()).toBe(0);
      expect(mocks.uploadBuffer).toHaveBeenCalledWith(
        `skills/zip/${zipHash}.zip`,
        expect.anything(),
        'application/zip',
      );
      expect(mocks.deleteFiles.mock.calls).toEqual([[[url]]]);
      expect(await storedAt(zipHash)).toBe(`skills/zip/${zipHash}.zip`);
      expect((await versions(skill.id))[0].zipFileHash).toBe(zipHash);
    });

    it('is removed when the package is refused', async () => {
      await upload('v1');
      await importer.publishPackage({ zipFileId: 'f' });
      const { url, usage, zipHash } = await uploadFile('v2', { kind: 'skill', type: 'other' });

      await expect(importer.publishPackage({ zipFileId: 'f' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });

      expect(await usage()).toBe(0);
      expect(mocks.deleteFiles.mock.calls).toEqual([[[url]]]);
      expect(await storedAt(zipHash)).toBeUndefined();
    });

    it('stays when it is a file of the user’s library', async () => {
      const { usage } = await uploadFile('v1', { type: 'library' });

      await importer.publishPackage({ zipFileId: 'f' });

      expect(await usage()).toBe(1000);
      expect(mocks.deleteFiles).not.toHaveBeenCalled();
    });
  });

  it('renames a skill with its folder, but not onto another skill', async () => {
    await upload('v1');
    const { skill } = await importer.publishPackage({ zipFileId: 'f' });
    await upload('v1', 'review');
    await importer.publishPackage({ zipFileId: 'f' });

    await upload('v2', 'review');
    await expect(
      importer.publishPackage({ baseVersion: 1, force: true, id: skill.id, zipFileId: 'f' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    await upload('v2', 'ship');
    const renamed = await importer.publishPackage({
      baseVersion: 1,
      id: skill.id,
      zipFileId: 'f',
    });
    expect(renamed.skill).toMatchObject({ id: skill.id, latestVersion: 2, name: 'ship' });
  });

  it('does not bring back a deleted skill, or publish over a teammate’s', async () => {
    await upload('v1');
    const { skill } = await importer.publishPackage({ zipFileId: 'f' });
    await db.delete(agentSkills).where(eq(agentSkills.id, skill.id));
    await expect(
      importer.publishPackage({ baseVersion: 1, id: skill.id, zipFileId: 'f' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const teammate = `${userId}-mate`;
    await db.insert(users).values({ id: teammate });
    const [workspace] = await db
      .insert(workspaces)
      .values({ name: 'WS', primaryOwnerId: teammate, slug: `ws-${userId}` })
      .returning();
    await new SkillImporter(db, teammate, workspace.id).publishPackage({ zipFileId: 'f' });
    await upload('v2');
    const member = new SkillImporter(db, userId, workspace.id, { workspaceRole: 'member' });
    await expect(member.publishPackage({ force: true, zipFileId: 'f' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await db.delete(users).where(eq(users.id, teammate));
  });
});
