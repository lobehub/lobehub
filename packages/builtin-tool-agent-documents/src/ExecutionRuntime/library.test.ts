import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentDocumentsRuntimeService } from './index';
import { LibraryExecutionRuntime } from './library';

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
  createDocument: vi.fn(),
  readKnowledge: vi.fn(),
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

    it('lists with the title filter', async () => {
      knowledge.viewKnowledgeBase.mockResolvedValue({
        content: 'rows',
        state: { files: [{ fileType: 'custom/document', id: 'docs_a', name: 'A' }] },
        success: true,
      });

      const result = await runtime.listDocuments(
        { knowledgeBaseId: 'kb_team', titleContains: 'A' },
        context,
      );

      expect(knowledge.viewKnowledgeBase).toHaveBeenCalledWith({
        id: 'kb_team',
        limit: undefined,
        offset: undefined,
        titleContains: 'A',
      });
      expect(result.state.documents).toHaveLength(1);
    });

    it('moves into a folder there and reports each document', async () => {
      knowledge.updateDocument
        .mockResolvedValueOnce({ content: 'moved', success: true })
        .mockResolvedValueOnce({ content: 'not a note', success: false });

      const result = await runtime.moveDocuments(
        { ids: ['docs_a', 'docs_b'], parentId: 'docs_folder' },
        context,
      );

      expect(result.state).toMatchObject({ failedCount: 1, movedCount: 1 });
      expect(service.moveDocuments).not.toHaveBeenCalled();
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
      expect(result).toEqual({ content: 'Document not found: docs_deleted', success: false });
    expect(knowledge.readKnowledge).not.toHaveBeenCalled();
    expect(knowledge.updateDocument).not.toHaveBeenCalled();
  });
});
