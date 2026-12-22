// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import {
  agentDocuments,
  agents,
  agentShares,
  documents,
  files,
  generationBatches,
  generations,
  generationTopics,
  globalFiles,
  messagePlugins,
  messages,
  topicDocuments,
  topics,
  users,
  works,
  workVersions,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { type OrphanCategory, OrphanedStorageRepository, type OrphanScanOptions } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'orphan-cleanup-user';
const otherUserId = 'orphan-cleanup-other';
const repo = new OrphanedStorageRepository(serverDB);

const longAgo = new Date('2026-01-01T00:00:00Z');
const scan: OrphanScanOptions = { createdBefore: new Date('2026-06-01T00:00:00Z') };

beforeEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(globalFiles);
});

/** A stored object: its global row (once per hash) plus a file row pointing at it. */
const addFile = async (
  id: string,
  params: {
    createdAt?: Date;
    hash?: string;
    metadata?: Record<string, unknown>;
    owner?: string;
    ownerType?: 'library';
    source?: FileSource;
  } = {},
) => {
  const hash = params.hash ?? `hash-${id}`;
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
    createdAt: params.createdAt ?? longAgo,
    fileHash: hash,
    fileType: 'image/png',
    id,
    metadata: params.metadata,
    name: `${id}.png`,
    ownerType: params.ownerType,
    size: 100,
    source: params.source,
    url: `files/${hash}.png`,
    userId: params.owner ?? userId,
  });
};

const remaining = async (ids: string[]) =>
  (await serverDB.select({ id: files.id }).from(files).where(inArray(files.id, ids)))
    .map((row) => row.id)
    .sort();

/** Runs the cleanup for one category to the end, as the script does. */
const runCleanup = async (category: OrphanCategory, options: OrphanScanOptions = scan) => {
  const deleted: string[] = [];
  const released: string[] = [];
  let afterId: string | undefined;
  for (;;) {
    const batch = await repo.findOrphans(category, { ...options, afterId, limit: 2 });
    if (batch.length === 0) break;
    afterId = batch.at(-1)!.id;
    const result = await repo.deleteOrphans(category, batch, {
      ...options,
      removeGlobalFile: true,
    });
    deleted.push(...result.deleted.map((file) => file.id));
    released.push(...result.released.map((file) => file.url));
  }
  return { deleted: deleted.sort(), released: released.sort() };
};

const tallyOf = async (category: OrphanCategory, status: 'ambiguous' | 'orphan') =>
  (await repo.tally(scan)).filter((row) => row.category === category && row.status === status);

describe('OrphanedStorageRepository', () => {
  describe('generation outputs', () => {
    const addGeneration = async (fileId: string) => {
      const [topic] = await serverDB.insert(generationTopics).values({ userId }).returning();
      const [batch] = await serverDB
        .insert(generationBatches)
        .values({ generationTopicId: topic.id, model: 'm', prompt: 'p', provider: 'p', userId })
        .returning();
      await serverDB.insert(generations).values({ fileId, generationBatchId: batch.id, userId });
    };

    it('removes outputs whose generation is gone and keeps live ones and shared objects', async () => {
      await addFile('gen-orphan', { source: FileSource.ImageGeneration });
      await addFile('gen-live', { source: FileSource.ImageGeneration });
      await addGeneration('gen-live');
      // Same bytes as a live library upload: the row goes, the object stays.
      await addFile('gen-shared-orphan', { hash: 'shared', source: FileSource.ImageGeneration });
      await addFile('library-upload', { hash: 'shared' });

      const result = await runCleanup('generation');

      expect(result.deleted).toEqual(['gen-orphan', 'gen-shared-orphan']);
      expect(result.released).toEqual(['files/hash-gen-orphan.png']);
      expect(
        await remaining(['gen-orphan', 'gen-live', 'gen-shared-orphan', 'library-upload']),
      ).toEqual(['gen-live', 'library-upload']);
      expect(
        await serverDB.select().from(globalFiles).where(eq(globalFiles.hashId, 'shared')),
      ).toHaveLength(1);
    });

    it('keeps an output its user saved to the Drive after the generation is gone', async () => {
      await addFile('gen-saved', { ownerType: 'library', source: FileSource.ImageGeneration });

      expect(await runCleanup('generation')).toEqual({ deleted: [], released: [] });
      expect(await remaining(['gen-saved'])).toEqual(['gen-saved']);
    });
  });

  describe('agent-document uploads', () => {
    const addDocument = async (fileId: string, agentId?: string, deletedAt?: Date) => {
      const [document] = await serverDB
        .insert(documents)
        .values({
          fileId,
          fileType: 'image/png',
          filename: `${fileId}.png`,
          source: `agent-document://${agentId ?? 'gone'}/${fileId}.png`,
          sourceType: 'file',
          totalCharCount: 0,
          totalLineCount: 0,
          userId,
        })
        .returning();
      if (agentId) {
        await serverDB
          .insert(agentDocuments)
          .values({ agentId, deletedAt, documentId: document.id, userId });
      }
      return document.id;
    };

    it('removes uploads whose document or binding is gone, and keeps bin items', async () => {
      const [agent] = await serverDB.insert(agents).values({ title: 'Writer', userId }).returning();
      await addFile('doc-no-document', { source: FileSource.AgentDocument });
      await addFile('doc-unbound', { source: FileSource.AgentDocument });
      const strandedId = await addDocument('doc-unbound');
      await addFile('doc-live', { source: FileSource.AgentDocument });
      await addDocument('doc-live', agent.id);
      await addFile('doc-in-bin', { source: FileSource.AgentDocument });
      await addDocument('doc-in-bin', agent.id, new Date());

      const result = await runCleanup('agentDocument');

      expect(result.deleted).toEqual(['doc-no-document', 'doc-unbound']);
      expect(await remaining(['doc-live', 'doc-in-bin'])).toEqual(['doc-in-bin', 'doc-live']);
      // The stranded mirror document goes with its upload, as in every file delete.
      expect(await serverDB.select().from(documents).where(eq(documents.id, strandedId))).toEqual(
        [],
      );
    });

    it('leaves an unbound document something else still shows, and counts it as ambiguous', async () => {
      await addFile('doc-in-topic', { source: FileSource.AgentDocument });
      const documentId = await addDocument('doc-in-topic');
      const [topic] = await serverDB.insert(topics).values({ title: 't', userId }).returning();
      await serverDB.insert(topicDocuments).values({ documentId, topicId: topic.id, userId });

      expect(await tallyOf('agentDocument', 'ambiguous')).toEqual([
        { bytes: 100, category: 'agentDocument', files: 1, status: 'ambiguous', userId },
      ]);
      expect((await runCleanup('agentDocument')).deleted).toEqual([]);
      expect(await remaining(['doc-in-topic'])).toEqual(['doc-in-topic']);
    });
  });

  describe('agent-share visitor uploads', () => {
    it('removes uploads of a share that is gone and keeps live and ambiguous ones', async () => {
      const [agent] = await serverDB.insert(agents).values({ title: 'Public', userId }).returning();
      const [share] = await serverDB
        .insert(agentShares)
        .values({ agentId: agent.id, visibility: 'link' })
        .returning();
      await addFile('share-live', {
        metadata: { agentShare: { shareId: share.id, visitorUserId: 'v' } },
      });
      await addFile('share-gone', {
        metadata: {
          agentShare: { shareId: '00000000-0000-0000-0000-000000000000', visitorUserId: 'v' },
        },
      });
      await addFile('share-unnamed', { metadata: { agentShare: { visitorUserId: 'v' } } });

      expect(await tallyOf('agentShare', 'ambiguous')).toEqual([
        { bytes: 100, category: 'agentShare', files: 1, status: 'ambiguous', userId },
      ]);
      expect((await runCleanup('agentShare')).deleted).toEqual(['share-gone']);
      expect(await remaining(['share-live', 'share-unnamed'])).toEqual([
        'share-live',
        'share-unnamed',
      ]);
    });
  });

  describe('tool-result images', () => {
    it('removes images nothing shows and keeps those a tool call or Work still shows', async () => {
      await addFile('tool-orphan', { source: FileSource.ToolResult });
      await addFile('tool-in-message', { source: FileSource.ToolResult });
      await addFile('tool-in-work', { source: FileSource.ToolResult });
      await serverDB
        .insert(messages)
        .values({ content: 'read', id: 'msg-tool', role: 'tool', userId });
      await serverDB.insert(messagePlugins).values({
        apiName: 'Read',
        id: 'msg-tool',
        identifier: 'claude-code',
        state: { images: [{ fileId: 'tool-in-message', mediaType: 'image/png', url: 'u' }] },
        toolCallId: 'call-tool',
        userId,
      });
      await serverDB.insert(works).values({
        id: 'work-collection',
        resourceType: 'collection',
        title: 'Moodboard',
        toolIdentifier: 'lobehub-cli',
        toolName: 'work',
        type: 'collection',
        userId,
        visibility: 'private',
      });
      await serverDB.insert(workVersions).values({
        changeType: 'created',
        metadata: { collection: { items: [{ fileId: 'tool-in-work', url: 'u' }] } },
        toolIdentifier: 'lobehub-cli',
        toolName: 'work',
        version: 1,
        workId: 'work-collection',
      });

      expect((await runCleanup('toolResult')).deleted).toEqual(['tool-orphan']);
      expect(await remaining(['tool-in-message', 'tool-in-work'])).toEqual([
        'tool-in-message',
        'tool-in-work',
      ]);
    });
  });

  describe('run safety', () => {
    it('a dry run (tally) deletes nothing and reports per user', async () => {
      await addFile('dry-mine', { source: FileSource.ToolResult });
      await addFile('dry-theirs', { owner: otherUserId, source: FileSource.ToolResult });

      const orphans = await tallyOf('toolResult', 'orphan');

      expect(orphans.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
        { bytes: 100, category: 'toolResult', files: 1, status: 'orphan', userId: otherUserId },
        { bytes: 100, category: 'toolResult', files: 1, status: 'orphan', userId },
      ]);
      expect(await remaining(['dry-mine', 'dry-theirs'])).toEqual(['dry-mine', 'dry-theirs']);
    });

    it('scopes to one user, skips recent uploads, and a rerun is a no-op', async () => {
      await addFile('mine-old', { source: FileSource.ToolResult });
      await addFile('mine-recent', {
        createdAt: new Date('2026-07-01T00:00:00Z'),
        source: FileSource.ToolResult,
      });
      await addFile('theirs-old', { owner: otherUserId, source: FileSource.ToolResult });

      const first = await runCleanup('toolResult', { ...scan, userId });
      const second = await runCleanup('toolResult', { ...scan, userId });

      expect(first.deleted).toEqual(['mine-old']);
      expect(second).toEqual({ deleted: [], released: [] });
      expect(await remaining(['mine-recent', 'theirs-old'])).toEqual(['mine-recent', 'theirs-old']);
    });

    it('keeps a file a reference was added to after the scan', async () => {
      await addFile('late-attached', { source: FileSource.ToolResult });
      const batch = await repo.findOrphans('toolResult', { ...scan, limit: 10 });
      await serverDB
        .insert(messages)
        .values({ content: 'hi', id: 'msg-late', role: 'user', userId });
      await serverDB.insert(messagePlugins).values({
        apiName: 'Read',
        id: 'msg-late',
        identifier: 'claude-code',
        state: { images: [{ fileId: 'late-attached', mediaType: 'image/png', url: 'u' }] },
        toolCallId: 'call-late',
        userId,
      });

      const result = await repo.deleteOrphans('toolResult', batch, {
        ...scan,
        removeGlobalFile: true,
      });

      expect(result.deleted).toEqual([]);
      expect(await remaining(['late-attached'])).toEqual(['late-attached']);
    });
  });
});
