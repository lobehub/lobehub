// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { documents, files, knowledgeBaseFiles, knowledgeBases } from '../../../schemas/file';
import { users } from '../../../schemas/user';
import { workspaces } from '../../../schemas/workspace';
import type { LobeChatDatabase } from '../../../type';
import { findFolderPaths } from '../folderPaths';
import { KnowledgeRepo } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'folder-paths-user';
const otherUserId = 'folder-paths-other-user';
const workspaceId = 'folder-paths-workspace';
const kbId = 'folder-paths-kb';
const otherKbId = 'folder-paths-other-kb';

const doc = (id: string, extra: Partial<typeof documents.$inferInsert> = {}) => ({
  content: '',
  fileType: 'custom/folder',
  filename: id,
  id,
  knowledgeBaseId: kbId,
  source: 'document',
  sourceType: 'api' as const,
  title: id,
  totalCharCount: 0,
  totalLineCount: 0,
  userId,
  ...extra,
});

const file = async (
  id: string,
  extra: Partial<typeof files.$inferInsert> = {},
  knowledgeBaseIds: string[] = [kbId],
) => {
  await serverDB
    .insert(files)
    .values({ fileType: 'text/markdown', id, name: 'rest.md', size: 1, url: id, userId, ...extra });
  if (knowledgeBaseIds.length > 0)
    await serverDB
      .insert(knowledgeBaseFiles)
      .values(knowledgeBaseIds.map((knowledgeBaseId) => ({ fileId: id, knowledgeBaseId, userId })));
};

const find = async (ids: string[], knowledgeBaseIds?: string[]) =>
  Object.fromEntries(await findFolderPaths(serverDB, { userId }, { ids, knowledgeBaseIds }));

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(knowledgeBases).values([
    { id: kbId, name: 'KB', userId },
    { id: otherKbId, name: 'Other KB', userId },
  ]);
  await serverDB.insert(documents).values([doc('okx'), doc('trashed', { isDeleted: true })]);
  await serverDB.insert(documents).values(doc('spot', { parentId: 'okx' }));
});

describe('findFolderPaths', () => {
  it('resolves files, pages and folders at any depth, and leaves out the root', async () => {
    await file('file-nested', { parentId: 'spot' });
    await file('file-root');
    await serverDB
      .insert(documents)
      .values(doc('note', { fileType: 'custom/document', parentId: 'okx' }));

    expect(await find(['file-nested', 'file-root', 'note', 'spot', 'okx', 'missing'])).toEqual({
      'file-nested': 'okx/spot/',
      'note': 'okx/',
      'spot': 'okx/',
    });
  });

  it('resolves a page by the folder and library of its file', async () => {
    await file('file-nested', { parentId: 'spot' });
    await serverDB
      .insert(documents)
      .values(
        doc('page', { fileId: 'file-nested', fileType: 'text/markdown', knowledgeBaseId: null }),
      );

    expect(await find(['page'])).toEqual({ page: 'okx/spot/' });
  });

  it('gives no path when a folder on the way up cannot be seen', async () => {
    await serverDB
      .insert(documents)
      .values([
        doc('under-trashed', { parentId: 'trashed' }),
        doc('stranger-folder', { knowledgeBaseId: null, userId: otherUserId }),
      ]);
    await file('in-trashed', { parentId: 'under-trashed' });
    await file('in-stranger', { parentId: 'stranger-folder' }, []);

    expect(await find(['in-trashed', 'in-stranger'])).toEqual({});
  });

  it('does not resolve items of another user', async () => {
    await file('foreign', { parentId: 'okx', userId: otherUserId });

    expect(await find(['foreign'])).toEqual({});
  });

  it('names only folders of the library asked for', async () => {
    await file('shared', { parentId: 'okx' }, [kbId, otherKbId]);

    expect(await find(['shared'])).toEqual({ shared: 'okx/' });
    expect(await find(['shared'], [kbId])).toEqual({ shared: 'okx/' });
    expect(await find(['shared'], [otherKbId])).toEqual({});
    expect(await find(['shared'], [])).toEqual({});
  });

  it('stops on a stored cycle', async () => {
    await serverDB.insert(documents).values([doc('loop-a'), doc('loop-b', { parentId: 'loop-a' })]);
    await serverDB.update(documents).set({ parentId: 'loop-b' }).where(eq(documents.id, 'loop-a'));
    await file('in-loop', { parentId: 'loop-a' });

    expect(await find(['in-loop'])).toEqual({});
  });

  it("hides the caller's private folders from a public agent", async () => {
    await serverDB
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Team', primaryOwnerId: userId, slug: workspaceId });
    await serverDB
      .insert(documents)
      .values(doc('private-folder', { knowledgeBaseId: null, visibility: 'private', workspaceId }));
    await file('team-file', { parentId: 'private-folder', visibility: 'public', workspaceId }, []);

    const params = { ids: ['team-file'] };
    expect((await findFolderPaths(serverDB, { userId, workspaceId }, params)).size).toBe(1);
    expect(
      (
        await findFolderPaths(
          serverDB,
          { callerAgentVisibility: 'public', userId, workspaceId },
          params,
        )
      ).size,
    ).toBe(0);
  });

  it('runs one query for a whole batch', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => file(`file-${index}`, { parentId: 'spot' })),
    );
    const execute = vi.spyOn(serverDB, 'execute');

    const paths = await find(Array.from({ length: 20 }, (_, index) => `file-${index}`));

    expect(Object.keys(paths)).toHaveLength(20);
    expect(execute).toHaveBeenCalledTimes(1);
    execute.mockRestore();
  });
});

describe('KnowledgeRepo.query — includePath', () => {
  it('reports paths only when asked', async () => {
    await file('file-nested', { parentId: 'spot' });
    const repo = new KnowledgeRepo(serverDB, userId);
    const params = { knowledgeBaseId: kbId, parentId: 'spot' };

    const [plain] = await repo.query(params);
    const [located] = await repo.query({ ...params, includePath: true });

    expect(plain).not.toHaveProperty('path');
    expect(located.path).toBe('okx/spot/rest.md');
  });
});
