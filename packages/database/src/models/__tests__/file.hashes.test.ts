// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { globalFiles, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'file-model-hashes-test-user';
const fileModel = new FileModel(serverDB, userId);

const hash1 = 'file-model-hashes-test-h1';
const hash2 = 'file-model-hashes-test-h2';
const hash3 = 'file-model-hashes-test-h3';
const testHashes = [hash1, hash2, hash3];

const cleanup = async () => {
  await serverDB.delete(globalFiles).where(inArray(globalFiles.hashId, testHashes));
  await serverDB.delete(users).where(eq(users.id, userId));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await cleanup();
});

describe('FileModel.findUrlsByHashes', () => {
  it('returns a hash-to-url map for recorded hashes in one query', async () => {
    const record = (hashId: string, url: string) => ({
      creator: userId,
      fileType: 'text/plain',
      hashId,
      size: 1,
      url,
    });
    await serverDB
      .insert(globalFiles)
      .values([
        record(hash1, `skills/source_files/blobs/${hash1}`),
        record(hash2, `skills/source_files/blobs/${hash2}`),
        record(hash3, `skills/source_files/blobs/${hash3}`),
      ]);

    expect(await fileModel.findUrlsByHashes([hash1, hash2, hash1, 'missing'])).toEqual(
      new Map([
        [hash1, `skills/source_files/blobs/${hash1}`],
        [hash2, `skills/source_files/blobs/${hash2}`],
      ]),
    );
    expect(await fileModel.findUrlsByHashes([])).toEqual(new Map());
  });
});
