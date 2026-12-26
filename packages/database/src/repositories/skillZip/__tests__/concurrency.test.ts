// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentSkills, agentSkillVersions, globalFiles, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { SkillZipRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const repository = new SkillZipRepository(serverDB);

const userId = 'skill-zip-concurrency-user';
const skillId = 'skill-zip-concurrency-skill';
// Specific to this file: other suites leave `global_files` rows in the shared database.
const hash = 'skill-zip-concurrency-package';
const key = `skills/zip/${hash}.zip`;
const zip = {
  creator: userId,
  fileType: 'application/zip',
  hashId: hash,
  size: 1,
  url: key,
};
const version = { content: '#', skillId, userId, version: 1, zipFileHash: zip.hashId };

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
/** Long enough for a statement to reach the lock it is expected to wait on. */
const reachLock = () => new Promise((resolve) => setTimeout(resolve, 200));

let objects: Set<string>;
const deleteObjects = async (keys: string[]) => {
  for (const item of keys) objects.delete(item);
  return [];
};

beforeEach(async () => {
  objects = new Set([key]);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agentSkills).values({
    description: 'd',
    id: skillId,
    identifier: 'skill',
    name: 'skill',
    source: 'user',
    userId,
  });
  await serverDB.insert(globalFiles).values({ ...zip, accessedAt: sql`now() - interval '1 day'` });
});

afterEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

// Two transactions at once need two connections; PGlite has one.
describe.skipIf(process.env.TEST_SERVER_DB !== '1')('SkillZipRepository races', () => {
  it('keeps the upload of a writer that stores the package while it is being released', async () => {
    const deleting = deferred();
    const proceed = deferred();
    const release = repository.releaseUnused([zip.hashId], async (keys) => {
      deleting.resolve();
      await proceed.promise;
      return deleteObjects(keys);
    });
    await deleting.promise;

    const store = repository.reserve(zip).then(() => objects.add(key));
    await reachLock();
    proceed.resolve();
    await Promise.all([release, store]);
    await serverDB.insert(agentSkillVersions).values(version);

    expect(objects.has(key)).toBe(true);
    expect(
      await serverDB.select().from(globalFiles).where(eq(globalFiles.hashId, zip.hashId)),
    ).toHaveLength(1);
  });

  it('sees a version still being inserted with the package', async () => {
    const inserted = deferred();
    const proceed = deferred();
    const publish = serverDB.transaction(async (tx) => {
      await tx.insert(agentSkillVersions).values(version);
      inserted.resolve();
      await proceed.promise;
    });
    await inserted.promise;

    const release = repository.releaseUnused([zip.hashId], deleteObjects);
    await reachLock();
    proceed.resolve();
    await publish;

    expect(await release).toEqual([]);
    expect(objects.has(key)).toBe(true);
    const [row] = await serverDB.select().from(agentSkillVersions);
    expect(row.zipFileHash).toBe(zip.hashId);
  });
});
