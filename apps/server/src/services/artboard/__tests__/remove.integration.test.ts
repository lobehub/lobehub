// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ArtboardModel } from '@/database/models/artboard';
import { TaskModel } from '@/database/models/task';
import { WorkModel } from '@/database/models/work';
import { artboards, files, projects, tasks, users, works } from '@/database/schemas';

import type { ArtboardBlobStore } from '../files';
import { deleteArtboard } from '../remove';

const { unpublishCanvasSite } = vi.hoisted(() => ({ unpublishCanvasSite: vi.fn() }));

vi.mock('@/business/server/canvasPublish', () => ({ unpublishCanvasSite }));

const db = await getTestDB();
const userId = 'artboard-remove-user';
const otherUserId = 'artboard-remove-other';
const projectId = 'prj_artboard_remove';

const blobs = new Map<string, number>();
const store: ArtboardBlobStore = {
  delete: async (keys) => {
    for (const key of keys) blobs.delete(key);
  },
  list: async (prefix) =>
    [...blobs]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, size]) => ({ etag: key, key, size })),
  presignWrite: async (key) => ({ url: `memory://${key}` }),
  read: async () => new Uint8Array(),
  write: async () => {},
};

const sharedArtboard = async () => {
  const task = await new TaskModel(db, userId).create({ instruction: 'Onboarding', projectId });
  const artboard = await new ArtboardModel(db, userId).create({
    projectId,
    taskId: task.id,
    title: 'Onboarding board',
  });
  const workModel = new WorkModel(db, userId);
  await workModel.registerArtboard({
    artboardId: artboard.id,
    changeType: 'created',
    projectId,
    title: artboard.title,
    toolIdentifier: 'lobe-artboard',
    toolName: 'createArtboard',
  });
  await workModel.recordArtboardPublish(artboard.id, {
    deploymentId: 'dep_artboard_remove',
    publishedRevision: 1,
    publisherUserId: userId,
    snapshotHash: 'hash',
    url: 'https://onboarding.lobe.page',
  });
  blobs.set(`artboards/${artboard.id}/files/pages/home.html`, 120);
  await db.insert(files).values({
    fileType: 'text/html; charset=utf-8',
    metadata: { artboardId: artboard.id, path: 'pages/home.html' },
    name: 'home.html',
    size: 120,
    source: FileSource.Artboard,
    url: `artboards/${artboard.id}/files/pages/home.html`,
    userId,
  });
  return { artboard, task };
};

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, otherUserId));
  await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await db.insert(projects).values({ id: projectId, name: 'Onboarding', userId });
  blobs.clear();
  blobs.set('artboards/art_someone_else/files/pages/home.html', 64);
  unpublishCanvasSite.mockReset();
});

afterEach(async () => {
  await db.delete(tasks).where(eq(tasks.createdByUserId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, otherUserId));
});

describe('deleteArtboard', () => {
  it('removes the board, its Work, stored files and share, and keeps the task', async () => {
    const { artboard, task } = await sharedArtboard();

    const [work] = await db.select().from(works).where(eq(works.resourceId, artboard.id));
    const result = await deleteArtboard({ db, userId }, artboard.id, store);

    // The client drops these cards from every Work list it keeps.
    expect(result).toEqual({ workIds: [work.id] });

    expect(await db.select().from(artboards).where(eq(artboards.id, artboard.id))).toEqual([]);
    expect(await db.select().from(works).where(eq(works.resourceId, artboard.id))).toEqual([]);
    expect(await db.select().from(files).where(eq(files.userId, userId))).toEqual([]);
    expect([...blobs.keys()]).toEqual(['artboards/art_someone_else/files/pages/home.html']);
    expect(unpublishCanvasSite).toHaveBeenCalledWith(
      expect.objectContaining({ deploymentId: 'dep_artboard_remove', userId }),
    );
    expect(await new TaskModel(db, userId).findById(task.id)).toMatchObject({ id: task.id });
  });

  it('refuses a board the caller cannot see and leaves it intact', async () => {
    const { artboard } = await sharedArtboard();

    await expect(deleteArtboard({ db, userId: otherUserId }, artboard.id, store)).rejects.toThrow(
      'was not found',
    );

    expect(await new ArtboardModel(db, userId).findById(artboard.id)).toMatchObject({
      id: artboard.id,
    });
    expect(blobs.has(`artboards/${artboard.id}/files/pages/home.html`)).toBe(true);
    expect(unpublishCanvasSite).not.toHaveBeenCalled();
  });
});
