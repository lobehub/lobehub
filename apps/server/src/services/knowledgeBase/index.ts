import { type LobeChatDatabase } from '@lobechat/database';
import {
  type ChatSemanticSearchChunk,
  clampSemanticSearchTopK,
  type FileSearchResult,
  RequestTrigger,
  type SemanticSearchChunk,
  type SemanticSearchSchemaType,
} from '@lobechat/types';
import { and, inArray } from 'drizzle-orm';
import pMap from 'p-map';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { ChunkModel } from '@/database/models/chunk';
import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import type { FtsSearchKnowledgeBaseDocumentHit } from '@/database/repositories/ftsSearch';
import { findFolderPaths } from '@/database/repositories/knowledge/folderPaths';
import { knowledgeBaseFiles } from '@/database/schemas';
import { isFileBackedPlaceholder } from '@/database/utils/fileBackedPlaceholder';
import { readOriginalCharCount } from '@/database/utils/parsedDocument';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { FRAME_MODEL, getFrameQueryEncoder } from '@/server/services/chunk/videoEmbedding';
import { DocumentService } from '@/server/services/document';
import { resolveEnterpriseContentScopes } from '@/server/services/enterpriseKnowledge/contentAccess';
import { createFtsSearchRepo } from '@/server/services/ftsSearch';
import {
  assertContentsNotInRestrictedKnowledgeBase,
  getRestrictedKnowledgeBaseIds,
  type UsableKnowledgeBaseResolver,
} from '@/server/services/knowledgeBaseAccess';

import { resolveFileEmbeddingModel } from './fileEmbeddingModel';
import { fuseVideoResults, selectVideoEvidence, videoSearchTerms } from './videoSearch';

export interface FileContentResult {
  content: string;
  error?: string;
  fileId: string;
  filename: string;
  metadata?: Record<string, any> | null;
  /** Original character count when the stored text was cut at parse time. */
  originalCharCount?: number;
  /** Location in its library (`okx/spot/rest.md`). Absent at the root. */
  path?: string;
  preview?: string;
  totalCharCount?: number;
  totalLineCount?: number;
}

export interface SemanticSearchForChatResult {
  chunks: SemanticSearchChunk[];
  documents: (FtsSearchKnowledgeBaseDocumentHit & { path?: string })[];
  errors?: { bm25?: string; keyword?: string; vector?: string };
  fileResults: FileSearchResult[];
  /**
   * Raw rejection reasons preserved for callers (e.g. lambda chunk router)
   * that need to map provider errors to TRPCError codes. Present only when
   * a search path failed.
   */
  rejections?: { bm25?: unknown; keyword?: unknown; vector?: unknown };
  totalResults: number;
}

const groupAndRankFiles = (chunks: ChatSemanticSearchChunk[], topK: number): FileSearchResult[] => {
  const fileMap = new Map<string, FileSearchResult>();

  for (const chunk of chunks) {
    const fileId = chunk.fileId || 'unknown';
    const fileName = chunk.fileName || `File ${fileId}`;

    if (!fileMap.has(fileId)) {
      fileMap.set(fileId, { fileId, fileName, relevanceScore: 0, topChunks: [] });
    }

    fileMap.get(fileId)!.topChunks.push({
      id: chunk.id,
      similarity: chunk.similarity,
      text: chunk.text || '',
    });
  }

  for (const fileResult of fileMap.values()) {
    fileResult.topChunks.sort((a, b) => b.similarity - a.similarity);
    const top3 = fileResult.topChunks.slice(0, 3);
    fileResult.relevanceScore =
      top3.reduce((sum, chunk) => sum + chunk.similarity, 0) / top3.length;
    fileResult.topChunks = fileResult.topChunks.slice(0, 3);
  }

  return Array.from(fileMap.values())
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
    .slice(0, topK);
};

const withPath = <T extends object>(item: T, folder: string | undefined, name: string) =>
  folder ? { ...item, path: folder + name } : item;

/**
 * Shared query service for knowledge base RAG (semantic search + file content
 * retrieval). Used by both the lambda chunk router and the builtin
 * knowledge-base tool server runtime so the orchestration only lives in one
 * place.
 */
export class KnowledgeBaseSearchService {
  private serverDB: LobeChatDatabase;
  private userId: string;
  private chunkModel: ChunkModel;
  private documentModel: DocumentModel;
  private fileModel: FileModel;
  private documentServiceInstance?: DocumentService;
  private callerAgentVisibility?: 'private' | 'public' | null;

  private workspaceId?: string;

  constructor(
    serverDB: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    callerAgentVisibility?: 'private' | 'public' | null,
    private readonly askerId?: string | null,
  ) {
    this.serverDB = serverDB;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.callerAgentVisibility = callerAgentVisibility;
    this.chunkModel = new ChunkModel(serverDB, userId, workspaceId);
    // Public-agent gate: `documentModel.ownership()` excludes caller-private
    // rows, so a workspace-shared agent cannot resolve chunks back to a
    // private document body. Chunks themselves don't yet have a visibility
    // mirror (spec §2.3 defers that migration), so the doc-layer gate is the
    // enforcement point today.
    this.documentModel = new DocumentModel(serverDB, userId, workspaceId, callerAgentVisibility);
    this.fileModel = new FileModel(serverDB, userId, workspaceId);
  }

  private get documentService() {
    this.documentServiceInstance ??= new DocumentService(
      this.serverDB,
      this.userId,
      this.workspaceId,
      this.callerAgentVisibility,
    );
    return this.documentServiceInstance;
  }

  async semanticSearchForChat(
    input: SemanticSearchSchemaType,
    options: { resolveUsableKnowledgeBaseIds?: UsableKnowledgeBaseResolver } = {},
  ): Promise<SemanticSearchForChatResult> {
    const topK = clampSemanticSearchTopK(input.topK ?? 20, 20);
    const restricted = this.workspaceId
      ? await getRestrictedKnowledgeBaseIds({
          serverDB: this.serverDB,
          userId: this.userId,
          workspaceId: this.workspaceId,
        })
      : [];
    const blocked = new Set(restricted);
    if (restricted.length && options.resolveUsableKnowledgeBaseIds) {
      for (const id of await options.resolveUsableKnowledgeBaseIds(restricted)) blocked.delete(id);
    }
    const knowledgeIds = (input.knowledgeIds ?? []).filter((id) => !blocked.has(id));

    const candidateLimit = Math.max(topK, 20);
    const fileScope = (async () => {
      let finalFileIds = input.fileIds ?? [];
      if (knowledgeIds.length > 0) {
        // Scope the knowledge-base → file resolution to the caller so a user
        // cannot resolve another user's knowledgeBaseId to the victim's fileIds.
        const knowledgeFiles = await this.serverDB.query.knowledgeBaseFiles.findMany({
          where: and(
            inArray(knowledgeBaseFiles.knowledgeBaseId, knowledgeIds),
            buildWorkspaceWhere(
              { userId: this.userId, workspaceId: this.workspaceId },
              knowledgeBaseFiles,
            ),
          ),
        });
        finalFileIds = knowledgeFiles.map((f) => f.fileId).concat(finalFileIds);
      }

      const ids = new Set(finalFileIds);
      // A file shared with another, unreadable library is still restricted.
      if (ids.size && blocked.size) {
        const memberships = await this.serverDB.query.knowledgeBaseFiles.findMany({
          columns: { fileId: true },
          where: and(
            inArray(knowledgeBaseFiles.fileId, [...ids]),
            inArray(knowledgeBaseFiles.knowledgeBaseId, [...blocked]),
          ),
        });
        for (const { fileId } of memberships) ids.delete(fileId);
      }
      return [...ids];
    })();

    const keywordPath = async () => {
      const fileIds = await fileScope;
      const terms = videoSearchTerms(input.query);
      if (!fileIds.length || !terms.length) return [];
      return this.chunkModel.searchVideoKeywords({
        callerAgentVisibility: this.callerAgentVisibility,
        fileIds,
        terms,
        topK: candidateLimit,
      });
    };

    const imagePath = async (): Promise<SemanticSearchChunk[]> => {
      const encode = getFrameQueryEncoder();
      if (!encode || !input.query.trim()) return [];
      const scope = {
        callerAgentVisibility: this.callerAgentVisibility,
        fileIds: await fileScope,
        model: FRAME_MODEL,
      };
      if (!scope.fileIds.length || !(await this.chunkModel.hasVideoFrames(scope))) return [];
      return this.chunkModel.searchVideoFrames({
        ...scope,
        embedding: await encode(input.query),
        topK: 3,
      });
    };

    // Path 1: vector search over file chunks
    const vectorPath = async (): Promise<SemanticSearchChunk[]> => {
      const { model, provider } = await resolveFileEmbeddingModel(
        this.serverDB,
        this.userId,
        this.workspaceId,
      );
      const modelRuntime = await initModelRuntimeFromDB(
        this.serverDB,
        this.userId,
        provider,
        this.workspaceId,
      );

      // slice content to make sure in the context window limit
      const query = input.query.length > 8000 ? input.query.slice(0, 8000) : input.query;

      const embeddings = await modelRuntime.embeddings(
        { dimensions: 1024, input: query, model },
        { metadata: { trigger: RequestTrigger.SemanticSearch }, user: this.userId },
      );

      return this.chunkModel.semanticSearchForChat({
        embedding: embeddings![0],
        callerAgentVisibility: this.callerAgentVisibility,
        fileIds: await fileScope,
        query: input.query,
        topK: candidateLimit,
      });
    };

    // Path 2: BM25 search over KB-scoped custom/document documents
    const bm25Path = async (): Promise<FtsSearchKnowledgeBaseDocumentHit[]> => {
      if (knowledgeIds.length === 0) return [];
      /**
       * BM25 results already contain snippets, so provider selection and the
       * public-agent visibility gate must both be resolved before the search.
       */
      const ftsSearchRepo = await createFtsSearchRepo({
        callerAgentVisibility: this.callerAgentVisibility,
        db: this.serverDB,
        userId: this.userId,
        usage: 'knowledge_base',
        workspaceId: this.workspaceId,
      });
      const hits = await ftsSearchRepo.searchKnowledgeBaseDocuments(
        input.query,
        knowledgeIds,
        topK,
      );
      if (!blocked.size) return hits;
      const allowed = new Set(await fileScope);
      return hits.filter((hit) => !hit.fileId || allowed.has(hit.fileId));
    };

    const [vectorResult, bm25Result, keywordResult, imageResult] = await Promise.allSettled([
      vectorPath(),
      bm25Path(),
      keywordPath(),
      imagePath(),
    ]);
    if (imageResult.status === 'rejected') {
      // Encoder errors may contain the question or local paths.
      console.warn('[KnowledgeBaseSearchService] Frame retrieval unavailable.');
    }

    const chunks = fuseVideoResults<SemanticSearchChunk>(
      vectorResult.status === 'fulfilled' ? vectorResult.value : [],
      keywordResult.status === 'fulfilled' ? keywordResult.value : [],
      topK,
      input.query,
      imageResult.status === 'fulfilled' ? imageResult.value : [],
    );
    const documents: FtsSearchKnowledgeBaseDocumentHit[] =
      bm25Result.status === 'fulfilled' ? bm25Result.value : [];

    const errors: { bm25?: string; keyword?: string; vector?: string } = {};
    const rejections: { bm25?: unknown; keyword?: unknown; vector?: unknown } = {};

    if (vectorResult.status === 'rejected') {
      const error = vectorResult.reason as any;
      const errorType = error?.errorType;
      errors.vector = error?.message || errorType || 'Vector search failed';
      rejections.vector = error;
      console.error('[KnowledgeBaseSearchService] vector path failed', error);
    }
    if (keywordResult.status === 'rejected') {
      errors.keyword = 'Video keyword search failed';
      console.warn('[KnowledgeBaseSearchService] keyword path failed', {
        fileCount: input.fileIds?.length ?? 0,
        knowledgeBaseCount: knowledgeIds.length,
        vectorAvailable: vectorResult.status === 'fulfilled',
      });
      rejections.keyword = keywordResult.reason;
    }
    if (bm25Result.status === 'rejected') {
      const error = bm25Result.reason as any;
      errors.bm25 = error?.message || 'BM25 search failed';
      rejections.bm25 = error;
      console.error('[KnowledgeBaseSearchService] BM25 path failed', error);
    }

    const fileResults = groupAndRankFiles(selectVideoEvidence(chunks, input.query), topK);
    const folders = await this.findFolders(
      [...fileResults.map(({ fileId }) => fileId), ...documents.map((doc) => doc.documentId)],
      this.userId,
      knowledgeIds.length > 0 ? knowledgeIds : undefined,
    );

    return {
      chunks,
      documents: documents.map((doc) => withPath(doc, folders.get(doc.documentId), doc.title)),
      errors: Object.keys(errors).length > 0 ? errors : undefined,
      fileResults: fileResults.map((file) =>
        withPath(file, folders.get(file.fileId), file.fileName),
      ),
      rejections: Object.keys(rejections).length > 0 ? rejections : undefined,
      totalResults: chunks.length + documents.length,
    };
  }

  /** Where items sit in their library. Only a hint, so a failed lookup never costs the result. */
  private async findFolders(ids: string[], userId: string, knowledgeBaseIds?: string[]) {
    try {
      return await findFolderPaths(
        this.serverDB,
        {
          callerAgentVisibility: this.callerAgentVisibility,
          userId,
          workspaceId: this.workspaceId,
        },
        { ids, knowledgeBaseIds },
      );
    } catch (error) {
      console.error('[KnowledgeBaseSearchService] folder lookup failed', error);
      return new Map<string, string>();
    }
  }

  /**
   * @param options.resolveUsableKnowledgeBaseIds Only agent tool runtimes pass it, so a
   *   member's "No access" knowledge base stays readable by the agents it is mounted on while
   *   direct reads keep the manager-only rule.
   */
  async getFileContents(
    ids: string[],
    options: { resolveUsableKnowledgeBaseIds?: UsableKnowledgeBaseResolver } = {},
  ): Promise<FileContentResult[]> {
    const contents = await this.readContents(ids, options);
    // Looked up as the asker: content granted out of someone else's library comes without its
    // path, because the grant may not cover the folders above it.
    const folders = await this.findFolders(
      contents.filter(({ error }) => !error).map(({ fileId }) => fileId),
      this.askerId ?? this.userId,
    );
    return contents.map((file) => withPath(file, folders.get(file.fileId), file.filename));
  }

  private async readContents(
    ids: string[],
    options: { resolveUsableKnowledgeBaseIds?: UsableKnowledgeBaseResolver },
  ): Promise<FileContentResult[]> {
    await assertContentsNotInRestrictedKnowledgeBase(
      {
        serverDB: this.serverDB,
        userId: this.askerId ?? this.userId,
        workspaceId: this.workspaceId,
      },
      ids,
      options,
    );
    const scopes = await resolveEnterpriseContentScopes(
      { serverDB: this.serverDB, userId: this.askerId, workspaceId: this.workspaceId },
      ids,
    );
    // Validate the complete batch before reading or parsing any content.
    if (scopes.size > 0) {
      return (
        await pMap(
          ids,
          (id) => {
            // An enterprise owner's scope applies only to that exact item.
            // Ordinary siblings in a mixed batch stay in the caller's scope.
            const ownerId = scopes.get(id) ?? this.askerId ?? this.userId;
            return new KnowledgeBaseSearchService(
              this.serverDB,
              ownerId,
              undefined,
              this.callerAgentVisibility,
              this.askerId,
            ).readScopedContents([id]);
          },
          { concurrency: 3 },
        )
      ).flat();
    }
    if (this.askerId && this.askerId !== this.userId)
      return new KnowledgeBaseSearchService(
        this.serverDB,
        this.askerId,
        this.workspaceId,
        this.callerAgentVisibility,
        this.askerId,
      ).readScopedContents(ids);
    return this.readScopedContents(ids);
  }

  private async readScopedContents(ids: string[]): Promise<FileContentResult[]> {
    // A document deleted from every agent it was bound to keeps its row for recovery;
    // reading it here would hand the removed content straight back. Resolved for the
    // whole batch up front.
    const docIds = ids.filter((id) => id.startsWith('docs_'));
    const deletedAgentDocuments = new Set(
      docIds.length > 0
        ? await new AgentDocumentModel(
            this.serverDB,
            this.userId,
            this.workspaceId,
          ).listRevokedFromAllAgents(docIds)
        : [],
    );

    return pMap(
      ids,
      async (id) => {
        // ---- Branch A: docs_* — read documents.content directly ----
        // KB inline documents (custom/document) have no S3 file.
        if (id.startsWith('docs_')) {
          const doc = await this.documentModel.findById(id);
          if (!doc || deletedAgentDocuments.has(id)) {
            return {
              content: '',
              error: 'Document not found',
              fileId: id,
              filename: `Unknown document ${id}`,
            };
          }
          // A file uploaded into an agent's Documents panel is an empty row pointing at the
          // original file; its text only exists once the file is parsed.
          if (isFileBackedPlaceholder(doc)) {
            return this.readFileContent(doc.fileId!, {
              filename: doc.title || doc.filename || undefined,
              resultId: id,
            });
          }
          const content = doc.content ?? '';
          const lines = content.split('\n');
          return {
            content,
            fileId: id,
            filename: doc.title || doc.filename || 'Untitled',
            metadata: doc.metadata,
            originalCharCount: readOriginalCharCount(doc.metadata),
            preview: lines.slice(0, 5).join('\n'),
            totalCharCount: content.length,
            totalLineCount: lines.length,
          };
        }

        // ---- Branch B: file_* — original file/parse path ----
        return this.readFileContent(id, { resultId: id });
      },
      { concurrency: 3 },
    );
  }

  /**
   * Read a file's parsed text, parsing it on first read.
   *
   * `resultId` is echoed back as `fileId` so callers can match results to the ids they asked for.
   */
  private async readFileContent(
    fileId: string,
    { filename, resultId }: { filename?: string; resultId: string },
  ): Promise<FileContentResult> {
    const file = await this.fileModel.findById(fileId);
    if (
      !file ||
      (this.workspaceId && this.callerAgentVisibility === 'public' && file.visibility === 'private')
    ) {
      return {
        content: '',
        error: 'File not found',
        fileId: resultId,
        filename: filename ?? `Unknown file ${resultId}`,
      };
    }

    // `findByFileId` skips agent-document placeholders, so a hit is always parsed text.
    let document: { content: string | null; metadata: Record<string, any> | null } | undefined =
      await this.documentModel.findByFileId(fileId);

    if (!document) {
      try {
        document = await this.documentService.parseFile(fileId);
      } catch (error) {
        return {
          content: '',
          error: `Failed to parse file: ${(error as Error).message}`,
          fileId: resultId,
          filename: filename ?? file.name,
        };
      }
    }

    const content = document.content || '';
    const lines = content.split('\n');
    return {
      content,
      fileId: resultId,
      filename: filename ?? file.name,
      metadata: document.metadata,
      originalCharCount: readOriginalCharCount(document.metadata),
      preview: lines.slice(0, 5).join('\n'),
      totalCharCount: content.length,
      totalLineCount: lines.length,
    };
  }
}
