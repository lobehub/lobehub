// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { ChunkModel } from '@/database/models/chunk';
import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import { knowledgeBaseFiles } from '@/database/schemas';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { createFtsSearchRepo } from '@/server/services/ftsSearch';
import { getRestrictedKnowledgeBaseIds } from '@/server/services/knowledgeBaseAccess';

import { getFrameQueryEncoder } from '../chunk/videoEmbedding';
import { DocumentService } from '../document';
import { resolveFileEmbeddingModel } from './fileEmbeddingModel';
import { KnowledgeBaseSearchService } from './index';

vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  assertContentsNotInRestrictedKnowledgeBase: vi.fn(),
  getRestrictedKnowledgeBaseIds: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/database/models/agentDocuments', () => ({ AgentDocumentModel: vi.fn() }));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({
  DocumentModel: vi.fn(),
  MAX_DOCUMENT_PARENT_WALK_DEPTH: 512,
}));
vi.mock('@/database/models/file', () => ({ FileModel: vi.fn() }));
vi.mock('@/server/services/ftsSearch', () => ({ createFtsSearchRepo: vi.fn() }));
vi.mock('../chunk/videoEmbedding', () => ({
  FRAME_MODEL: 'test-encoder',
  getFrameQueryEncoder: vi.fn(),
}));
vi.mock('../document', () => ({ DocumentService: vi.fn() }));
vi.mock('./fileEmbeddingModel', () => ({ resolveFileEmbeddingModel: vi.fn() }));
vi.mock('@/server/modules/ModelRuntime', () => ({ initModelRuntimeFromDB: vi.fn() }));
vi.mock('@/database/utils/workspace', () => ({
  buildWorkspaceWhere: vi.fn(function () {
    return 'WORKSPACE_SCOPE';
  }),
}));

describe('KnowledgeBaseSearchService', () => {
  const userId = 'user_test';
  let agentDocumentModelMock: any;
  let chunkModelMock: any;
  let documentModelMock: any;
  let fileModelMock: any;
  let searchRepoMock: any;
  let documentServiceMock: any;
  let serverDB: any;
  let service: KnowledgeBaseSearchService;

  beforeEach(() => {
    vi.clearAllMocks();

    agentDocumentModelMock = { listRevokedFromAllAgents: vi.fn().mockResolvedValue([]) };
    chunkModelMock = {
      hasVideoFrames: vi.fn().mockResolvedValue(false),
      searchVideoFrames: vi.fn().mockResolvedValue([]),
      searchVideoKeywords: vi.fn().mockResolvedValue([]),
      semanticSearchForChat: vi.fn(),
    };
    documentModelMock = { findById: vi.fn(), findByFileId: vi.fn() };
    fileModelMock = { findById: vi.fn() };
    searchRepoMock = { searchKnowledgeBaseDocuments: vi.fn() };
    documentServiceMock = { parseFile: vi.fn() };
    serverDB = {
      execute: vi.fn().mockResolvedValue([]),
      query: {
        knowledgeBaseFiles: { findMany: vi.fn().mockResolvedValue([]) },
      },
    };

    vi.mocked(AgentDocumentModel).mockImplementation(function () {
      return agentDocumentModelMock;
    });
    vi.mocked(ChunkModel).mockImplementation(function () {
      return chunkModelMock;
    });
    vi.mocked(DocumentModel).mockImplementation(function () {
      return documentModelMock;
    });
    vi.mocked(FileModel).mockImplementation(function () {
      return fileModelMock;
    });
    vi.mocked(createFtsSearchRepo).mockResolvedValue(searchRepoMock);
    vi.mocked(DocumentService).mockImplementation(function () {
      return documentServiceMock;
    });

    service = new KnowledgeBaseSearchService(serverDB, userId);
  });

  describe('getFileContents', () => {
    it('does not reparse private sources on behalf of a public agent', async () => {
      fileModelMock.findById.mockResolvedValue({ id: 'file_private', visibility: 'private' });
      const scoped = new KnowledgeBaseSearchService(serverDB, userId, 'ws', 'public');
      expect(await scoped.getFileContents(['file_private'])).toMatchObject([
        { content: '', error: 'File not found' },
      ]);
      expect(documentServiceMock.parseFile).not.toHaveBeenCalled();
    });

    it('still returns the content when the folder lookup fails', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      serverDB.execute.mockRejectedValue(new Error('timeout'));
      documentModelMock.findById.mockResolvedValue({ content: 'Body', id: 'docs_a', title: 'A' });

      const [file] = await service.getFileContents(['docs_a']);

      expect(file).toMatchObject({ content: 'Body', filename: 'A' });
      expect(file.path).toBeUndefined();
      consoleError.mockRestore();
    });

    it('reads docs_* directly from documents table without touching files', async () => {
      documentModelMock.findById.mockResolvedValue({
        content: '# Title\n\nBody.',
        filename: 'note.md',
        id: 'docs_abc',
        metadata: { tag: 'note' },
        title: 'Title',
      });

      const result = await service.getFileContents(['docs_abc']);

      expect(documentModelMock.findById).toHaveBeenCalledWith('docs_abc');
      expect(fileModelMock.findById).not.toHaveBeenCalled();
      expect(result[0]).toMatchObject({
        content: '# Title\n\nBody.',
        fileId: 'docs_abc',
        filename: 'Title',
        metadata: { tag: 'note' },
      });
      expect(result[0].error).toBeUndefined();
    });

    describe('file-backed agent documents (uploaded into the Documents panel)', () => {
      // `AgentDocumentsService.importFile` stores the bytes in `files` and writes an empty
      // `documents` row pointing at them; only the original file holds the text.
      const placeholder = {
        content: '',
        fileId: 'file_RievR3MzZrMG',
        fileType: 'text/markdown',
        filename: 'product-spec.md',
        id: 'docs_sq6UdPi9clb74C4e',
        metadata: null,
        sourceType: 'file',
        title: 'product-spec.md',
        totalCharCount: 0,
      };

      it('reads docs_* through the underlying file instead of the empty placeholder', async () => {
        documentModelMock.findById.mockResolvedValue(placeholder);
        fileModelMock.findById.mockResolvedValue({
          id: 'file_RievR3MzZrMG',
          name: 'product-spec.md',
        });
        documentModelMock.findByFileId.mockResolvedValue(undefined);
        documentServiceMock.parseFile.mockResolvedValue({
          content: '# Product Spec\n\nShip the uploader.',
          metadata: null,
        });

        const result = await service.getFileContents(['docs_sq6UdPi9clb74C4e']);

        expect(fileModelMock.findById).toHaveBeenCalledWith('file_RievR3MzZrMG');
        expect(documentServiceMock.parseFile).toHaveBeenCalledWith('file_RievR3MzZrMG');
        expect(result[0]).toMatchObject({
          content: '# Product Spec\n\nShip the uploader.',
          fileId: 'docs_sq6UdPi9clb74C4e',
          filename: 'product-spec.md',
          totalCharCount: 34,
        });
        expect(result[0].error).toBeUndefined();
      });

      it('reuses an existing parse cache for the placeholder file', async () => {
        documentModelMock.findById.mockResolvedValue(placeholder);
        fileModelMock.findById.mockResolvedValue({
          id: 'file_RievR3MzZrMG',
          name: 'product-spec.md',
        });
        documentModelMock.findByFileId.mockResolvedValue({
          content: 'cached parse',
          metadata: null,
        });

        const result = await service.getFileContents(['docs_sq6UdPi9clb74C4e']);

        expect(documentServiceMock.parseFile).not.toHaveBeenCalled();
        expect(result[0]).toMatchObject({ content: 'cached parse', totalCharCount: 12 });
      });

      it('keeps reading an edited docs_* row that happens to reference a file', async () => {
        documentModelMock.findById.mockResolvedValue({
          ...placeholder,
          content: 'hand-written notes',
          fileType: 'custom/document',
        });

        const result = await service.getFileContents(['docs_sq6UdPi9clb74C4e']);

        expect(fileModelMock.findById).not.toHaveBeenCalled();
        expect(result[0].content).toBe('hand-written notes');
      });
    });

    it('does not read back an agent document deleted from every agent', async () => {
      documentModelMock.findById.mockResolvedValue({
        content: 'STANDING RULE: reply with RULE-ACTIVE',
        filename: 'rules.md',
        id: 'docs_deleted',
        title: 'rules',
      });
      agentDocumentModelMock.listRevokedFromAllAgents.mockResolvedValue(['docs_deleted']);

      const result = await service.getFileContents(['docs_deleted']);

      // One batched lookup for every docs_* id in the call.
      expect(agentDocumentModelMock.listRevokedFromAllAgents).toHaveBeenCalledTimes(1);
      expect(agentDocumentModelMock.listRevokedFromAllAgents).toHaveBeenCalledWith([
        'docs_deleted',
      ]);
      expect(result).toEqual([
        {
          content: '',
          error: 'Document not found',
          fileId: 'docs_deleted',
          filename: 'Unknown document docs_deleted',
        },
      ]);
    });

    it('returns "Document not found" when docs_* id is missing', async () => {
      documentModelMock.findById.mockResolvedValue(undefined);

      const result = await service.getFileContents(['docs_missing']);

      expect(result[0]).toMatchObject({
        content: '',
        error: 'Document not found',
        fileId: 'docs_missing',
      });
      expect(fileModelMock.findById).not.toHaveBeenCalled();
    });

    it('returns parsed content for file_* via documentModel.findByFileId', async () => {
      fileModelMock.findById.mockResolvedValue({ id: 'file_xyz', name: 'doc.pdf' });
      documentModelMock.findByFileId.mockResolvedValue({
        content: 'parsed body',
        metadata: { pages: 2 },
      });

      const result = await service.getFileContents(['file_xyz']);

      expect(documentModelMock.findByFileId).toHaveBeenCalledWith('file_xyz');
      expect(documentServiceMock.parseFile).not.toHaveBeenCalled();
      expect(result[0]).toMatchObject({
        content: 'parsed body',
        fileId: 'file_xyz',
        filename: 'doc.pdf',
        metadata: { pages: 2 },
      });
    });

    it('falls back to documentService.parseFile when no parsed document exists', async () => {
      fileModelMock.findById.mockResolvedValue({ id: 'file_new', name: 'fresh.pdf' });
      documentModelMock.findByFileId.mockResolvedValue(undefined);
      documentServiceMock.parseFile.mockResolvedValue({
        content: 'just parsed',
        metadata: null,
      });

      const result = await service.getFileContents(['file_new']);

      expect(documentServiceMock.parseFile).toHaveBeenCalledWith('file_new');
      expect(result[0]).toMatchObject({
        content: 'just parsed',
        fileId: 'file_new',
        filename: 'fresh.pdf',
      });
      expect(result[0].error).toBeUndefined();
    });

    it('surfaces a parse failure as an error entry without throwing', async () => {
      fileModelMock.findById.mockResolvedValue({ id: 'file_bad', name: 'bad.pdf' });
      documentModelMock.findByFileId.mockResolvedValue(undefined);
      documentServiceMock.parseFile.mockRejectedValue(new Error('parser exploded'));

      const result = await service.getFileContents(['file_bad']);

      expect(result[0]).toMatchObject({
        content: '',
        error: 'Failed to parse file: parser exploded',
        fileId: 'file_bad',
        filename: 'bad.pdf',
      });
    });

    it('returns "File not found" when file_* id is missing', async () => {
      fileModelMock.findById.mockResolvedValue(undefined);

      const result = await service.getFileContents(['file_missing']);

      expect(result[0]).toMatchObject({
        content: '',
        error: 'File not found',
        fileId: 'file_missing',
      });
    });

    it('handles mixed batch of docs_* and file_* in one call', async () => {
      documentModelMock.findById.mockResolvedValue({
        content: 'note content',
        filename: 'note.md',
        id: 'docs_a',
        title: 'Note',
      });
      fileModelMock.findById.mockResolvedValue({ id: 'file_b', name: 'paper.pdf' });
      documentModelMock.findByFileId.mockResolvedValue({
        content: 'paper content',
        metadata: null,
      });

      const result = await service.getFileContents(['docs_a', 'file_b']);

      expect(result).toHaveLength(2);
      expect(result.find((r) => r.fileId === 'docs_a')?.content).toBe('note content');
      expect(result.find((r) => r.fileId === 'file_b')?.content).toBe('paper content');
    });
  });

  describe('semanticSearchForChat', () => {
    it('excludes shared files with any unapproved restricted membership from both paths', async () => {
      const scoped = new KnowledgeBaseSearchService(serverDB, userId, 'workspace');
      vi.mocked(getRestrictedKnowledgeBaseIds).mockResolvedValueOnce(['hidden', 'mounted']);
      serverDB.query.knowledgeBaseFiles.findMany
        .mockResolvedValueOnce([{ fileId: 'allowed' }, { fileId: 'mixed' }])
        .mockResolvedValueOnce([{ fileId: 'mixed' }, { fileId: 'direct' }]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([
        { fileId: 'mixed' },
        { fileId: 'allowed' },
        { documentId: 'inline' },
      ]);
      chunkModelMock.semanticSearchForChat.mockResolvedValue([]);
      const mounted = vi.fn().mockResolvedValue(['mounted']);
      const result = await scoped.semanticSearchForChat(
        {
          fileIds: ['direct'],
          knowledgeIds: ['open', 'hidden', 'mounted'],
          query: 'slides',
        },
        { resolveUsableKnowledgeBaseIds: mounted },
      );
      expect(result.documents).toEqual([{ fileId: 'allowed' }, { documentId: 'inline' }]);
      expect(mounted).toHaveBeenCalledWith(['hidden', 'mounted']);
      expect(searchRepoMock.searchKnowledgeBaseDocuments).toHaveBeenCalledWith(
        'slides',
        ['open', 'mounted'],
        20,
      );
      for (const method of [
        chunkModelMock.semanticSearchForChat,
        chunkModelMock.searchVideoKeywords,
      ])
        expect(method).toHaveBeenCalledWith(expect.objectContaining({ fileIds: ['allowed'] }));
    });
    beforeEach(() => {
      vi.mocked(resolveFileEmbeddingModel).mockResolvedValue({
        model: 'text-embedding-3-small',
        provider: 'openai',
      });
      vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
        embeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
      } as any);
    });

    it('encodes only scoped videos and keeps speech when the local image encoder fails', async () => {
      const encode = vi.fn().mockResolvedValue([1]);
      vi.mocked(getFrameQueryEncoder).mockReturnValue(encode);
      const query = 'A red square';
      const search = () => service.semanticSearchForChat({ fileIds: ['lecture'], query });
      const speech = { fileId: 'lecture', id: 'speech', similarity: 1, text: 'Speech' };
      chunkModelMock.semanticSearchForChat.mockResolvedValue([speech]);
      await search();
      expect(encode).not.toHaveBeenCalled();
      chunkModelMock.hasVideoFrames.mockResolvedValue(true);
      const frame = { ...speech, id: 'frame', text: 'Image' };
      chunkModelMock.searchVideoFrames.mockResolvedValue([frame]);
      expect((await search()).chunks.map((row) => row.id)).toContain('frame');
      expect(encode).toHaveBeenCalledWith(query);
      expect(chunkModelMock.searchVideoFrames).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'test-encoder',
          fileIds: ['lecture'],
          embedding: [1],
        }),
      );
      encode.mockRejectedValueOnce(new Error('private text'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect((await search()).chunks).toEqual([speech]);
        expect(JSON.stringify(warn.mock.calls)).not.toContain('private text');
      } finally {
        warn.mockRestore();
        vi.mocked(getFrameQueryEncoder).mockReset();
      }
    });

    it('reports degraded keyword retrieval without logging private inputs', async () => {
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        chunkModelMock.searchVideoKeywords.mockRejectedValueOnce(new Error('private input'));
        chunkModelMock.semanticSearchForChat.mockResolvedValue([]);
        const result = await service.semanticSearchForChat({
          fileIds: ['lecture'],
          query: 'private input',
        });
        expect(result.errors).toEqual({ keyword: 'Video keyword search failed' });
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('keyword'), {
          fileCount: 1,
          knowledgeBaseCount: 0,
          vectorAvailable: true,
        });
      } finally {
        warning.mockRestore();
      }
    });

    it('keeps scoped lexical video hits when embeddings fail', async () => {
      serverDB.query.knowledgeBaseFiles.findMany.mockResolvedValue([{ fileId: 'lecture' }]);
      chunkModelMock.semanticSearchForChat.mockRejectedValue(new Error('offline'));
      chunkModelMock.searchVideoKeywords.mockResolvedValue([
        { fileId: 'lecture', id: 'screen', index: 2, text: '[00:01:00–00:01:10] OCR: image_map' },
      ]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);
      const result = await service.semanticSearchForChat({
        knowledgeIds: ['kb1'],
        query: 'image_map',
      });
      expect(chunkModelMock.searchVideoKeywords).toHaveBeenCalledWith(
        expect.objectContaining({ fileIds: ['lecture'], terms: ['image_map'] }),
      );
      expect(result.chunks.map(({ id }) => id)).toEqual(['screen']);
      expect(result.errors?.vector).toBe('offline');
    });

    it('keeps unrelated chapters out of a quoted video answer but retains all search hits', async () => {
      serverDB.query.knowledgeBaseFiles.findMany.mockResolvedValue([{ fileId: 'lecture' }]);
      serverDB.execute.mockResolvedValue([{ id: 'lecture', path: 'courses/' }]);
      const video = { fileId: 'lecture', fileName: 'lesson.ts' };
      const primary = {
        ...video,
        id: 'intro',
        index: 0,
        metadata: { startTime: 0 },
        similarity: 2,
        text: '[00:00:00–00:00:20] initial documents include HTML and Markdown',
      };
      const other = {
        ...video,
        id: 'other',
        index: 7,
        metadata: { startTime: 210 },
        similarity: 1,
        text: '[00:03:30–00:04:00] PDF documents can have columns',
      };
      chunkModelMock.semanticSearchForChat.mockResolvedValue([primary, other]);
      chunkModelMock.searchVideoKeywords.mockResolvedValue([primary, other]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);
      const query = (query: string) =>
        service.semanticSearchForChat({ knowledgeIds: ['kb1'], query });
      const result = await query('What are “initial documents”?');
      expect(result.chunks.map((c) => c.id)).toEqual(['intro', 'other']);
      expect(result.fileResults[0].path).toBe('courses/lesson.ts');
      expect(result.fileResults[0].topChunks.map((c) => c.id)).toEqual(['intro']);
      chunkModelMock.semanticSearchForChat.mockResolvedValue([other, primary]);
      chunkModelMock.searchVideoKeywords.mockResolvedValue([]);
      const delayed = await query('What are “initial documents”?');
      expect(delayed.chunks.map((c) => c.id)).toEqual(['other', 'intro']);
      expect(delayed.fileResults[0].topChunks.map((c) => c.id)).toEqual(['intro']);
      expect((await query('Compare “HTML” and “PDF”')).fileResults[0].topChunks).toHaveLength(2);
      expect((await query('What are file types?')).fileResults[0].topChunks).toHaveLength(2);
    });

    it('grounds both sides of a screen in one frame and keeps comparisons and raw hits', async () => {
      serverDB.query.knowledgeBaseFiles.findMany.mockResolvedValue([{ fileId: 'lecture' }]);
      const frame = (id: string, startTime: number, text: string) => ({
        fileId: 'lecture',
        fileName: 'lesson.ts',
        id,
        index: startTime,
        metadata: { endTime: startTime + 1, source: 'video-frame', startTime },
        similarity: 1 / startTime,
        text,
      });
      const first = frame('demo', 1, 'Left: a page. Right: code.');
      const second = frame('editor', 2, 'Left: a document. Right: object data.');
      const speech = { ...frame('speech', 3, 'How the parser works'), metadata: { startTime: 3 } };
      chunkModelMock.semanticSearchForChat.mockResolvedValue([first, second, speech]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);
      const search = (query: string) =>
        service.semanticSearchForChat({ knowledgeIds: ['kb1'], query });
      for (const query of ['What is on the left and right?', '演示中左右两张截图分别显示什么？']) {
        const result = await search(query);
        expect(result.chunks.map((c) => c.id)).toEqual(['demo', 'editor', 'speech']);
        expect(result.fileResults[0].topChunks.map((c) => c.id)).toEqual(['demo', 'speech']);
      }
      for (const query of [
        'Compare the left and right panels across slides',
        '对比两页的左右布局',
        '在一分钟左右出现了什么？',
        'Describe the parser',
      ]) {
        expect((await search(query)).fileResults[0].topChunks).toHaveLength(3);
      }
      chunkModelMock.semanticSearchForChat.mockResolvedValue([
        { ...first, text: 'A title.' },
        second,
      ]);
      expect(
        (await search('What is on the left and right?')).fileResults[0].topChunks,
      ).toHaveLength(2);
    });

    it('embeds the query with the resolved workspace model', async () => {
      vi.mocked(resolveFileEmbeddingModel).mockResolvedValue({
        model: 'text-embedding-3-large',
        provider: 'azure',
      });
      const embeddings = vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]);
      vi.mocked(initModelRuntimeFromDB).mockResolvedValue({ embeddings } as any);
      chunkModelMock.semanticSearchForChat.mockResolvedValue([]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);

      const scopedService = new KnowledgeBaseSearchService(serverDB, userId, 'workspace-1');
      await scopedService.semanticSearchForChat({ fileIds: ['f1'], query: 'hello' });

      expect(resolveFileEmbeddingModel).toHaveBeenCalledWith(serverDB, userId, 'workspace-1');
      expect(initModelRuntimeFromDB).toHaveBeenCalledWith(serverDB, userId, 'azure', 'workspace-1');
      expect(embeddings).toHaveBeenCalledWith(
        expect.objectContaining({ input: 'hello', model: 'text-embedding-3-large' }),
        expect.anything(),
      );
    });

    it('forwards the caller agent visibility to the selected BM25 backend', async () => {
      chunkModelMock.semanticSearchForChat.mockResolvedValue([]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);
      const scopedService = new KnowledgeBaseSearchService(
        serverDB,
        userId,
        'workspace-1',
        'public',
      );

      await scopedService.semanticSearchForChat({ knowledgeIds: ['kb_1'], query: 'hello' });

      expect(createFtsSearchRepo).toHaveBeenCalledWith({
        callerAgentVisibility: 'public',
        db: serverDB,
        usage: 'knowledge_base',
        userId,
        workspaceId: 'workspace-1',
      });
    });

    it('groups chunks by file and ranks them by average top-3 similarity', async () => {
      chunkModelMock.semanticSearchForChat.mockResolvedValue([
        { id: 'c1', fileId: 'f1', fileName: 'a.pdf', similarity: 0.9, text: 'aaa' },
        { id: 'c2', fileId: 'f1', fileName: 'a.pdf', similarity: 0.8, text: 'bbb' },
        { id: 'c3', fileId: 'f2', fileName: 'b.pdf', similarity: 0.95, text: 'ccc' },
      ]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);

      const result = await service.semanticSearchForChat({
        knowledgeIds: ['kb_1'],
        query: 'hello',
        topK: 5,
      });

      expect(result.fileResults).toHaveLength(2);
      // f2 has higher single-chunk similarity → ranked first
      expect(result.fileResults[0].fileId).toBe('f2');
      expect(result.fileResults[1].fileId).toBe('f1');
      // f1's topChunks are sorted desc by similarity
      expect(result.fileResults[1].topChunks.map((c) => c.id)).toEqual(['c1', 'c2']);
      expect(result.chunks).toHaveLength(3);
      expect(result.totalResults).toBe(3);
      expect(result.errors).toBeUndefined();
      expect(result.rejections).toBeUndefined();
    });

    it('skips BM25 entirely when no knowledgeIds are provided', async () => {
      chunkModelMock.semanticSearchForChat.mockResolvedValue([]);

      const result = await service.semanticSearchForChat({ query: 'hi' });

      expect(searchRepoMock.searchKnowledgeBaseDocuments).not.toHaveBeenCalled();
      expect(result.documents).toEqual([]);
    });

    it('expands knowledgeIds into file_ids via knowledgeBaseFiles before vector search', async () => {
      serverDB.query.knowledgeBaseFiles.findMany.mockResolvedValue([
        { fileId: 'file_1' },
        { fileId: 'file_2' },
      ]);
      chunkModelMock.semanticSearchForChat.mockResolvedValue([]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);

      await service.semanticSearchForChat({
        fileIds: ['file_extra'],
        knowledgeIds: ['kb_x'],
        query: 'hi',
      });

      expect(chunkModelMock.semanticSearchForChat).toHaveBeenCalledWith(
        expect.objectContaining({
          fileIds: ['file_1', 'file_2', 'file_extra'],
        }),
      );
    });

    it('scopes the knowledgeBaseFiles lookup to the caller (no cross-user KB resolution)', async () => {
      serverDB.query.knowledgeBaseFiles.findMany.mockResolvedValue([{ fileId: 'file_1' }]);
      chunkModelMock.semanticSearchForChat.mockResolvedValue([]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([]);

      await service.semanticSearchForChat({
        knowledgeIds: ['kb_victim'],
        query: 'hi',
      });

      // ownership predicate must be built for the caller's userId + table
      expect(buildWorkspaceWhere).toHaveBeenCalledWith(
        { userId, workspaceId: undefined },
        knowledgeBaseFiles,
      );
      // and it must be combined into the actual findMany WHERE clause
      const { where } = serverDB.query.knowledgeBaseFiles.findMany.mock.calls[0][0];
      expect(where).toBeDefined();
    });

    it('captures vector path failure in errors + rejections, keeps BM25 documents', async () => {
      chunkModelMock.semanticSearchForChat.mockRejectedValue(
        Object.assign(new Error('bad api key'), { errorType: 'InvalidProviderAPIKey' }),
      );
      searchRepoMock.searchKnowledgeBaseDocuments.mockResolvedValue([
        {
          documentId: 'docs_1',
          knowledgeBaseId: 'kb_1',
          relevance: 1.5,
          snippet: 'snip',
          title: 't',
          updatedAt: new Date(),
        },
      ]);

      const result = await service.semanticSearchForChat({
        knowledgeIds: ['kb_1'],
        query: 'hi',
      });

      expect(result.chunks).toEqual([]);
      expect(result.documents).toHaveLength(1);
      expect(result.errors?.vector).toBe('bad api key');
      expect(result.rejections?.vector).toMatchObject({ errorType: 'InvalidProviderAPIKey' });
      expect(result.errors?.bm25).toBeUndefined();
    });

    it('captures BM25 failure independently from a successful vector path', async () => {
      chunkModelMock.semanticSearchForChat.mockResolvedValue([
        { id: 'c1', fileId: 'f1', fileName: 'a.pdf', similarity: 0.9, text: 'aaa' },
      ]);
      searchRepoMock.searchKnowledgeBaseDocuments.mockRejectedValue(new Error('bm25 down'));

      const result = await service.semanticSearchForChat({
        knowledgeIds: ['kb_1'],
        query: 'hi',
      });

      expect(result.chunks).toHaveLength(1);
      expect(result.documents).toEqual([]);
      expect(result.errors?.bm25).toBe('bm25 down');
      expect(result.errors?.vector).toBeUndefined();
      expect(result.rejections?.bm25).toBeInstanceOf(Error);
    });

    it('returns empty results with both errors when both paths fail', async () => {
      chunkModelMock.semanticSearchForChat.mockRejectedValue(new Error('vec dead'));
      searchRepoMock.searchKnowledgeBaseDocuments.mockRejectedValue(new Error('bm25 dead'));

      const result = await service.semanticSearchForChat({
        knowledgeIds: ['kb_1'],
        query: 'hi',
      });

      expect(result.chunks).toEqual([]);
      expect(result.documents).toEqual([]);
      expect(result.fileResults).toEqual([]);
      expect(result.totalResults).toBe(0);
      expect(result.errors).toEqual({ bm25: 'bm25 dead', vector: 'vec dead' });
      expect(result.rejections?.vector).toBeDefined();
      expect(result.rejections?.bm25).toBeDefined();
    });
  });
});
