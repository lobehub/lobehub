// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import type { NewFile } from '../../schemas';
import { files, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileUsageModel } from '../fileUsage';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'file-usage-coverage-user';
const otherUserId = 'file-usage-coverage-other';
const workspaceId = 'file-usage-coverage-workspace';

const file = (id: string, size: number, extra: Partial<NewFile> = {}): NewFile => ({
  fileType: 'application/zip',
  id,
  name: `${id}.zip`,
  size,
  url: `files/2026-12-25/${id}.zip`,
  userId,
  workspaceId,
  ...extra,
});

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'File usage coverage',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('FileUsageModel coverage', () => {
  it('breaks a byte tie by key', async () => {
    await serverDB
      .insert(files)
      .values([file('tie-zip', 50), file('tie-png', 50, { fileType: 'image/png' })]);

    const { byCategory } = await new FileUsageModel(serverDB, userId, workspaceId).summarize();

    expect(byCategory.map(({ bytes, key }) => [key, bytes])).toEqual([
      ['image', 50],
      ['other', 50],
    ]);
  });

  it('lists the largest files of the personal space without a workspace scope', async () => {
    await serverDB
      .insert(files)
      .values([file('personal', 7, { workspaceId: null }), file('in-workspace', 9)]);

    const { items, total } = await new FileUsageModel(serverDB, userId).listLargest({
      limit: 10,
      offset: 0,
    });

    expect(total).toBe(1);
    expect(items.map(({ id, openable }) => [id, openable])).toEqual([['personal', true]]);
  });

  it('previews a cleanup of the personal space as the caller’s own files', async () => {
    await serverDB
      .insert(files)
      .values([file('personal-zip', 30, { workspaceId: null })]);

    const personal = new FileUsageModel(serverDB, userId);
    const { items } = await personal.listLargest({ limit: 10, offset: 0 });
    const preview = await personal.previewCleanup({ keys: items.map(({ key }) => key) });

    expect(preview).toEqual({ bytes: 30, files: 1, hiddenFiles: 0, privateFiles: 0 });
  });
});
