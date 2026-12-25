// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { AgentSkillModel } from '../../../models/agentSkill';
import { agentSkills, agentSkillVersions, files, globalFiles, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MAX_SKILL_VERSIONS } from '../../../utils/skillVersionRetention';
import { type DeleteObjects, SkillZipRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const repository = new SkillZipRepository(serverDB);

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

describe('SkillZipRepository', () => {
  it('deletes the row and the object of a package nothing references', async () => {
    await storeZips(zip('unused'), zip('bystander'));

    expect(await repository.releaseUnused(['unused', 'unused', 'missing'], deleteObjects)).toEqual([
      'unused',
    ]);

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

    await repository.releaseUnused(['by-version', 'by-skill', 'by-file', 'unused'], deleteObjects);

    expect(deleteObjects.mock.calls).toEqual([[['skills/zip/unused.zip']]]);
    expect(await storedHashes()).toEqual(['by-file', 'by-skill', 'by-version']);
  });

  it('keeps a package reserved again by a publish still in progress', async () => {
    await storeZips(zip('returning'));
    await repository.reserve(zip('returning'));

    expect(await repository.releaseUnused(['returning'], deleteObjects)).toEqual([]);
    expect(deleteObjects).not.toHaveBeenCalled();
    expect(await storedHashes()).toEqual(['returning']);
  });

  it('keeps a package another skill ships as one of its files', async () => {
    const fileKey = 'skills/source_files/parent/archives/helper.zip';
    await storeZips(zip('helper', fileKey));

    expect(await repository.reserve(zip('helper'))).toBe(fileKey);
    await serverDB.update(globalFiles).set({ accessedAt: sql`now() - interval '1 day'` });

    expect(await repository.releaseUnused(['helper'], deleteObjects)).toEqual([]);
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

    expect(await repository.releaseUnused(['upload'], deleteObjects)).toEqual([]);
    expect(await storedHashes()).toEqual(['upload']);
  });

  it('keeps the row when deleting the object fails', async () => {
    await storeZips(zip('unused'));
    deleteObjects.mockRejectedValue(new Error('storage down'));

    await expect(repository.releaseUnused(['unused'], deleteObjects)).rejects.toThrow(
      'storage down',
    );
    expect(await storedHashes()).toEqual(['unused']);
  });

  it('keeps only the rows of the objects storage refused to delete', async () => {
    await storeZips(zip('deleted'), zip('refused'));
    deleteObjects.mockResolvedValue(['skills/zip/refused.zip']);

    expect(await repository.releaseUnused(['deleted', 'refused'], deleteObjects)).toEqual([
      'deleted',
    ]);
    expect(await storedHashes()).toEqual(['refused']);
  });

  it('releases a package dropped while reserved on a later publish', async () => {
    const skill = await createSkill('rapid', userId);
    const model = new AgentSkillModel(serverDB, userId);
    const publish = async (version: number) => {
      const droppedZips: string[] = [];
      await repository.reserve(zip(`zip-${version}`));
      await model.update(
        skill.id,
        { content: `# ${version}`, zipFileHash: `zip-${version}` },
        { droppedZips },
      );
      await repository.releaseUnused(droppedZips, deleteObjects);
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

    const droppedZips: string[] = [];
    await new AgentSkillModel(serverDB, userId).update(
      skill.id,
      { content: '# next' },
      { droppedZips },
    );
    expect(droppedZips).toHaveLength(count + 1 - MAX_SKILL_VERSIONS);
    await repository.releaseUnused(droppedZips, deleteObjects);

    const kept = new Set(await storedHashes());
    expect(deleteObjects.mock.calls.flat(2)).toHaveLength(1019);
    expect(kept.has(hashOf(1))).toBe(true);
    expect(kept.has(hashOf(1020))).toBe(false);
    expect(kept.has(hashOf(1021))).toBe(true);
    expect(kept.has(hashOf(count))).toBe(true);
  });

  describe('releaseUpload', () => {
    const url = 'files/2026-12-26/pkg.zip';
    const release = () => repository.releaseUpload({ hash: 'pkg', url }, deleteObjects);

    it('deletes the object once the package is stored elsewhere, and keeps the package', async () => {
      await storeZips(zip('pkg'));
      await release();
      expect(deleteObjects.mock.calls).toEqual([[[url]]]);
      expect(await storedHashes()).toEqual(['pkg']);
    });

    it('deletes the object and its row when nothing took the package', async () => {
      await storeZips(zip('pkg', url));
      await release();
      expect(deleteObjects.mock.calls).toEqual([[[url]]]);
      expect(await storedHashes()).toEqual([]);
    });

    it('keeps the row of an object storage refused to delete', async () => {
      await storeZips(zip('pkg', url));
      deleteObjects.mockResolvedValue([url]);
      await release();
      expect(await storedHashes()).toEqual(['pkg']);
    });

    it('keeps an object a skill or another file still uses', async () => {
      await storeZips(zip('pkg', url));
      const skill = await createSkill('imported', otherUserId, 'pkg');
      await release();

      await serverDB.delete(agentSkills).where(eq(agentSkills.id, skill.id));
      await serverDB.insert(files).values({
        fileHash: 'pkg',
        fileType: 'application/zip',
        name: 'pkg.zip',
        size: 1,
        url,
        userId: otherUserId,
      });
      await release();

      expect(deleteObjects).not.toHaveBeenCalled();
      expect(await storedHashes()).toEqual(['pkg']);
    });

    it('never deletes a stored package that was uploaded again', async () => {
      await storeZips(zip('pkg'));
      await repository.releaseUpload({ hash: 'pkg', url: 'skills/zip/pkg.zip' }, deleteObjects);
      expect(deleteObjects).not.toHaveBeenCalled();
      expect(await storedHashes()).toEqual(['pkg']);
    });
  });
});
