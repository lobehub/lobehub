// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { GenerationModel } from '../../../models/generation';
import type { NewFile } from '../../../schemas';
import {
  documents,
  files,
  generationBatches,
  generations,
  generationTopics,
  globalFiles,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { FileDeletionRepository } from '../index';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {};
  }),
}));

const serverDB: LobeChatDatabase = await getTestDB();

const adminId = 'cleanup-admin';
const memberId = 'cleanup-member';
const workspaceId = 'cleanup-workspace';
const otherWorkspaceId = 'cleanup-other-workspace';

const file = (id: string, extra: Partial<NewFile> = {}): NewFile => ({
  fileType: 'image/png',
  id,
  name: `${id}.png`,
  size: 1,
  url: `files/${id}.png`,
  userId: memberId,
  visibility: 'private',
  workspaceId,
  ...extra,
});

const remainingIds = async () =>
  (await serverDB.select({ id: files.id }).from(files).orderBy(files.id)).map(({ id }) => id);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values([{ id: adminId }, { id: memberId }]);
  await serverDB.insert(workspaces).values(
    [workspaceId, otherWorkspaceId].map((id) => ({
      id,
      name: id,
      primaryOwnerId: adminId,
      slug: id,
    })),
  );
});

afterEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

describe('FileDeletionRepository entireWorkspace', () => {
  const admin = () =>
    new FileDeletionRepository(serverDB, adminId, workspaceId, { entireWorkspace: true });

  it('deletes private and trashed files of other members, with their mirror documents', async () => {
    await serverDB
      .insert(files)
      .values([
        file('private'),
        file('trashed', { deletedAt: new Date(), isDeleted: true }),
        file('kept'),
      ]);
    await serverDB.insert(documents).values({
      fileId: 'private',
      fileType: 'image/png',
      id: 'mirror',
      source: 'files/private.png',
      sourceType: 'file',
      totalCharCount: 0,
      totalLineCount: 0,
      userId: memberId,
      visibility: 'private',
      workspaceId,
    });

    const { deleted, released } = await admin().deleteStillMatching(
      ['private', 'trashed'],
      undefined,
    );

    expect(deleted.map(({ id }) => id)).toEqual(['private', 'trashed']);
    expect(released.map(({ url }) => url).sort()).toEqual([
      'files/private.png',
      'files/trashed.png',
    ]);
    expect(await remainingIds()).toEqual(['kept']);
    expect(await serverDB.select().from(documents).where(eq(documents.id, 'mirror'))).toEqual([]);
  });

  it('keeps a stored object another workspace still uses', async () => {
    await serverDB
      .insert(globalFiles)
      .values({ creator: memberId, fileType: 'image/png', hashId: 'h', size: 1, url: 'shared' });
    await serverDB
      .insert(files)
      .values([
        file('here', { fileHash: 'h', url: 'shared' }),
        file('there', { fileHash: 'h', url: 'shared', workspaceId: otherWorkspaceId }),
      ]);

    const { deleted, released } = await admin().deleteStillMatching(['here', 'there'], undefined);

    expect(deleted.map(({ id }) => id)).toEqual(['here']);
    expect(released).toEqual([]);
    expect(await remainingIds()).toEqual(['there']);
  });

  it('leaves private files alone without the option, and refuses it without a workspace', async () => {
    await serverDB.insert(files).values(file('private'));

    const { deleted } = await new FileDeletionRepository(
      serverDB,
      adminId,
      workspaceId,
    ).deleteStillMatching(['private'], undefined);

    expect(deleted).toEqual([]);
    await expect(
      new FileDeletionRepository(serverDB, adminId, undefined, {
        entireWorkspace: true,
      }).deleteStillMatching(['private'], undefined),
    ).rejects.toThrow('needs a workspace');
    expect(await remainingIds()).toEqual(['private']);
  });
});

describe('GenerationModel entireWorkspace', () => {
  it("finds the thumbnails of another member's private generation", async () => {
    await serverDB.insert(files).values(file('image'));
    await serverDB
      .insert(generationTopics)
      .values({ id: 'topic', userId: memberId, visibility: 'private', workspaceId });
    await serverDB.insert(generationBatches).values({
      generationTopicId: 'topic',
      id: 'batch',
      model: 'm',
      prompt: 'p',
      provider: 'p',
      userId: memberId,
      workspaceId,
    });
    await serverDB.insert(generations).values({
      asset: { thumbnailUrl: 'thumb.webp', type: 'image', url: 'files/image.png' } as any,
      fileId: 'image',
      generationBatchId: 'batch',
      id: 'generation',
      userId: memberId,
      workspaceId,
    });
    const find = (entireWorkspace: boolean) =>
      new GenerationModel(serverDB, adminId, workspaceId, {
        entireWorkspace,
      }).findOwnedStorageKeysByFileIds(['image']);

    expect(await find(false)).toEqual([]);
    expect(await find(true)).toEqual(['thumb.webp']);

    await new FileDeletionRepository(serverDB, adminId, workspaceId, {
      entireWorkspace: true,
    }).deleteStillMatching(['image'], undefined);
    expect(
      await serverDB
        .select()
        .from(generations)
        .where(inArray(generations.id, ['generation'])),
    ).toEqual([]);
  });
});
