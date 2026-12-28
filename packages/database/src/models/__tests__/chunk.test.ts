// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { uuid } from '@/utils/uuid';

import { getTestDB } from '../../core/getTestDB';
import {
  asyncTasks,
  chunks,
  documents,
  embeddings,
  fileChunks,
  files,
  messageQueries,
  messageQueryChunks,
  messages,
  unstructuredChunks,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { INSERT_BATCH_SIZE } from '../../utils/batchInsert';
import { registerDocumentBodySweeper } from '../../utils/documentBody';
import { ChunkModel } from '../chunk';
import { DocumentModel } from '../document';
import { FileModel } from '../file';
import { KnowledgeBaseModel } from '../knowledgeBase';
import { MessageRelationQueries } from '../message/relations';
import { codeEmbedding, designThinkingQuery, designThinkingQuery2 } from './fixtures/embedding';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'chunk-model-test-user-id';
const workspaceId = 'chunk-model-workspace';
const chunkModel = new ChunkModel(serverDB, userId);
const sharedFileList = [
  {
    id: '1',
    name: 'document.pdf',
    url: 'https://example.com/document.pdf',
    size: 1000,
    fileType: 'application/pdf',
    userId,
  },
  {
    id: '2',
    name: 'image.jpg',
    url: 'https://example.com/image.jpg',
    size: 500,
    fileType: 'image/jpeg',
    userId,
  },
  {
    id: '3',
    name: 'audio.mp3',
    url: 'https://example.com/audio.mp3',
    size: 2000,
    fileType: 'audio/mpeg',
    userId,
  },
];

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Chunk Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
  await serverDB.insert(files).values(sharedFileList);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('ChunkModel', () => {
  it.each(['publish', 'visibility', 'transfer', 'delete'])(
    'locks the transcript before the file during %s',
    async (operation) => {
      const order: string[] = [];
      const stop = new Error('first row lock');
      const lock = (table: unknown) => {
        order.push(table === documents ? 'documents' : 'files');
        throw stop;
      };
      const tx = {
        execute: async () => {},
        query: { files: { findFirst: async () => ({ id: 'file' }) } },
        select: () => ({
          from: (table: unknown) => ({
            where: () => ({
              for: () => lock(table),
              orderBy: async () => [{ id: 'file' }],
            }),
          }),
        }),
        update: lock,
      };
      const db = {
        transaction: (run: (txArg: unknown) => unknown) => run(tx),
      } as unknown as LobeChatDatabase;
      const file = new FileModel(db, userId, workspaceId);
      const write =
        operation === 'publish'
          ? new ChunkModel(db, userId, workspaceId).publishVideo({
              fileId: 'file',
              taskId: 'task',
              url: 'video.mp4',
              content: 'text',
              items: [{ text: 'text', index: 0 }],
              assertActive: () => {},
            })
          : operation === 'visibility'
            ? file.setVisibility('file', 'public')
            : operation === 'delete'
              ? file.delete('file')
              : file.transferTo('file', null, userId);
      await expect(write).rejects.toBe(stop);
      expect(order).toEqual(['documents']);
    },
  );

  it('publishes one private transcript and rolls back stale or incomplete replacements', async () => {
    const model = new ChunkModel(serverDB, userId, workspaceId);
    const taskId = uuid();
    await serverDB.insert(asyncTasks).values({ id: taskId, userId, workspaceId });
    await serverDB.insert(files).values({
      ...sharedFileList[0],
      id: 'lecture',
      name: 'lecture.mp4',
      fileType: 'video/mp4',
      workspaceId,
      visibility: 'private',
      chunkTaskId: taskId,
    });
    const publish = (content: string, task = taskId, fail = false) =>
      model.publishVideo({
        fileId: 'lecture',
        taskId: task,
        url: sharedFileList[0].url,
        content,
        items: [
          {
            index: 0,
            text: content,
            type: 'DocumentChunk',
            metadata: { startTime: 1.75, endTime: 2 },
          },
        ],
        assertActive: () => {
          if (fail) throw new Error('expired');
        },
      });
    await publish('first');
    const read = () =>
      serverDB.query.documents.findMany({ where: eq(documents.fileId, 'lecture') });
    expect(await read()).toMatchObject([{ content: 'first', visibility: 'private' }]);
    const member = new ChunkModel(serverDB, 'member', workspaceId);
    const scope = { fileIds: ['lecture'], terms: ['first'], topK: 5 };
    expect(await model.searchVideoKeywords(scope)).toHaveLength(1);
    expect(await model.searchVideoKeywords({ ...scope, callerAgentVisibility: 'public' })).toEqual(
      [],
    );
    expect(await member.searchVideoKeywords(scope)).toEqual([]);
    expect(await member.findByFileId('lecture')).toEqual([]);
    expect(
      await member.semanticSearch({
        embedding: designThinkingQuery,
        fileIds: undefined,
        query: 'test',
      }),
    ).toEqual([]);
    const [cached] = await read();
    await serverDB
      .update(documents)
      .set({ visibility: 'public' })
      .where(eq(documents.id, cached.id));
    expect(
      await new DocumentModel(serverDB, 'member', workspaceId).findById(cached.id),
    ).toBeUndefined();
    expect(
      await new DocumentModel(serverDB, userId, workspaceId, 'public').findById(cached.id),
    ).toBeUndefined();
    await expect(publish('stale', uuid())).rejects.toThrow();
    await expect(publish('expired', taskId, true)).rejects.toThrow('expired');
    expect(await model.findByFileId('lecture')).toMatchObject([{ text: 'first' }]);
    const [old] = await model.findByFileId('lecture');
    const messageId = 'video-reference';
    await serverDB
      .insert(messages)
      .values({ id: messageId, role: 'assistant', userId, workspaceId, content: 'Reply' });
    const [query] = await serverDB
      .insert(messageQueries)
      .values({ messageId, userId, workspaceId })
      .returning();
    await serverDB
      .insert(messageQueryChunks)
      .values({ messageId, chunkId: old.id, queryId: query.id, userId, workspaceId });
    await publish('second');
    expect(await model.countByFileId('lecture')).toBe(1);
    expect(await model.getChunksTextByFileId('lecture')).toMatchObject([{ text: 'second' }]);
    expect(
      await new MessageRelationQueries(serverDB, userId, workspaceId).queryMessageChunkRelations([
        messageId,
      ]),
    ).toMatchObject([{ id: old.id, fileId: 'lecture', text: 'first', startTime: 1.75 }]);
    expect(await read()).toMatchObject([{ content: 'second', visibility: 'private' }]);
    expect(await model.findByFileId('lecture')).toMatchObject([{ text: 'second' }]);
    const fileModel = new FileModel(serverDB, userId, workspaceId);
    await fileModel.setVisibility('lecture', 'public');
    expect(await read()).toMatchObject([{ visibility: 'public' }]);
    await fileModel.setVisibility('lecture', 'private');
    expect(await read()).toMatchObject([{ visibility: 'private' }]);
    await serverDB.insert(documents).values({
      userId,
      workspaceId,
      fileId: 'lecture',
      sourceType: 'file',
      fileType: 'custom/document',
      source: 'lecture',
      totalCharCount: 20,
      totalLineCount: 1,
      title: 'Legacy',
      content: 'A separate page',
      createdAt: new Date(0),
      visibility: 'private',
    });
    expect(
      (await new DocumentModel(serverDB, userId, workspaceId).findByFileId('lecture'))?.content,
    ).toBe('second');
    await serverDB.update(files).set({ isDeleted: true }).where(eq(files.id, 'lecture'));
    await expect(publish('trashed')).rejects.toThrow();
  });

  // PGlite has a single connection. These races require independent PostgreSQL sessions.
  describe.skipIf(process.env.TEST_SERVER_DB !== '1')('video publication races', () => {
    const fileId = '1';
    const file = new FileModel(serverDB, userId);
    const knowledgeBase = new KnowledgeBaseModel(serverDB, userId);
    const taskId = uuid();
    const publish = (db: LobeChatDatabase) =>
      new ChunkModel(db, userId).publishVideo({
        assertActive: () => {},
        content: 'Private transcript',
        fileId,
        items: [{ index: 0, metadata: { startTime: 0, endTime: 1 }, text: 'Private transcript' }],
        taskId,
        url: sharedFileList[0].url,
      });

    beforeEach(async () => {
      await serverDB.insert(asyncTasks).values({ id: taskId, userId });
      await file.update(fileId, { chunkTaskId: taskId, fileType: 'video/mp4', name: 'video.mp4' });
    });

    const race = async (
      hold: (db: LobeChatDatabase) => Promise<unknown>,
      write: () => Promise<unknown>,
      check?: (db: LobeChatDatabase) => Promise<unknown>,
    ) => {
      let pending: Promise<unknown> | undefined;
      try {
        await serverDB.transaction(async (tx) => {
          const db = tx as unknown as LobeChatDatabase;
          const { rows } = await db.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
          await hold(db);
          pending = write();
          pending.catch(() => {});
          await expect
            .poll(
              async () => {
                const waiting = await serverDB.execute(sql`
              SELECT pid FROM pg_stat_activity WHERE ${rows[0].pid} = ANY(pg_blocking_pids(pid))
            `);
                return waiting.rows.length;
              },
              { timeout: 5000 },
            )
            .toBeGreaterThan(0);
          await check?.(db);
        });
      } finally {
        await pending;
      }
    };

    it('removes the first published transcript and every chunk when deletion waits', async () => {
      await race(publish, () => file.delete(fileId));
      expect(await serverDB.select().from(chunks).where(eq(chunks.userId, userId))).toEqual([]);
      expect(await serverDB.select().from(documents).where(eq(documents.userId, userId))).toEqual(
        [],
      );
    });

    it('keeps an ordinary file unlocked while its mirror is being renamed', async () => {
      await file.update(fileId, { fileType: 'application/pdf', name: 'manual.pdf' });
      await serverDB.insert(documents).values({
        userId,
        fileId,
        sourceType: 'file',
        source: fileId,
        fileType: 'custom/document',
        totalCharCount: 0,
        totalLineCount: 0,
        title: 'Manual',
      });
      await race(
        (db) => db.select().from(documents).where(eq(documents.fileId, fileId)).for('update'),
        () => file.delete(fileId),
        (db) => db.select().from(files).where(eq(files.id, fileId)).for('update', { noWait: true }),
      );
    });

    it('renames the first transcript even when publication has not committed yet', async () => {
      await race(publish, () =>
        serverDB.transaction(async (tx) => {
          const db = tx as unknown as LobeChatDatabase;
          await new DocumentModel(db, userId).syncFromFile(fileId, { name: 'new.mp4' });
          await new FileModel(db, userId).update(fileId, { name: 'new.mp4' });
        }),
      );
      expect(
        await serverDB.query.documents.findFirst({ where: eq(documents.fileId, fileId) }),
      ).toMatchObject({ filename: 'new.mp4', title: 'new.mp4' });
    });

    it.each(['visibility', 'transfer', 'delete'])(
      'keeps the file unlocked while %s waits on the existing transcript',
      async (operation) => {
        await publish(serverDB);
        const kb = await knowledgeBase.create({ name: 'Video library' });
        await knowledgeBase.addFilesToKnowledgeBase(kb.id, [fileId]);

        await race(
          (db) => db.select().from(documents).where(eq(documents.fileId, fileId)).for('update'),
          () => {
            if (operation === 'delete') return file.deleteMany([fileId]);
            if (operation === 'transfer')
              return knowledgeBase.transferTo(kb.id, workspaceId, userId);
            return knowledgeBase.setVisibility(kb.id, 'private');
          },
          (db) =>
            db.select().from(files).where(eq(files.id, fileId)).for('update', { noWait: true }),
        );
      },
    );
  });

  describe('video index replacement', () => {
    const fileId = 'sorted-video';
    const taskId = uuid();
    const publish = (content: string, assertActive = () => {}, currentTaskId = taskId) =>
      chunkModel.publishVideo({
        assertActive,
        content,
        fileId,
        items: [{ index: 0, metadata: { startTime: 0, endTime: 1 }, text: content }],
        taskId: currentTaskId,
        url: sharedFileList[0].url,
      });

    beforeEach(async () => {
      await serverDB.insert(asyncTasks).values({ id: taskId, userId });
      await serverDB.insert(files).values({
        ...sharedFileList[0],
        chunkTaskId: taskId,
        fileType: 'video/webm',
        id: fileId,
        metadata: { sortOrder: 1000, unrelated: true },
        name: 'sorted.webm',
      });
      await publish('first');
    });

    it.each(['single', 'batch'])(
      'releases the stored transcript body on %s deletion',
      async (mode) => {
        const [transcript] = await serverDB
          .update(documents)
          .set({ bodyBytes: 1, bodyKey: 'documents/transcript/body.json' })
          .where(eq(documents.fileId, fileId))
          .returning({ id: documents.id });
        const released: string[] = [];
        registerDocumentBodySweeper(async (ids) => {
          released.push(...ids);
        });
        try {
          const file = new FileModel(serverDB, userId);
          if (mode === 'single') await file.delete(fileId);
          else await file.deleteMany([fileId]);
          expect(released).toEqual([transcript.id]);
        } finally {
          registerDocumentBodySweeper(undefined);
        }
      },
    );

    it('inherits the file order and preserves existing transcript metadata on reindex', async () => {
      const read = () =>
        serverDB.query.documents.findFirst({ where: eq(documents.fileId, fileId) });
      const first = await read();
      expect(first?.metadata).toEqual({ sortOrder: 1000, source: 'video-transcript' });
      const metadata = { emoji: 'star', sortOrder: 3000, source: 'video-transcript' };
      await serverDB.update(documents).set({ metadata }).where(eq(documents.id, first!.id));

      await publish('second');
      expect(await read()).toMatchObject({ content: 'second', id: first!.id, metadata });
    });

    it.each(['file', 'knowledge base', 'folder'])(
      'detaches source tasks and keeps the transcript private after a %s transfer',
      async (transfer) => {
        const embeddingTaskId = uuid();
        await serverDB
          .insert(asyncTasks)
          .values({ id: embeddingTaskId, type: 'embedding', userId });
        await serverDB.update(files).set({ embeddingTaskId }).where(eq(files.id, fileId));
        const docs = new DocumentModel(serverDB, userId);
        const file = new FileModel(serverDB, userId);

        if (transfer === 'folder') {
          const folder = await docs.findOrCreateFolder('Videos');
          await file.update(fileId, { parentId: folder.id });
          await docs.syncFromFile(fileId, { parentId: folder.id });
          await docs.transferTo(folder.id, workspaceId, userId, 'private');
        } else if (transfer === 'knowledge base') {
          const kb = new KnowledgeBaseModel(serverDB, userId);
          const { id } = await kb.create({ name: 'Videos' });
          await kb.addFilesToKnowledgeBase(id, [fileId]);
          await kb.transferTo(id, workspaceId, userId, 'private');
        } else {
          await file.transferTo(fileId, workspaceId, userId, 'private');
        }

        expect(await new FileModel(serverDB, userId, workspaceId).findById(fileId)).toMatchObject({
          chunkTaskId: null,
          embeddingTaskId: null,
        });
        expect(await docs.findByFileId(fileId)).toBeUndefined();
        expect(
          await new DocumentModel(serverDB, userId, workspaceId).findByFileId(fileId),
        ).toMatchObject({ content: 'first', visibility: 'private' });
        expect(
          await new DocumentModel(serverDB, 'other', workspaceId).findByFileId(fileId),
        ).toBeUndefined();
        const destination = new ChunkModel(serverDB, userId, workspaceId);
        expect(await destination.findByFileId(fileId)).toEqual([]);
      },
    );

    it('accepts a fresh manual index after transfer back to personal scope', async () => {
      const personal = new FileModel(serverDB, userId);
      const workspace = new FileModel(serverDB, userId, workspaceId);
      await personal.transferTo(fileId, workspaceId, userId);
      const workspaceTaskId = uuid();
      await serverDB.insert(asyncTasks).values({ id: workspaceTaskId, userId, workspaceId });
      await workspace.update(fileId, { chunkTaskId: workspaceTaskId });
      await workspace.transferTo(fileId, null, userId);

      expect((await personal.findById(fileId))?.chunkTaskId).toBeNull();
      await expect(publish('stale')).rejects.toThrow('Video task is no longer current');
      const freshTaskId = uuid();
      await serverDB.insert(asyncTasks).values({ id: freshTaskId, userId });
      await personal.update(fileId, { chunkTaskId: freshTaskId });
      await publish('fresh', undefined, freshTaskId);
      expect(await chunkModel.findByFileId(fileId)).toMatchObject([{ text: 'fresh' }]);
    });

    it('keeps task references for same-scope videos and transferred documents', async () => {
      const file = new FileModel(serverDB, userId);
      await file.transferTo(fileId, null, userId);
      expect((await file.findById(fileId))?.chunkTaskId).toBe(taskId);

      const pdf = sharedFileList[0].id;
      await file.update(pdf, { chunkTaskId: taskId });
      await file.transferTo(pdf, workspaceId, userId);
      const moved = await new FileModel(serverDB, userId, workspaceId).findById(pdf);
      expect(moved?.chunkTaskId).toBe(taskId);
    });

    it('detaches the previous embedding task only when the new index commits', async () => {
      const embeddingTaskId = uuid();
      await serverDB.insert(asyncTasks).values({
        id: embeddingTaskId,
        status: 'success',
        type: 'embedding',
        userId,
      });
      await serverDB.update(files).set({ embeddingTaskId }).where(eq(files.id, fileId));
      const read = () => serverDB.query.files.findFirst({ where: eq(files.id, fileId) });

      await expect(
        publish('expired', () => {
          throw new Error('expired');
        }),
      ).rejects.toThrow('expired');
      expect((await read())?.embeddingTaskId).toBe(embeddingTaskId);

      await publish('second');
      expect((await read())?.embeddingTaskId).toBeNull();
    });
  });

  describe('bulkCreate', () => {
    it('should create multiple chunks', async () => {
      const params = [
        { text: 'Chunk 1', userId },
        { text: 'Chunk 2', userId },
      ];

      await chunkModel.bulkCreate(params, '1');

      const createdChunks = await serverDB.query.chunks.findMany({
        where: eq(chunks.userId, userId),
      });
      expect(createdChunks).toHaveLength(2);
      expect(createdChunks[0]).toMatchObject(params[0]);
      expect(createdChunks[1]).toMatchObject(params[1]);
    });

    // Test empty params scenario
    it('should handle empty params array', async () => {
      const result = await chunkModel.bulkCreate([], '1');
      expect(result).toHaveLength(0);
    });

    // Test transaction rollback
    it('should rollback transaction on error', async () => {
      const invalidParams = [
        { text: 'Chunk 1', userId },
        { index: 'abc', userId }, // This will cause an error
      ] as any;

      await expect(chunkModel.bulkCreate(invalidParams, '1')).rejects.toThrow();

      const createdChunks = await serverDB.query.chunks.findMany({
        where: eq(chunks.userId, userId),
      });
      expect(createdChunks).toHaveLength(0);
    });

    it('should insert past one statement batch, keeping order and file links', async () => {
      const total = INSERT_BATCH_SIZE * 2 + 7;
      const params = Array.from({ length: total }, (_, i) => ({
        index: i,
        text: `Chunk ${i}`,
        userId,
      }));

      const result = await chunkModel.bulkCreate(params, '1');

      expect(result.map((c) => c.index)).toEqual(params.map((p) => p.index));
      const links = await serverDB.query.fileChunks.findMany({ where: eq(fileChunks.fileId, '1') });
      expect(new Set(links.map((l) => l.chunkId))).toEqual(new Set(result.map((c) => c.id)));
    });

    // 50,000 rows is a real spreadsheet (one chunk per row); a single INSERT of that many rows
    // overflows the call stack inside Drizzle's query builder.
    it('should insert a 50,000-row file in one transaction', async () => {
      const params = Array.from({ length: 50_000 }, (_, i) => ({
        index: i,
        text: `Chunk ${i}`,
        userId,
      }));

      const result = await chunkModel.bulkCreate(params, '1');

      expect(result).toHaveLength(50_000);
      expect(result.at(-1)?.index).toBe(49_999);
    }, 60_000);

    it('should roll back every batch when a later batch fails', async () => {
      const params = Array.from({ length: INSERT_BATCH_SIZE + 2 }, (_, i) => ({
        index: i,
        text: `Chunk ${i}`,
        userId,
      })) as any[];
      params[INSERT_BATCH_SIZE + 1] = { index: 'abc', userId };

      await expect(chunkModel.bulkCreate(params, '1')).rejects.toThrow();

      expect(
        await serverDB.query.chunks.findMany({ where: eq(chunks.userId, userId) }),
      ).toHaveLength(0);
      expect(
        await serverDB.query.fileChunks.findMany({ where: eq(fileChunks.fileId, '1') }),
      ).toHaveLength(0);
    });
  });

  describe('delete', () => {
    it('should delete a chunk by id', async () => {
      const { id } = await serverDB
        .insert(chunks)
        .values({ text: 'Test Chunk', userId })
        .returning()
        .then((res) => res[0]);

      await chunkModel.delete(id);

      const chunk = await serverDB.query.chunks.findFirst({
        where: eq(chunks.id, id),
      });
      expect(chunk).toBeUndefined();
    });
  });

  describe('deleteOrphanChunks', () => {
    it('should delete orphaned chunks', async () => {
      // Create orphaned chunks
      await serverDB
        .insert(chunks)
        .values([
          { text: 'Orphan Chunk 1', userId },
          { text: 'Orphan Chunk 2', userId },
        ])
        .returning();

      // Create a non-orphaned chunk
      const [nonOrphanChunk] = await serverDB
        .insert(chunks)
        .values([{ text: 'Non-Orphan Chunk', userId }])
        .returning();

      await serverDB
        .insert(fileChunks)
        .values([{ fileId: '1', chunkId: nonOrphanChunk.id, userId }]);

      // Execute the method
      await chunkModel.deleteOrphanChunks();

      // Check if orphaned chunks are deleted
      const remainingChunks = await serverDB.query.chunks.findMany();
      expect(remainingChunks).toHaveLength(1);
      expect(remainingChunks[0].id).toBe(nonOrphanChunk.id);
    });

    it('should not delete any chunks when there are no orphans', async () => {
      // Create non-orphaned chunks
      const [chunk1, chunk2] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Chunk 1', userId },
          { text: 'Chunk 2', userId },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([
        { fileId: '1', chunkId: chunk1.id, userId },
        { fileId: '2', chunkId: chunk2.id, userId },
      ]);

      // Execute the method
      await chunkModel.deleteOrphanChunks();

      // Check if all chunks are still present
      const remainingChunks = await serverDB.query.chunks.findMany();
      expect(remainingChunks).toHaveLength(2);
    });

    it('should not throw an error when the database is empty', async () => {
      // Ensure the database is empty
      await serverDB.delete(chunks);
      await serverDB.delete(fileChunks);

      // Execute the method and expect it not to throw
      await expect(chunkModel.deleteOrphanChunks()).resolves.not.toThrow();
    });
  });

  describe('semanticSearch', () => {
    it('excludes timed chunks that lost their file access boundary', async () => {
      const [orphan, standalone] = await serverDB
        .insert(chunks)
        .values([
          { metadata: { startTime: 0, endTime: 1 }, text: 'Private transcript', userId },
          { text: 'Standalone text', userId },
        ])
        .returning();
      await serverDB.insert(embeddings).values([
        { chunkId: orphan.id, embeddings: designThinkingQuery, userId },
        { chunkId: standalone.id, embeddings: codeEmbedding, userId },
      ]);

      const result = await chunkModel.semanticSearch({
        embedding: designThinkingQuery,
        fileIds: undefined,
        query: 'transcript',
      });
      expect(result.map((row) => row.id)).toEqual([standalone.id]);
    });

    it('should perform semantic search and return results', async () => {
      const fileId = '1';
      const [chunk1, chunk2] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Test Chunk 1', userId },
          { text: 'Test Chunk 2', userId },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([
        { fileId, chunkId: chunk1.id, userId },
        { fileId, chunkId: chunk2.id, userId },
      ]);

      await serverDB.insert(embeddings).values([
        { chunkId: chunk1.id, embeddings: designThinkingQuery, userId },
        { chunkId: chunk2.id, embeddings: codeEmbedding, userId },
      ]);

      const result = await chunkModel.semanticSearch({
        embedding: designThinkingQuery2,
        fileIds: [fileId],
        query: 'design thinking',
      });

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe(chunk1.id);
      expect(result[1].id).toBe(chunk2.id);
      expect(result[0].similarity).toBeGreaterThan(result[1].similarity);
    });
    // Additional search scenario without file ID
    it('should perform semantic search without fileIds', async () => {
      const [chunk1, chunk2] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Test Chunk 1', userId },
          { text: 'Test Chunk 2', userId },
        ])
        .returning();

      await serverDB.insert(embeddings).values([
        { chunkId: chunk1.id, embeddings: designThinkingQuery, userId },
        { chunkId: chunk2.id, embeddings: codeEmbedding, userId },
      ]);

      const result = await chunkModel.semanticSearch({
        embedding: designThinkingQuery2,
        fileIds: undefined,
        query: 'design thinking',
      });

      expect(result).toBeDefined();
      expect(result).toHaveLength(2);
    });

    // Test empty result scenario
    it('should return empty array when no matches found', async () => {
      const result = await chunkModel.semanticSearch({
        embedding: designThinkingQuery,
        fileIds: ['non-existent-file'],
        query: 'no matches',
      });

      expect(result).toHaveLength(0);
    });
  });

  describe('bulkCreateUnstructuredChunks', () => {
    it('should create multiple unstructured chunks', async () => {
      const [chunk] = await serverDB
        .insert(chunks)
        .values([{ text: 'Chunk 1', userId, index: 0 }])
        .returning();

      const params = [
        { text: 'Unstructured Chunk 1', userId, fileId: '1', parentId: '1', compositeId: chunk.id },
        { text: 'Unstructured Chunk 2', userId, fileId: '1', parentId: '1', compositeId: chunk.id },
      ];

      await chunkModel.bulkCreateUnstructuredChunks(params);

      const createdChunks = await serverDB.query.unstructuredChunks.findMany({
        where: eq(unstructuredChunks.userId, userId),
      });
      expect(createdChunks).toHaveLength(2);
      expect(createdChunks[0]).toMatchObject(params[0]);
      expect(createdChunks[1]).toMatchObject(params[1]);
    });
  });

  describe('findByFileId', () => {
    it('should find chunks by file id with pagination', async () => {
      const fileId = '1';
      const [chunk1, chunk2, chunk3] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Chunk 1', userId, index: 0 },
          { text: 'Chunk 2', userId, index: 1 },
          { text: 'Chunk 3', userId, index: 2 },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([
        { fileId, chunkId: chunk1.id, userId },
        { fileId, chunkId: chunk2.id, userId },
        { fileId, chunkId: chunk3.id, userId },
      ]);

      const result = await chunkModel.findByFileId(fileId, 0);

      expect(result).toHaveLength(3);
      expect(result[0].index).toBe(0);
      expect(result[1].index).toBe(1);
      expect(result[2].index).toBe(2);
    });

    it('should handle chunks with null metadata and return undefined pageNumber', async () => {
      const fileId = '1';
      const [chunk] = await serverDB
        .insert(chunks)
        .values([{ text: 'Chunk with null metadata', userId, index: 0, metadata: null }])
        .returning();

      await serverDB.insert(fileChunks).values([{ fileId, chunkId: chunk.id, userId }]);

      const result = await chunkModel.findByFileId(fileId, 0);

      expect(result).toHaveLength(1);
      expect(result[0].metadata).toBeNull();
      expect(result[0].pageNumber).toBeUndefined();
    });

    it('should handle chunks with metadata containing pageNumber', async () => {
      const fileId = '1';
      const [chunk] = await serverDB
        .insert(chunks)
        .values([
          {
            text: 'Chunk with pageNumber',
            userId,
            index: 0,
            metadata: { pageNumber: 5 } as any,
          },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([{ fileId, chunkId: chunk.id, userId }]);

      const result = await chunkModel.findByFileId(fileId, 0);

      expect(result).toHaveLength(1);
      expect(result[0].pageNumber).toBe(5);
    });
  });

  describe('getChunksTextByFileId', () => {
    it('should get chunks text by file id', async () => {
      const fileId = '1';
      const [chunk1, chunk2] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Chunk 1', userId },
          { text: 'Chunk 2', userId },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([
        { fileId, chunkId: chunk1.id, userId },
        { fileId, chunkId: chunk2.id, userId },
      ]);

      const result = await chunkModel.getChunksTextByFileId(fileId);

      // The query has no ORDER BY, so row order is up to the planner.
      expect(result.map((chunk) => chunk.text).sort()).toEqual(['Chunk 1', 'Chunk 2']);
    });
  });

  describe('countByFileIds', () => {
    it('should count chunks by file ids', async () => {
      const fileIds = ['1', '2'];
      const [chunk1, chunk2, chunk3] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Chunk 1', userId, index: 0 },
          { text: 'Chunk 2', userId, index: 1 },
          { text: 'Chunk 3', userId, index: 2 },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([
        { fileId: '1', chunkId: chunk1.id, userId },
        { fileId: '1', chunkId: chunk2.id, userId },
        { fileId: '2', chunkId: chunk3.id, userId },
      ]);

      const result = await chunkModel.countByFileIds(fileIds);

      expect(result).toHaveLength(2);
      expect(result.find((r) => r.id === '1')?.count).toBe(2);
      expect(result.find((r) => r.id === '2')?.count).toBe(1);
    });

    it('should return empty array for empty file ids', async () => {
      const result = await chunkModel.countByFileIds([]);

      expect(result).toHaveLength(0);
    });

    it('should not count workspace chunks from personal scope', async () => {
      await serverDB.insert(files).values({
        id: 'workspace-file',
        name: 'workspace.pdf',
        url: 'https://example.com/workspace.pdf',
        size: 1000,
        fileType: 'application/pdf',
        userId,
        workspaceId,
      });
      const [chunk] = await serverDB
        .insert(chunks)
        .values({ text: 'Workspace Chunk', userId, workspaceId })
        .returning();
      await serverDB
        .insert(fileChunks)
        .values({ chunkId: chunk.id, fileId: 'workspace-file', userId, workspaceId });

      await expect(chunkModel.countByFileIds(['workspace-file'])).resolves.toHaveLength(0);
    });
  });

  describe('countByFileId', () => {
    it('should count chunks by file id', async () => {
      const fileId = '1';
      const [chunk1, chunk2] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Chunk 1', userId, index: 0 },
          { text: 'Chunk 2', userId, index: 1 },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([
        { fileId, chunkId: chunk1.id, userId },
        { fileId, chunkId: chunk2.id, userId },
      ]);

      const result = await chunkModel.countByFileId(fileId);

      expect(result).toBe(2);
    });

    it('should return 0 for non-existent file id', async () => {
      const result = await chunkModel.countByFileId('non-existent');

      expect(result).toBe(0);
    });
  });

  it.each(['video/mp4', 'video/webm'])(
    'retrieves timed %s transcripts with standard text embeddings and retires them on reindex',
    async (fileType) => {
      const taskId = uuid();
      const fileId = 'video';
      const url = 'videos/recording';
      await serverDB.insert(asyncTasks).values({ id: taskId, userId });
      await serverDB.insert(files).values({
        chunkTaskId: taskId,
        fileType,
        id: fileId,
        name: `recording.${fileType.split('/')[1]}`,
        size: 1000,
        url,
        userId,
      });

      const metadata = { endTime: 32, startTime: 18.25 };
      const publish = (text: string) =>
        chunkModel.publishVideo({
          assertActive: () => {},
          content: text,
          fileId,
          items: [{ index: 0, metadata, text, type: 'DocumentChunk' }],
          taskId,
          url,
        });
      await publish('Design thinking');
      const [chunk] = await chunkModel.findByFileId(fileId);
      await serverDB
        .insert(embeddings)
        .values({ chunkId: chunk.id, embeddings: designThinkingQuery, userId });
      const query = { embedding: designThinkingQuery2, fileIds: [fileId], query: 'design' };
      expect(await chunkModel.semanticSearchForChat(query)).toMatchObject([
        { fileId, id: chunk.id, metadata, text: 'Design thinking' },
      ]);
      expect(await new ChunkModel(serverDB, 'other').semanticSearchForChat(query)).toEqual([]);
      await publish('New content');
      expect(await chunkModel.semanticSearchForChat(query)).toEqual([]);
      expect(
        await chunkModel.searchVideoKeywords({ fileIds: [fileId], terms: ['design'], topK: 5 }),
      ).toEqual([]);
    },
  );

  describe('searchVideoKeywords', () => {
    it('matches literal identifiers only in timed video chunks the caller can read', async () => {
      const video = {
        ...sharedFileList[0],
        fileType: 'video/mp4',
        id: 'video',
        name: 'lesson.mp4',
      };
      await serverDB.insert(files).values(video);
      const timed = {
        metadata: { startTime: 0, endTime: 5 },
        text: '[00:00:00–00:00:05] image_map',
        userId,
      };
      await chunkModel.bulkCreate(
        [timed, { ...timed, text: 'Spoken text imageXmap' }, { text: 'image_map', userId }],
        video.id,
      );
      await chunkModel.bulkCreate([timed], '1');

      const params = { fileIds: [video.id, '1'], terms: ['image_map'], topK: 5 };
      const result = await chunkModel.searchVideoKeywords(params);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        fileId: video.id,
        metadata: timed.metadata,
        text: timed.text,
      });
      expect(await chunkModel.searchVideoKeywords({ ...params, terms: ['05'] })).toEqual([]);
      expect(await chunkModel.searchVideoKeywords({ ...params, terms: [] })).toEqual([]);
      expect(await chunkModel.searchVideoKeywords({ ...params, fileIds: [] })).toEqual([]);
      const other = new ChunkModel(serverDB, 'other');
      expect(await other.searchVideoKeywords(params)).toEqual([]);
    });
  });

  describe('semanticSearchForChat', () => {
    it('should perform semantic search for chat and return results', async () => {
      const fileId = '1';
      const [chunk1, chunk2] = await serverDB
        .insert(chunks)
        .values([
          { text: 'Test Chunk 1', userId },
          { text: 'Test Chunk 2', userId },
        ])
        .returning();

      await serverDB.insert(fileChunks).values([
        { fileId, chunkId: chunk1.id, userId },
        { fileId, chunkId: chunk2.id, userId },
      ]);

      await serverDB.insert(embeddings).values([
        { chunkId: chunk1.id, embeddings: designThinkingQuery, userId },
        { chunkId: chunk2.id, embeddings: codeEmbedding, userId },
      ]);

      const result = await chunkModel.semanticSearchForChat({
        embedding: designThinkingQuery2,
        fileIds: [fileId],
        query: 'design thinking',
      });

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe(chunk1.id);
      expect(result[1].id).toBe(chunk2.id);
      expect(result[0].similarity).toBeGreaterThan(result[1].similarity);
    });
  });

  describe('mapChunkText', () => {
    it('should map chunk text correctly for non-Table type', () => {
      const chunk = {
        text: 'Normal text',
        type: 'Text',
        metadata: {},
      };

      const result = chunkModel['mapChunkText'](chunk);

      expect(result).toBe('Normal text');
    });

    it('should map chunk text correctly for Table type', () => {
      const chunk = {
        text: 'Table text',
        type: 'Table',
        metadata: {
          text_as_html: '<table>...</table>',
        },
      };

      const result = chunkModel['mapChunkText'](chunk);

      expect(result).toBe(`Table text

content in Table html is below:
<table>...</table>
`);
    });

    it('should handle null text', () => {
      const chunk = {
        text: null,
        type: 'Text',
        metadata: {},
      };

      const result = chunkModel['mapChunkText'](chunk);
      expect(result).toBeNull();
    });

    it('should handle missing metadata for Table type', () => {
      const chunk = {
        text: 'Table text',
        type: 'Table',
        metadata: {},
      };

      const result = chunkModel['mapChunkText'](chunk);
      expect(result).toContain('Table text');
      expect(result).toContain('content in Table html is below:');
      expect(result).toContain('undefined'); // metadata.text_as_html is undefined
    });
  });

  describe('findById', () => {
    it('should find a chunk by id', async () => {
      // Create a test chunk
      const [chunk] = await serverDB
        .insert(chunks)
        .values({ text: 'Test Chunk', userId })
        .returning();

      const result = await chunkModel.findById(chunk.id);

      expect(result).toBeDefined();
      expect(result?.id).toBe(chunk.id);
      expect(result?.text).toBe('Test Chunk');
    });

    it('should return null for non-existent id', async () => {
      const result = await chunkModel.findById(uuid());
      expect(result).toBeUndefined();
    });
  });

  describe('semanticSearchForChat', () => {
    // Test empty file ID list scenario
    it('should return empty array when fileIds is empty', async () => {
      const result = await chunkModel.semanticSearchForChat({
        embedding: designThinkingQuery,
        fileIds: [],
        query: 'test',
      });

      expect(result).toHaveLength(0);
    });

    // Test result limit
    it('should limit results to 15 items', async () => {
      const fileId = '1';
      // Create 24 chunks
      const chunkResult = await serverDB
        .insert(chunks)
        .values(
          Array.from({ length: 24 })
            .fill(0)
            .map((_, i) => ({ text: `Test Chunk ${i}`, userId })),
        )
        .returning();

      await serverDB.insert(fileChunks).values(
        chunkResult.map((chunk) => ({
          fileId,
          chunkId: chunk.id,
          userId,
        })),
      );

      await serverDB.insert(embeddings).values(
        chunkResult.map((chunk) => ({
          chunkId: chunk.id,
          embeddings: designThinkingQuery,
          userId,
        })),
      );

      const result = await chunkModel.semanticSearchForChat({
        embedding: designThinkingQuery2,
        fileIds: [fileId],
        query: 'test',
      });

      expect(result).toHaveLength(15);
    });
  });
});
