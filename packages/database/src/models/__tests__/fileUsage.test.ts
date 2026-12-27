// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import type { NewFile } from '../../schemas';
import { files, knowledgeBaseFiles, knowledgeBases, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';
import { FileUsageModel } from '../fileUsage';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'file-usage-user';
const otherUserId = 'file-usage-other';
const workspaceId = 'file-usage-workspace';

const file = (id: string, size: number, extra: Partial<NewFile> = {}): NewFile => ({
  fileType: 'application/zip',
  id,
  name: `${id}.zip`,
  size,
  url: `files/2026-12-24/${id}.zip`,
  userId,
  workspaceId,
  ...extra,
});

const workspaceUsage = () => new FileUsageModel(serverDB, userId, workspaceId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'File usage test',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('FileUsageModel', () => {
  describe('summarize', () => {
    it('splits the workspace total by category, origin and uploader', async () => {
      await serverDB
        .insert(files)
        .values([
          file('zip', 100),
          file('png', 40, { fileType: 'image/png', source: FileSource.Acceptance }),
          file('mp4', 900, { fileType: 'video/mp4', source: FileSource.VideoGeneration }),
          file('gen-png', 5, { fileType: 'image/png', source: FileSource.ImageGeneration }),
          file('pdf', 30, { fileType: 'application/pdf', userId: otherUserId }),
          file('wav', 20, { fileType: 'audio/wav', source: FileSource.Meeting }),
        ]);

      const summary = await workspaceUsage().summarize();

      expect(summary).toEqual({
        byCategory: [
          { bytes: 900, files: 1, key: 'video' },
          { bytes: 100, files: 1, key: 'other' },
          { bytes: 45, files: 2, key: 'image' },
          { bytes: 30, files: 1, key: 'document' },
          { bytes: 20, files: 1, key: 'audio' },
        ],
        byOrigin: [
          { bytes: 905, files: 2, key: 'generation' },
          { bytes: 130, files: 2, key: 'upload' },
          { bytes: 40, files: 1, key: 'acceptance' },
          { bytes: 20, files: 1, key: 'meeting' },
        ],
        byUploader: [
          { bytes: 1065, files: 5, key: userId },
          { bytes: 30, files: 1, key: otherUserId },
        ],
        bytes: 1095,
        files: 6,
      });
    });

    it('tells writers without a source apart by their storage path', async () => {
      await serverDB
        .insert(files)
        .values([
          file('sandbox', 4, { url: 'code-interpreter-exports/2026-12-24/tpc_1/x-out.csv' }),
          file('browser', 3, { url: 'files/2026-12-24/browser-screenshot-1.jpg' }),
          file('mcp', 2, { url: 'files/mcp/images/2026-12-24/x.png' }),
          file('visitor', 1, { metadata: { agentShare: { shareId: 's', visitorUserId: 'v' } } }),
        ]);

      const { byOrigin } = await workspaceUsage().summarize();

      expect(byOrigin.map(({ bytes, key }) => [key, bytes])).toEqual([
        ['sandbox', 4],
        ['browser', 3],
        ['mcp', 2],
        ['shareVisitor', 1],
      ]);
    });

    it('counts what the workspace quota counts: the recycle bin and private files', async () => {
      await serverDB
        .insert(files)
        .values([
          file('live', 1),
          file('trashed', 10, { deletedAt: new Date(), isDeleted: true }),
          file('private', 100, { userId: otherUserId, visibility: 'private' }),
          file('personal', 1000, { workspaceId: null }),
        ]);

      expect(await workspaceUsage().summarize()).toMatchObject({ bytes: 111, files: 3 });
    });

    it('matches the personal quota, which leaves the recycle bin out', async () => {
      await serverDB
        .insert(files)
        .values([
          file('live', 1, { workspaceId: null }),
          file('trashed', 10, { deletedAt: new Date(), isDeleted: true, workspaceId: null }),
          file('in-workspace', 100),
          file('someone-else', 1000, { userId: otherUserId, workspaceId: null }),
        ]);

      const { bytes } = await new FileUsageModel(serverDB, userId).summarize();

      expect(bytes).toBe(1);
      expect(bytes).toBe(await new FileModel(serverDB, userId).countUsage());
    });

    it('is empty without files', async () => {
      expect(await workspaceUsage().summarize()).toEqual({
        byCategory: [],
        byOrigin: [],
        byUploader: [],
        bytes: 0,
        files: 0,
      });
    });
  });

  describe('listLargest', () => {
    const names = (items: { name: string | null }[]) => items.map((item) => item.name);

    it('pages through the files, largest first', async () => {
      await serverDB.insert(files).values([file('s', 1), file('l', 100), file('m', 10)]);

      const first = await workspaceUsage().listLargest({ limit: 2, offset: 0 });
      const second = await workspaceUsage().listLargest({ limit: 2, offset: 2 });

      expect(names(first.items)).toEqual(['l.zip', 'm.zip']);
      expect(names(second.items)).toEqual(['s.zip']);
      expect([first.total, second.total]).toEqual([3, 3]);
    });

    it('narrows by category, origin and uploader together', async () => {
      const image = { fileType: 'image/png' };
      await serverDB
        .insert(files)
        .values([
          file('match', 1, { ...image, source: FileSource.Acceptance }),
          file('other-type', 2, { source: FileSource.Acceptance }),
          file('other-origin', 3, image),
          file('other-user', 4, { ...image, source: FileSource.Acceptance, userId: otherUserId }),
        ]);

      const { items, total } = await workspaceUsage().listLargest({
        categories: ['image'],
        limit: 10,
        offset: 0,
        origins: ['acceptance', 'browser'],
        userIds: [userId],
      });

      expect(names(items)).toEqual(['match.zip']);
      expect(total).toBe(1);
    });

    it('counts a file the viewer may not see without its name or id', async () => {
      await serverDB
        .insert(files)
        .values([
          file('theirs', 5, { userId: otherUserId, visibility: 'private' }),
          file('mine', 4, { visibility: 'private' }),
          file('visitor', 3, { metadata: { agentShare: { shareId: 's', visitorUserId: 'v' } } }),
          file('restricted', 2, { userId: otherUserId }),
          file('open', 1, { userId: otherUserId }),
        ]);
      await serverDB
        .insert(knowledgeBases)
        .values({ id: 'kb-restricted', name: 'kb', userId: otherUserId, workspaceId });
      await serverDB.insert(knowledgeBaseFiles).values({
        fileId: 'restricted',
        knowledgeBaseId: 'kb-restricted',
        userId: otherUserId,
        workspaceId,
      });

      const { items } = await workspaceUsage().listLargest(
        { limit: 10, offset: 0 },
        { restrictedKnowledgeBaseIds: ['kb-restricted'] },
      );

      expect(items.map(({ id, name, openable, size }) => ({ id, name, openable, size }))).toEqual([
        { id: null, name: null, openable: false, size: 5 },
        { id: 'mine', name: 'mine.zip', openable: true, size: 4 },
        { id: null, name: null, openable: false, size: 3 },
        { id: null, name: null, openable: false, size: 2 },
        { id: 'open', name: 'open.zip', openable: true, size: 1 },
      ]);
    });

    it("marks the recycle bin, and opens the viewer's own files and what the library lists", async () => {
      await serverDB
        .insert(files)
        .values([
          file('trashed', 5, { deletedAt: new Date(), isDeleted: true }),
          file('my-evidence', 4, { source: FileSource.Acceptance }),
          file('my-attachment', 3, { source: FileSource.ChatAttachment }),
          file('their-attachment', 2, { source: FileSource.ChatAttachment, userId: otherUserId }),
          file('upload', 1),
          file('their-evidence', 0, { source: FileSource.Acceptance, userId: otherUserId }),
        ]);

      const { items } = await workspaceUsage().listLargest({ limit: 10, offset: 0 });

      expect(items.map(({ id, inTrash, openable }) => [id, inTrash, openable])).toEqual([
        ['trashed', true, false],
        ['my-evidence', false, true],
        ['my-attachment', false, true],
        ['their-attachment', false, false],
        ['upload', false, true],
        ['their-evidence', false, false],
      ]);
    });
  });

  describe('cleanup', () => {
    const everything = { limit: 100, offset: 0 };
    const seedMixed = () =>
      serverDB
        .insert(files)
        .values([
          file('theirs-private', 50, { userId: otherUserId, visibility: 'private' }),
          file('theirs-public', 40, { userId: otherUserId }),
          file('mine-private', 30, { visibility: 'private' }),
          file('visitor', 20, { metadata: { agentShare: { shareId: 's', visitorUserId: 'v' } } }),
          file('trashed', 10, { deletedAt: new Date(), isDeleted: true }),
        ]);

    it('picks rows by a key that does not give a hidden file away', async () => {
      await seedMixed();
      const { items } = await workspaceUsage().listLargest(everything);
      const hidden = items.find(({ size }) => size === 50)!;

      expect(hidden.id).toBeNull();
      expect(hidden.key).toMatch(/^[\da-f]{64}$/);
      expect(JSON.stringify(hidden)).not.toContain('theirs-private');
      expect(new Set(items.map(({ key }) => key)).size).toBe(5);
      expect(await workspaceUsage().findCleanupIds({ keys: [hidden.key] }, 10)).toEqual([
        'theirs-private',
      ]);
    });

    it('tells what the picked files free and how much of it the viewer may not see', async () => {
      await seedMixed();
      const { items } = await workspaceUsage().listLargest(everything);

      expect(await workspaceUsage().previewCleanup({ keys: items.map(({ key }) => key) })).toEqual({
        bytes: 150,
        files: 5,
        hiddenFiles: 2,
        privateFiles: 1,
      });
      expect(await workspaceUsage().previewCleanup({ keys: ['unknown'] })).toEqual({
        bytes: 0,
        files: 0,
        hiddenFiles: 0,
        privateFiles: 0,
      });
    });

    it('covers everything the filters match, except files added after the preview', async () => {
      await serverDB
        .insert(files)
        .values([
          file('old', 1, { createdAt: new Date('2026-12-01'), userId: otherUserId }),
          file('older-larger', 2, { createdAt: new Date('2026-11-01'), userId: otherUserId }),
          file('new', 3, { createdAt: new Date('2026-12-20'), userId: otherUserId }),
          file('mine', 4, { createdAt: new Date('2026-12-01') }),
        ]);
      const target = {
        createdBefore: new Date('2026-12-10'),
        filters: { userIds: [otherUserId] },
      };

      expect(await workspaceUsage().previewCleanup(target)).toMatchObject({ bytes: 3, files: 2 });
      expect(await workspaceUsage().findCleanupIds(target, 10)).toEqual(['older-larger', 'old']);
      expect(await workspaceUsage().findCleanupIds(target, 1)).toEqual(['older-larger']);
    });

    it('never reaches another workspace or the personal space', async () => {
      await serverDB.insert(workspaces).values({
        id: 'elsewhere',
        name: 'Elsewhere',
        primaryOwnerId: userId,
        slug: 'elsewhere',
      });
      await serverDB
        .insert(files)
        .values([
          file('elsewhere', 1, { workspaceId: 'elsewhere' }),
          file('home', 1, { workspaceId: null }),
        ]);
      const [elsewhere] = (
        await new FileUsageModel(serverDB, userId, 'elsewhere').listLargest(everything)
      ).items;
      const [home] = (await new FileUsageModel(serverDB, userId).listLargest(everything)).items;

      expect(
        await workspaceUsage().findCleanupIds({ keys: [elsewhere.key, home.key] }, 10),
      ).toEqual([]);
    });
  });
});
