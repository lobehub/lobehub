// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { globalFiles, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'file-model-hashes-test-user';
const fileModel = new FileModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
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
        record('h1', 'skills/source_files/blobs/h1'),
        record('h2', 'skills/source_files/blobs/h2'),
        record('h3', 'skills/source_files/blobs/h3'),
      ]);

    expect(await fileModel.findUrlsByHashes(['h1', 'h2', 'h1', 'missing'])).toEqual(
      new Map([
        ['h1', 'skills/source_files/blobs/h1'],
        ['h2', 'skills/source_files/blobs/h2'],
      ]),
    );
    expect(await fileModel.findUrlsByHashes([])).toEqual(new Map());
  });
});
