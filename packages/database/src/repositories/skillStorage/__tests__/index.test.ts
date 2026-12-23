// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { AgentSkillModel } from '../../../models/agentSkill';
import { agentSkills, agentSkillVersions, files, globalFiles, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import {
  type DroppedSkillVersion,
  MAX_DROPPED_VERSIONS_PER_PUBLISH,
  MAX_SKILL_VERSIONS,
} from '../../../utils/skillVersionRetention';
import { type DeleteObjects, SkillStorageRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const repository = new SkillStorageRepository(serverDB);

const userId = 'skill-zip-user';
const otherUserId = 'skill-zip-other';

const zip = (hash: string, url = `skills/zip/${hash}.zip`) => ({
  creator: userId,
  fileType: 'application/zip',
  hashId: hash,
  size: 1,
  url,
});

/** Packages stored long enough ago that no publish is still using them. */
const storeZips = async (...rows: ReturnType<typeof zip>[]) => {
  await serverDB
    .insert(globalFiles)
    .values(rows.map((row) => ({ ...row, accessedAt: sql`now() - interval '1 day'` })));
};

/** This file's own rows: the server database is shared with other test files. */
const storedHashes = async () =>
  (
    await serverDB
      .select({ hash: globalFiles.hashId })
      .from(globalFiles)
      .where(eq(globalFiles.creator, userId))
  )
    .map((row) => row.hash)
    .sort();

const createSkill = async (name: string, owner: string, zipFileHash: string | null = null) => {
  const [skill] = await serverDB
    .insert(agentSkills)
    .values({
      content: '#',
      description: 'd',
      identifier: name,
      latestVersion: 1,
      name,
      source: 'user',
      userId: owner,
      zipFileHash,
    })
    .returning();
  return skill;
};

const deleteObjects = vi.fn<DeleteObjects>();

beforeEach(async () => {
  deleteObjects.mockReset().mockResolvedValue([]);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

describe('SkillStorageRepository', () => {
  it('deletes the row and the object of a package nothing references', async () => {
    await storeZips(zip('unused'), zip('bystander'));

    expect(
      await repository.releaseUnusedZips(['unused', 'unused', 'missing'], deleteObjects),
    ).toEqual(['unused']);

    expect(deleteObjects.mock.calls).toEqual([[['skills/zip/unused.zip']]]);
    expect(await storedHashes()).toEqual(['bystander']);
  });

  it('keeps a package another version, skill or file still references', async () => {
    await storeZips(zip('by-version'), zip('by-skill'), zip('by-file'), zip('unused'));
    const skill = await createSkill('versioned', otherUserId);
    await serverDB.insert(agentSkillVersions).values({
      content: '#',
      skillId: skill.id,
      userId: otherUserId,
      version: 1,
      zipFileHash: 'by-version',
    });
    await createSkill('current', otherUserId, 'by-skill');
    await serverDB.insert(files).values({
      fileHash: 'by-file',
      fileType: 'application/zip',
      name: 'upload.zip',
      size: 1,
      url: 'files/upload.zip',
      userId: otherUserId,
    });

    await repository.releaseUnusedZips(
      ['by-version', 'by-skill', 'by-file', 'unused'],
      deleteObjects,
    );

    expect(deleteObjects.mock.calls).toEqual([[['skills/zip/unused.zip']]]);
    expect(await storedHashes()).toEqual(['by-file', 'by-skill', 'by-version']);
  });

  it('keeps a package reserved again by a publish still in progress', async () => {
    await storeZips(zip('returning'));
    await repository.reserve(zip('returning'));

    expect(await repository.releaseUnusedZips(['returning'], deleteObjects)).toEqual([]);
    expect(deleteObjects).not.toHaveBeenCalled();
    expect(await storedHashes()).toEqual(['returning']);
  });

  it('keeps a package another skill ships as one of its files', async () => {
    const fileKey = 'skills/source_files/parent/archives/helper.zip';
    await storeZips(zip('helper', fileKey));

    expect(await repository.reserve(zip('helper'))).toBe(fileKey);
    await serverDB.update(globalFiles).set({ accessedAt: sql`now() - interval '1 day'` });

    expect(await repository.releaseUnusedZips(['helper'], deleteObjects)).toEqual([]);
    expect(deleteObjects).not.toHaveBeenCalled();
    expect(await storedHashes()).toEqual(['helper']);
  });

  it('points a package stored anywhere else at its own key', async () => {
    await storeZips(zip('upload', 'files/upload.zip'));

    expect(await repository.reserve(zip('upload'))).toBe('skills/zip/upload.zip');
    expect(await repository.reserve(zip('fresh'))).toBe('skills/zip/fresh.zip');
  });

  it('never touches an object outside the skill package prefix', async () => {
    await storeZips(zip('upload', 'files/upload.zip'));

    expect(await repository.releaseUnusedZips(['upload'], deleteObjects)).toEqual([]);
    expect(await storedHashes()).toEqual(['upload']);
  });

  it('keeps the row when deleting the object fails', async () => {
    await storeZips(zip('unused'));
    deleteObjects.mockRejectedValue(new Error('storage down'));

    await expect(repository.releaseUnusedZips(['unused'], deleteObjects)).rejects.toThrow(
      'storage down',
    );
    expect(await storedHashes()).toEqual(['unused']);
  });

  it('keeps only the rows of the objects storage refused to delete', async () => {
    await storeZips(zip('deleted'), zip('refused'));
    deleteObjects.mockResolvedValue(['skills/zip/refused.zip']);

    expect(await repository.releaseUnusedZips(['deleted', 'refused'], deleteObjects)).toEqual([
      'deleted',
    ]);
    expect(await storedHashes()).toEqual(['refused']);
  });

  it('releases a package dropped while reserved on a later publish', async () => {
    const skill = await createSkill('rapid', userId);
    const model = new AgentSkillModel(serverDB, userId);
    const publish = async (version: number) => {
      const droppedVersions: DroppedSkillVersion[] = [];
      await repository.reserve(zip(`zip-${version}`));
      await model.update(
        skill.id,
        { content: `# ${version}`, zipFileHash: `zip-${version}` },
        { droppedVersions },
      );
      await repository.releaseUnusedZips(
        droppedVersions.flatMap((item) => item.zipFileHash ?? []),
        deleteObjects,
      );
    };
    for (let version = 2; version <= MAX_SKILL_VERSIONS + 5; version++) await publish(version);
    expect(deleteObjects).not.toHaveBeenCalled();

    await serverDB.update(globalFiles).set({ accessedAt: sql`now() - interval '1 day'` });
    await publish(MAX_SKILL_VERSIONS + 6);

    const stored = await storedHashes();
    expect(stored).toHaveLength(MAX_SKILL_VERSIONS);
    expect(stored).not.toContain('zip-6');
    expect(stored).toContain('zip-7');
  });

  it('releases what a publish past the version limit dropped, and only that', async () => {
    const count = 1119;
    const hashOf = (version: number) => `zip-${version}`;
    await storeZips(...Array.from({ length: count }, (_, index) => zip(hashOf(index + 1))));
    const skill = await createSkill('runaway', userId, hashOf(count));
    await serverDB
      .update(agentSkills)
      .set({ latestVersion: count })
      .where(eq(agentSkills.id, skill.id));
    await serverDB.insert(agentSkillVersions).values(
      Array.from({ length: count }, (_, index) => ({
        content: '#',
        skillId: skill.id,
        userId,
        version: index + 1,
        // Version 1's package came back as version 1100's, which is kept.
        zipFileHash: hashOf(index + 1 === 1100 ? 1 : index + 1),
      })),
    );

    const droppedVersions: DroppedSkillVersion[] = [];
    await new AgentSkillModel(serverDB, userId).update(
      skill.id,
      { content: '# next' },
      { droppedVersions },
    );
    expect(droppedVersions).toHaveLength(MAX_DROPPED_VERSIONS_PER_PUBLISH);
    await repository.releaseUnusedZips(
      droppedVersions.flatMap((version) => version.zipFileHash ?? []),
      deleteObjects,
    );

    const kept = new Set(await storedHashes());
    expect(kept.size).toBe(count - (MAX_DROPPED_VERSIONS_PER_PUBLISH - 1));
    expect(kept.has(hashOf(1))).toBe(true);
    expect(kept.has(hashOf(2))).toBe(false);
    expect(kept.has(hashOf(MAX_DROPPED_VERSIONS_PER_PUBLISH))).toBe(false);
    expect(kept.has(hashOf(MAX_DROPPED_VERSIONS_PER_PUBLISH + 1))).toBe(true);
  });

  describe('findSupersededFiles', () => {
    const file = (hash: string, url: string) => ({ ...zip(hash, url), fileType: 'text/plain' });
    const meta = (fileHash: string) => ({ fileHash, size: 1 });

    it('names the copies the content no longer points at, never the one it does', async () => {
      await storeZips(
        file('rules', 'skills/source_files/zip-9/rules.md'),
        file('log-1', 'skills/source_files/zip-1/LOG.md'),
      );

      expect(
        await repository.findSupersededFiles([
          {
            resources: { 'LOG.md': meta('log-1'), 'rules.md': meta('rules') },
            zipFileHash: 'zip-1',
          },
          { resources: { 'rules.md': meta('rules') }, zipFileHash: 'zip-2' },
          { resources: { 'rules.md': meta('rules') }, zipFileHash: 'zip-9' },
        ]),
      ).toEqual(['skills/source_files/zip-1/rules.md', 'skills/source_files/zip-2/rules.md']);
    });

    it('leaves content alone when its current object is unknown or outside the prefix', async () => {
      await storeZips(file('uploaded', 'files/upload.md'));

      expect(
        await repository.findSupersededFiles([
          {
            resources: { 'a.md': meta('uploaded'), 'b.md': meta('missing') },
            zipFileHash: 'zip-1',
          },
          { resources: { 'a.md': meta('uploaded') }, zipFileHash: null },
          { resources: null, zipFileHash: 'zip-2' },
        ]),
      ).toEqual([]);
    });
  });
});
