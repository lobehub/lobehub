// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../packages/database/src/core/getTestDB';
import { deleteTestUsers } from '../../packages/database/src/core/testCleanup';
import { files, globalFiles, users } from '../../packages/database/src/schemas';
import type { LobeChatDatabase } from '../../packages/database/src/type';
import { type CleanupOptions, cleanupOrphanedStorage } from './index';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'cleanup-script-user';

const options: CleanupOptions = {
  batchSize: 1,
  createdBefore: new Date('2026-06-01T00:00:00Z'),
  execute: false,
  removeGlobalFile: true,
};

const addFile = async (id: string, hash: string, source?: FileSource) => {
  await serverDB
    .insert(globalFiles)
    .values({
      creator: userId,
      fileType: 'image/png',
      hashId: hash,
      size: 100,
      url: `files/${hash}.png`,
    })
    .onConflictDoNothing();
  await serverDB.insert(files).values({
    createdAt: new Date('2026-01-01T00:00:00Z'),
    fileHash: hash,
    fileType: 'image/png',
    id,
    name: `${id}.png`,
    size: 100,
    source,
    url: `files/${hash}.png`,
    userId,
  });
};

const remaining = async () =>
  (
    await serverDB
      .select({ id: files.id })
      .from(files)
      .where(inArray(files.id, ['tool-orphan', 'tool-shared', 'library']))
  )
    .map((row) => row.id)
    .sort();

beforeEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values({ id: userId });
  await addFile('tool-orphan', 'own', FileSource.ToolResult);
  // Its bytes are shared with a live library upload, so the object must stay.
  await addFile('tool-shared', 'shared', FileSource.ToolResult);
  await addFile('library', 'shared');
});

afterEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(globalFiles);
});

describe('cleanupOrphanedStorage', () => {
  it('a dry run reports what it found and touches nothing', async () => {
    const objectStore = { deleteFiles: vi.fn() };

    const result = await cleanupOrphanedStorage(serverDB, objectStore, options);

    expect(result.found).toEqual([
      { bytes: 200, category: 'toolResult', files: 2, status: 'orphan', userId },
    ]);
    expect(result.deleted).toEqual([]);
    expect(objectStore.deleteFiles).not.toHaveBeenCalled();
    expect(await remaining()).toEqual(['library', 'tool-orphan', 'tool-shared']);
  });

  it('--execute deletes the orphans, removes only unshared objects, and a rerun is a no-op', async () => {
    const objectStore = { deleteFiles: vi.fn() };

    const first = await cleanupOrphanedStorage(serverDB, objectStore, {
      ...options,
      execute: true,
    });

    expect(first.deleted).toEqual([
      { bytes: 200, category: 'toolResult', files: 2, status: 'orphan', userId },
    ]);
    expect(objectStore.deleteFiles.mock.calls).toEqual([[['files/own.png']]]);
    expect(await remaining()).toEqual(['library']);

    objectStore.deleteFiles.mockClear();
    const second = await cleanupOrphanedStorage(serverDB, objectStore, {
      ...options,
      execute: true,
    });

    expect(second).toEqual({ deleted: [], failedObjectKeys: [], found: [] });
    expect(objectStore.deleteFiles).not.toHaveBeenCalled();
  });

  it('reports objects it could not remove after their rows were deleted', async () => {
    const objectStore = { deleteFiles: vi.fn().mockRejectedValue(new Error('S3 down')) };

    const result = await cleanupOrphanedStorage(serverDB, objectStore, {
      ...options,
      execute: true,
    });

    expect(result.failedObjectKeys).toEqual(['files/own.png']);
    expect(await remaining()).toEqual(['library']);
  });

  it('keeps every object when REMOVE_GLOBAL_FILE is off', async () => {
    const objectStore = { deleteFiles: vi.fn() };

    await cleanupOrphanedStorage(serverDB, objectStore, {
      ...options,
      execute: true,
      removeGlobalFile: false,
    });

    expect(objectStore.deleteFiles).not.toHaveBeenCalled();
    expect(await remaining()).toEqual(['library']);
  });
});
