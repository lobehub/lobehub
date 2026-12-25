import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentDocumentsRuntimeService } from './index';
import { LIBRARY_RUNTIME_WORDING, LibraryExecutionRuntime } from './library';

const context = { agentId: 'agt_1' };
const own = { documentId: 'docs_own', id: '11111111-1111-4111-8111-111111111111', title: 'Mine' };

const service = {
  copyDocument: vi.fn(),
  createDocument: vi.fn(),
  listDocuments: vi.fn(),
  modifyNodes: vi.fn(),
  moveDocuments: vi.fn(),
  readDocument: vi.fn(),
  removeDocument: vi.fn(),
  renameDocument: vi.fn(),
  replaceDocumentContent: vi.fn(),
  updateLoadRule: vi.fn(),
};
const knowledge = {
  addFiles: vi.fn(),
  createDocument: vi.fn(),
  createKnowledgeBase: vi.fn(),
  deleteKnowledgeBase: vi.fn(),
  getFileDetail: vi.fn(),
  listFiles: vi.fn(),
  listKnowledgeBases: vi.fn(),
  readKnowledge: vi.fn(),
  removeFiles: vi.fn(),
  searchKnowledgeBase: vi.fn(),
  updateDocument: vi.fn(),
  viewKnowledgeBase: vi.fn(),
};
const isReadableElsewhere = vi.fn();

const runtime = new LibraryExecutionRuntime(
  service as unknown as AgentDocumentsRuntimeService,
  () => knowledge as any,
  { isReadableElsewhere },
);

beforeEach(() => {
  vi.resetAllMocks();
  isReadableElsewhere.mockResolvedValue(true);
  service.readDocument.mockImplementation(async ({ id }) =>
    id === own.documentId || id === own.id ? { ...own, content: 'body' } : undefined,
  );
  knowledge.updateDocument.mockResolvedValue({ content: 'updated', success: true });
});

describe('LibraryExecutionRuntime', () => {
  describe("the agent's own library", () => {
    it('reads and writes without touching the knowledge bases', async () => {
      service.createDocument.mockResolvedValue(own);
      service.listDocuments.mockResolvedValue([own]);

      await runtime.readDocument({ id: own.id }, context);
      await runtime.listDocuments({}, context);
      const created = await runtime.createDocument({ content: 'x', title: 'Mine' }, context);

      expect(created.state).toMatchObject({ agentId: 'agt_1', documentId: 'docs_own' });
      for (const fn of Object.values(knowledge)) expect(fn).not.toHaveBeenCalled();
    });

    it('keeps working where the knowledge bases cannot be set up', async () => {
      const withoutStorage = new LibraryExecutionRuntime(
        service as unknown as AgentDocumentsRuntimeService,
        () => {
          throw new Error('S3 is not configured');
        },
        { isReadableElsewhere },
      );

      expect((await withoutStorage.readDocument({ id: own.id }, context)).success).toBe(true);
      await expect(withoutStorage.listKnowledgeBases()).rejects.toThrow('S3 is not configured');
    });

    it.each([
      ['to the root', null],
      ['under a document it holds', own.documentId],
    ])('moves %s without touching the knowledge bases', async (_, parentId) => {
      service.moveDocuments.mockResolvedValue([{ id: 'docs_a', status: 'moved' }]);

      const result = await runtime.moveDocuments({ ids: ['docs_a'], parentId }, context);

      expect(result.success).toBe(true);
      expect(service.moveDocuments).toHaveBeenCalledTimes(1);
      expect(knowledge.updateDocument).not.toHaveBeenCalled();
    });

    it('does not move into a folder that was taken away from the agent', async () => {
      isReadableElsewhere.mockResolvedValue(false);
      service.moveDocuments.mockResolvedValue([
        { error: 'Parent not found', id: 'docs_a', status: 'failed' },
      ]);

      const result = await runtime.moveDocuments(
        { ids: ['docs_a'], parentId: 'docs_deleted' },
        context,
      );

      expect(result.success).toBe(false);
      expect(knowledge.updateDocument).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['addFiles', { fileIds: ['file_a'], knowledgeBaseId: 'kb_team' }],
    ['createKnowledgeBase', { name: 'Team' }],
    ['deleteKnowledgeBase', { id: 'kb_team' }],
    ['getFileDetail', { id: 'file_a' }],
    ['listFiles', { category: 'images' }],
    ['removeFiles', { fileIds: ['file_a'], knowledgeBaseId: 'kb_team' }],
    ['searchKnowledgeBase', { query: 'churn' }],
  ] as const)('%s answers what the knowledge-base tool answers', async (api, args) => {
    const answer = { content: api, success: true };
    knowledge[api].mockResolvedValue(answer);

    expect(await (runtime[api] as any)(args)).toBe(answer);
    expect(knowledge[api].mock.calls[0][0]).toEqual(args);
  });

  it('points to its own read API in knowledge-base results', () => {
    expect(LIBRARY_RUNTIME_WORDING.read).toMatchObject({ apiName: 'readDocument' });
    expect(LIBRARY_RUNTIME_WORDING.read!.call('docs_a')).toBe('id="docs_a"');
  });

  describe('other knowledge bases', () => {
    it('reads a document or an upload the agent does not hold', async () => {
      knowledge.readKnowledge.mockResolvedValue({
        content: '<file/>',
        state: { files: [{ fileId: 'x', filename: 'Handbook' }] },
        success: true,
      });

      for (const id of ['docs_team', 'file_pdf']) {
        const result = await runtime.readDocument({ id, limit: 10, offset: 5 }, context);

        expect(knowledge.readKnowledge).toHaveBeenLastCalledWith({
          fileIds: [id],
          limit: 10,
          offset: 5,
        });
        expect(result.state).toEqual({ id, source: 'library', title: 'Handbook' });
      }
    });

    it('preserves the raw reference as requestedId when normalizing a knowledge-base read', async () => {
      knowledge.readKnowledge.mockResolvedValue({
        content: '<file/>',
        state: { files: [{ fileId: 'docs_team', filename: 'Handbook' }] },
        success: true,
      });

      const result = await runtime.readDocument({ id: 'docs_team,' }, context);

      expect(knowledge.readKnowledge).toHaveBeenCalledWith({
        fileIds: ['docs_team'],
        limit: undefined,
        offset: undefined,
      });
      expect(result.state).toEqual({
        id: 'docs_team',
        requestedId: 'docs_team,',
        source: 'library',
        title: 'Handbook',
      });
    });

    it('reports an unreadable file as a failure, not as an empty document', async () => {
      knowledge.readKnowledge.mockResolvedValue({
        content: '<file error/>',
        state: { files: [{ error: 'File not found', fileId: 'file_x', filename: '' }] },
        success: true,
      });

      expect(await runtime.readDocument({ id: 'file_x' }, context)).toEqual({
        content: 'File not found',
        success: false,
      });
    });

    it('edits and renames through the knowledge base', async () => {
      await runtime.replaceDocumentContent({ content: 'new', id: 'docs_team' }, context);
      await runtime.renameDocument({ id: 'docs_team', newTitle: 'New' }, context);

      expect(knowledge.updateDocument.mock.calls).toEqual([
        [{ content: 'new', documentId: 'docs_team' }],
        [{ documentId: 'docs_team', title: 'New' }],
      ]);
      expect(service.replaceDocumentContent).not.toHaveBeenCalled();
    });

    // Without it the model builds a link of its own, and that page never loads.
    it('gives the link into the knowledge base with every document created, edited or listed there', async () => {
      const linked = new LibraryExecutionRuntime(
        service as unknown as AgentDocumentsRuntimeService,
        () => knowledge as any,
        {
          getLibraryDocumentUrl: ({ documentId, knowledgeBaseId }) =>
            `https://app/resource/library/${knowledgeBaseId}/docs/${documentId}`,
          isReadableElsewhere,
        },
      );
      const state = { id: 'docs_team', knowledgeBaseId: 'kb_team' };
      knowledge.createDocument.mockResolvedValue({ content: 'ok', state, success: true });
      knowledge.updateDocument.mockResolvedValue({ content: 'ok', state, success: true });
      knowledge.viewKnowledgeBase.mockResolvedValue({ content: 'rows', state: {}, success: true });

      const link = 'https://app/resource/library/kb_team/docs/docs_team';
      const args = { content: 'x', knowledgeBaseId: 'kb_team', title: 'T' };
      const edit = { content: 'new', id: 'docs_team' };
      expect((await linked.createDocument(args, context)).content).toContain(link);
      expect((await linked.replaceDocumentContent(edit, context)).content).toContain(link);
      expect(
        (await linked.listDocuments({ knowledgeBaseId: 'kb_team' }, context)).content,
      ).toContain('https://app/resource/library/kb_team/docs/');
    });

    it("does not register a document created there as the agent's output", async () => {
      knowledge.createDocument.mockResolvedValue({
        content: 'ok',
        state: { id: 'docs_new' },
        success: true,
      });

      const result = await runtime.createDocument(
        { content: 'x', knowledgeBaseId: 'kb_team', title: 'T' },
        context,
      );

      expect(result.state).toEqual({ documentId: 'docs_new', knowledgeBaseId: 'kb_team' });
      expect(service.createDocument).not.toHaveBeenCalled();
    });

    it('lists with the title filter and the folder', async () => {
      knowledge.viewKnowledgeBase.mockResolvedValue({
        content: 'rows',
        state: { files: [{ fileType: 'custom/document', id: 'docs_a', name: 'A' }] },
        success: true,
      });

      const result = await runtime.listDocuments(
        { knowledgeBaseId: 'kb_team', parentId: 'docs_folder', titleContains: 'A' },
        context,
      );

      expect(knowledge.viewKnowledgeBase).toHaveBeenCalledWith({
        id: 'kb_team',
        limit: undefined,
        offset: undefined,
        parentId: 'docs_folder',
        titleContains: 'A',
      });
      expect(result.state.documents).toHaveLength(1);
    });

    it('moves into a folder there and reports each document', async () => {
      knowledge.updateDocument
        .mockResolvedValueOnce({
          content: 'moved',
          state: { id: 'docs_a', parentTitle: 'Archive', title: 'Pricing' },
          success: true,
        })
        .mockResolvedValueOnce({ content: 'not a note', success: false });

      const result = await runtime.moveDocuments(
        { ids: ['docs_a', 'docs_b'], parentId: 'docs_folder' },
        context,
      );

      expect(result.state).toMatchObject({
        failedCount: 1,
        movedCount: 1,
        parentTitle: 'Archive',
        results: [{ status: 'moved', title: 'Pricing' }, { status: 'failed' }],
      });
      expect(service.moveDocuments).not.toHaveBeenCalled();
    });

    it('passes on why the knowledge base refused', async () => {
      const refused = { content: 'No access to this knowledge base', success: false };
      for (const fn of [
        knowledge.createDocument,
        knowledge.readKnowledge,
        knowledge.updateDocument,
        knowledge.viewKnowledgeBase,
      ])
        fn.mockResolvedValue(refused);

      for (const result of [
        await runtime.readDocument({ id: 'docs_team' }, context),
        await runtime.renameDocument({ id: 'docs_team', newTitle: 'New' }, context),
        await runtime.listDocuments({ knowledgeBaseId: 'kb_team' }, context),
        await runtime.createDocument(
          { content: 'x', knowledgeBaseId: 'kb_team', title: 'T' },
          context,
        ),
      ])
        expect(result).toEqual(refused);
    });

    it.each([
      ['modifyNodes', { id: 'docs_team', operations: [] }],
      ['removeDocument', { id: 'docs_team' }],
      ['copyDocument', { id: 'docs_team' }],
      ['updateLoadRule', { id: 'docs_team', rule: {} }],
    ] as const)('%s says that it works in the own library only', async (api, args) => {
      const result = await (runtime[api] as any)(args, context);

      expect(result.success).toBe(false);
      expect(result.content).toContain('your own library only');
      expect(service.removeDocument).not.toHaveBeenCalled();
    });

    it('leaves the open page to its editor', async () => {
      const result = await runtime.replaceDocumentContent(
        { content: 'new', id: 'docs_team' },
        { ...context, currentDocumentId: 'docs_team', scope: 'page' },
      );

      expect(result.success).toBe(false);
      expect(knowledge.updateDocument).not.toHaveBeenCalled();
    });
  });

  it('does not bring back a document that was taken away from the agent', async () => {
    isReadableElsewhere.mockResolvedValue(false);

    for (const result of [
      await runtime.readDocument({ id: 'docs_deleted' }, context),
      await runtime.replaceDocumentContent({ content: 'x', id: 'docs_deleted' }, context),
    ])
      expect(result).toMatchObject({
        content: expect.stringContaining('Document not found: docs_deleted.'),
        success: false,
      });
    expect(knowledge.readKnowledge).not.toHaveBeenCalled();
    expect(knowledge.updateDocument).not.toHaveBeenCalled();
  });
});
