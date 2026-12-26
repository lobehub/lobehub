import { CUSTOM_DOCUMENT_FILE_TYPE } from '@lobechat/const';
import type { ChunkMetadata, FileChunk } from '@lobechat/types';
import {
  and,
  asc,
  cosineDistance,
  count,
  desc,
  eq,
  inArray,
  isNull,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { chunk } from 'es-toolkit/compat';

import type { NewChunkItem, NewUnstructuredChunkItem } from '../schemas';
import {
  chunks,
  documents,
  embeddings,
  fileChunks,
  files,
  knowledgeBaseFiles,
  messageQueryChunks,
  unstructuredChunks,
  videoFrameEmbeddings,
} from '../schemas';
import type { LobeChatDatabase } from '../type';
import { insertInBatches } from '../utils/batchInsert';
import { lockVideoTranscript } from '../utils/lockVideoTranscript';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

interface FrameScope {
  callerAgentVisibility?: 'private' | 'public' | null;
  fileIds: string[];
  model: string;
}

export class ChunkModel {
  private userId: string;

  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
  }

  private ownership = () =>
    and(
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, chunks),
      sql`${chunks.type} IS DISTINCT FROM 'VideoCitation'`,
    );

  private fileOwnership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, files);

  private fileChunksOwnership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, fileChunks);

  bulkCreate = async (params: NewChunkItem[], fileId: string) => {
    return this.db.transaction(async (trx) => {
      if (params.length === 0) return [];

      // One statement per INSERT_BATCH_SIZE rows, all inside this transaction: a spreadsheet of
      // tens of thousands of rows would otherwise exceed PG's 65,535 bind parameters, and
      // Drizzle's query builder overflows the call stack on that many rows before it gets there.
      const result: (typeof chunks.$inferSelect)[] = [];
      await insertInBatches(params, async (batch) => {
        const created = await trx
          .insert(chunks)
          .values(
            batch.map((p) =>
              buildWorkspacePayload({ userId: this.userId, workspaceId: this.workspaceId }, p),
            ),
          )
          .returning();
        result.push(...created);
      });

      const fileChunksData = result.map((chunk) => ({
        chunkId: chunk.id,
        fileId,
        userId: this.userId,
        workspaceId: this.workspaceId ?? null,
      }));

      await insertInBatches(fileChunksData, (batch) => trx.insert(fileChunks).values(batch));

      return result;
    });
  };

  // Publish the transcript and its active index together. No storage or ASR work runs under the lock.
  publishVideo = async ({
    fileId,
    taskId,
    url,
    items,
    frameEmbeddings,
    content,
    assertActive,
  }: {
    assertActive: () => void;
    content: string;
    fileId: string;
    frameEmbeddings?: { embedding: number[]; index: number; model: string }[];
    items: NewChunkItem[];
    taskId: string;
    url: string;
  }) => {
    if (!items.length || !content) throw new Error('Empty video index');
    await this.db.transaction(async (tx) => {
      const scope = { userId: this.userId, workspaceId: this.workspaceId };
      await lockVideoTranscript(tx, fileId);
      // Lock the current file and invalidate the old index's embedding status atomically.
      const [file] = await tx
        .update(files)
        .set({ embeddingTaskId: null, updatedAt: files.updatedAt })
        .where(
          and(
            eq(files.id, fileId),
            eq(files.chunkTaskId, taskId),
            eq(files.fileType, 'video/mp2t'),
            eq(files.url, url),
            buildWorkspaceWhere(scope, files),
          ),
        )
        .returning();
      if (!file) throw new Error('Video task is no longer current');
      const values = {
        content,
        totalCharCount: content.length,
        totalLineCount: content.split('\n').length,
        visibility: file.visibility,
        userId: file.userId,
        workspaceId: file.workspaceId,
        updatedAt: new Date(),
      };
      const updated = await tx
        .update(documents)
        .set(values)
        .where(
          and(
            eq(documents.fileId, fileId),
            eq(documents.sourceType, 'file'),
            sql`${documents.metadata}->>'source' = 'video-transcript'`,
          ),
        )
        .returning({ id: documents.id });
      if (!updated.length) {
        // The library reads document metadata first once a file has a transcript.
        const sortOrder = (file.metadata as { sortOrder?: unknown } | null)?.sortOrder;
        await tx.insert(documents).values({
          ...values,
          fileId,
          fileType: CUSTOM_DOCUMENT_FILE_TYPE,
          filename: file.name,
          metadata: {
            source: 'video-transcript',
            ...(typeof sortOrder === 'number' && { sortOrder }),
          },
          parentId: file.parentId,
          source: file.url,
          sourceType: 'file',
          title: file.name,
        });
      }

      const previous = tx
        .select({ id: fileChunks.chunkId })
        .from(fileChunks)
        .where(eq(fileChunks.fileId, fileId));
      // Keep the file link for old chat citations, but never embed or rank them again.
      await tx
        .delete(chunks)
        .where(
          and(
            inArray(chunks.id, previous),
            notExists(
              tx
                .select({ id: messageQueryChunks.chunkId })
                .from(messageQueryChunks)
                .where(eq(messageQueryChunks.chunkId, chunks.id)),
            ),
          ),
        );
      await tx.delete(embeddings).where(inArray(embeddings.chunkId, previous));
      await tx.delete(videoFrameEmbeddings).where(inArray(videoFrameEmbeddings.chunkId, previous));
      await tx.update(chunks).set({ type: 'VideoCitation' }).where(inArray(chunks.id, previous));
      const model = new ChunkModel(
        tx as unknown as LobeChatDatabase,
        file.userId,
        file.workspaceId ?? undefined,
      );
      const created = await model.bulkCreate(
        items.map((item) => ({ ...item, userId: file.userId, workspaceId: file.workspaceId })),
        fileId,
      );
      if (frameEmbeddings?.length) {
        // INSERT RETURNING does not guarantee the order of rows.
        const ids = new Map(created.map((row) => [row.index, row.id]));
        await tx.insert(videoFrameEmbeddings).values(
          frameEmbeddings.map(({ embedding, index, model }) => {
            const chunkId = ids.get(index);
            if (!chunkId) throw new Error('Missing video frame chunk');
            return { chunkId, embedding, model };
          }),
        );
      }
      assertActive();
    });
  };

  bulkCreateUnstructuredChunks = async (params: NewUnstructuredChunkItem[]) => {
    return this.db
      .insert(unstructuredChunks)
      .values(
        params.map((p) => ({ ...p, workspaceId: p.workspaceId ?? this.workspaceId ?? null })),
      );
  };

  delete = async (id: string) => {
    return this.db.delete(chunks).where(and(eq(chunks.id, id), this.ownership()));
  };

  deleteOrphanChunks = async () => {
    const orphanedChunks = await this.db
      .select({ chunkId: chunks.id })
      .from(chunks)
      .leftJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .where(isNull(fileChunks.fileId));

    const ids = orphanedChunks.map((chunk) => chunk.chunkId);
    if (ids.length === 0) return;

    const list = chunk(ids, 500);

    await this.db.transaction(async (trx) => {
      await Promise.all(
        list.map(async (chunkIds) => {
          await trx.delete(chunks).where(inArray(chunks.id, chunkIds));
        }),
      );
    });
  };

  findById = async (id: string) => {
    return this.db.query.chunks.findFirst({
      where: and(eq(chunks.id, id), this.ownership()),
    });
  };

  findByFileId = async (id: string, page = 0) => {
    const data = await this.db
      .select({
        abstract: chunks.abstract,
        createdAt: chunks.createdAt,
        id: chunks.id,
        index: chunks.index,
        metadata: chunks.metadata,
        text: chunks.text,
        type: chunks.type,
        updatedAt: chunks.updatedAt,
      })
      .from(chunks)
      .innerJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .innerJoin(files, eq(files.id, fileChunks.fileId))
      .where(
        and(
          eq(fileChunks.fileId, id),
          this.ownership(),
          this.fileChunksOwnership(),
          this.fileOwnership(),
        ),
      )
      .limit(20)
      .offset(page * 20)
      .orderBy(asc(chunks.index));

    return data.map((item) => {
      const metadata = item.metadata as ChunkMetadata;

      return { ...item, metadata, pageNumber: metadata?.pageNumber } as FileChunk;
    });
  };

  getChunksTextByFileId = async (id: string): Promise<{ id: string; text: string }[]> => {
    const data = await this.db
      .select()
      .from(chunks)
      .innerJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .innerJoin(files, eq(files.id, fileChunks.fileId))
      .where(
        and(
          eq(fileChunks.fileId, id),
          this.ownership(),
          this.fileChunksOwnership(),
          this.fileOwnership(),
        ),
      );

    return data
      .map((item) => item.chunks)
      .map((chunk) => ({ id: chunk.id, text: this.mapChunkText(chunk) }))
      .filter((chunk) => chunk.text) as { id: string; text: string }[];
  };

  countByFileIds = async (ids: string[]) => {
    if (ids.length === 0) return [];

    return this.db
      .select({
        count: count(fileChunks.chunkId),
        id: fileChunks.fileId,
      })
      .from(fileChunks)
      .innerJoin(chunks, eq(chunks.id, fileChunks.chunkId))
      .where(and(this.ownership(), inArray(fileChunks.fileId, ids), this.fileChunksOwnership()))
      .groupBy(fileChunks.fileId);
  };

  countByFileId = async (ids: string) => {
    const data = await this.db
      .select({
        count: count(fileChunks.chunkId),
        id: fileChunks.fileId,
      })
      .from(fileChunks)
      .innerJoin(chunks, eq(chunks.id, fileChunks.chunkId))
      .where(and(this.ownership(), eq(fileChunks.fileId, ids), this.fileChunksOwnership()))
      .groupBy(fileChunks.fileId);

    return data[0]?.count ?? 0;
  };

  semanticSearch = async ({
    embedding,
    fileIds,
    restrictedKnowledgeBaseIds,
  }: {
    restrictedKnowledgeBaseIds?: string[];
    embedding: number[];
    fileIds: string[] | undefined;
    query: string;
  }) => {
    const similarity = sql<number>`1 - (${cosineDistance(embeddings.embeddings, embedding)})`;

    const data = await this.db
      .select({
        fileId: fileChunks.fileId,
        fileName: files.name,
        id: chunks.id,
        index: chunks.index,
        metadata: chunks.metadata,
        similarity,
        text: chunks.text,
        type: chunks.type,
      })
      .from(chunks)
      .leftJoin(embeddings, eq(chunks.id, embeddings.chunkId))
      .leftJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .leftJoin(files, eq(fileChunks.fileId, files.id))
      .where(
        and(
          this.ownership(),
          or(
            and(isNull(fileChunks.fileId), sql`${chunks.metadata}->>'startTime' IS NULL`),
            and(this.fileChunksOwnership(), this.fileOwnership()),
          ),
          restrictedKnowledgeBaseIds?.length
            ? notExists(
                this.db
                  .select({ fileId: knowledgeBaseFiles.fileId })
                  .from(knowledgeBaseFiles)
                  .where(
                    and(
                      eq(knowledgeBaseFiles.fileId, fileChunks.fileId),
                      inArray(knowledgeBaseFiles.knowledgeBaseId, restrictedKnowledgeBaseIds),
                    ),
                  ),
              )
            : undefined,
          fileIds ? inArray(fileChunks.fileId, fileIds) : undefined,
        ),
      )
      .orderBy((t) => desc(t.similarity))
      .limit(30);

    return data.map((item) => ({
      ...item,
      metadata: item.metadata as ChunkMetadata,
    }));
  };

  private frameFilter = ({ callerAgentVisibility, fileIds, model }: FrameScope) =>
    and(
      inArray(fileChunks.fileId, fileIds),
      buildWorkspaceWhere(
        { callerAgentVisibility, userId: this.userId, workspaceId: this.workspaceId },
        files,
      ),
      this.ownership(),
      this.fileChunksOwnership(),
      eq(files.fileType, 'video/mp2t'),
      eq(videoFrameEmbeddings.model, model),
    );

  // Check the same scope before starting the optional local query encoder.
  hasVideoFrames = async (scope: FrameScope) => {
    if (!scope.fileIds.length) return false;
    const [row] = await this.db
      .select({ id: chunks.id })
      .from(videoFrameEmbeddings)
      .innerJoin(chunks, eq(chunks.id, videoFrameEmbeddings.chunkId))
      .innerJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .innerJoin(files, eq(files.id, fileChunks.fileId))
      .where(this.frameFilter(scope))
      .limit(1);
    return !!row;
  };

  searchVideoFrames = async (args: FrameScope & { embedding: number[]; topK: number }) => {
    if (!args.fileIds.length) return [];
    const similarity = sql<number>`1 - (${cosineDistance(videoFrameEmbeddings.embedding, args.embedding)})`;
    const rows = await this.db
      .select({
        fileId: files.id,
        fileName: files.name,
        id: chunks.id,
        index: chunks.index,
        metadata: chunks.metadata,
        similarity,
        text: chunks.text,
        type: chunks.type,
      })
      .from(videoFrameEmbeddings)
      .innerJoin(chunks, eq(chunks.id, videoFrameEmbeddings.chunkId))
      .innerJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .innerJoin(files, eq(files.id, fileChunks.fileId))
      .where(this.frameFilter(args))
      .orderBy(desc(similarity), asc(chunks.index), asc(chunks.id))
      .limit(args.topK);
    return rows.map((row) => ({ ...row, metadata: row.metadata as ChunkMetadata }));
  };

  // Search only timed chunks of the same authorized files as the dense retriever.
  // Literal matching preserves identifiers such as image_map and does not treat "_" as a wildcard.
  searchVideoKeywords = async ({
    callerAgentVisibility,
    fileIds,
    terms,
    topK,
  }: {
    callerAgentVisibility?: 'private' | 'public' | null;
    fileIds: string[];
    terms: string[];
    topK: number;
  }) => {
    if (!fileIds.length || !terms.length) return [];
    const text = sql`lower(replace(replace(${chunks.text}, ${'\nOCR: '}, ' '), '] OCR: ', '] '))`;
    const matches = terms.map(
      (term, i) =>
        sql`case when strpos(${text}, ${term}) > 0 then ${i === 0 ? terms.length + 1 : 1}::int else 0 end`,
    );
    const score = sql<number>`(${sql.join(matches, sql` + `)})`;
    const scope = { callerAgentVisibility, userId: this.userId, workspaceId: this.workspaceId };
    const rows = await this.db
      .select({
        fileId: files.id,
        fileName: files.name,
        id: chunks.id,
        index: chunks.index,
        metadata: chunks.metadata,
        similarity: score,
        text: chunks.text,
        type: chunks.type,
      })
      .from(fileChunks)
      .innerJoin(files, eq(files.id, fileChunks.fileId))
      .innerJoin(chunks, eq(chunks.id, fileChunks.chunkId))
      .where(
        and(
          inArray(fileChunks.fileId, fileIds),
          buildWorkspaceWhere(scope, files),
          this.ownership(),
          this.fileChunksOwnership(),
          eq(files.fileType, 'video/mp2t'),
          sql`${chunks.metadata}->>'startTime' IS NOT NULL`,
          sql`${score} > 0`,
        ),
      )
      .orderBy(desc(score), asc(chunks.index), asc(chunks.id))
      .limit(topK);
    return rows.map((row) => ({ ...row, metadata: row.metadata as ChunkMetadata }));
  };

  semanticSearchForChat = async ({
    callerAgentVisibility,
    embedding,
    fileIds,
    topK = 15,
  }: {
    callerAgentVisibility?: 'private' | 'public' | null;
    embedding: number[];
    fileIds: string[] | undefined;
    query: string;
    topK?: number;
  }) => {
    const similarity = sql<number>`1 - (${cosineDistance(embeddings.embeddings, embedding)})`;

    const hasFiles = fileIds && fileIds.length > 0;

    if (!hasFiles) return [];

    const result = await this.db
      .select({
        fileId: files.id,
        fileName: files.name,
        id: chunks.id,
        index: chunks.index,
        metadata: chunks.metadata,
        similarity,
        text: chunks.text,
        type: chunks.type,
      })
      .from(chunks)
      .innerJoin(embeddings, eq(chunks.id, embeddings.chunkId))
      .leftJoin(fileChunks, eq(chunks.id, fileChunks.chunkId))
      .leftJoin(files, eq(files.id, fileChunks.fileId))
      .where(
        and(
          inArray(fileChunks.fileId, fileIds),
          this.ownership(),
          this.fileChunksOwnership(),
          buildWorkspaceWhere(
            { callerAgentVisibility, userId: this.userId, workspaceId: this.workspaceId },
            files,
          ),
        ),
      )
      .orderBy((t) => desc(t.similarity))
      // Relaxed to 15 for now
      .limit(topK);

    return result.map((item) => {
      return {
        fileId: item.fileId,
        fileName: item.fileName,
        id: item.id,
        index: item.index,
        metadata: item.metadata as ChunkMetadata,
        pageNumber: (item.metadata as ChunkMetadata | null)?.pageNumber,
        type: item.type,
        similarity: item.similarity,
        text: this.mapChunkText(item),
      };
    });
  };

  private mapChunkText = (chunk: { metadata: any; text: string | null; type: string | null }) => {
    let text = chunk.text;

    if (chunk.type === 'Table') {
      text = `${chunk.text}

content in Table html is below:
${(chunk.metadata as ChunkMetadata).text_as_html}
`;
    }

    return text;
  };
}
