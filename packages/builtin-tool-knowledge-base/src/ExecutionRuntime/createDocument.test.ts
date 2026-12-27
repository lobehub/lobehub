import { describe, expect, it, vi } from 'vitest';

import { KnowledgeBaseExecutionRuntime } from './index';

const setup = () => {
  const documentService = {
    createDocument: vi.fn(async () => ({ id: 'docs_new' })),
    getDocumentById: vi.fn(),
    updateDocument: vi.fn(),
  };
  const knowledgeBaseService = {
    addFilesToKnowledgeBase: vi.fn(),
    createKnowledgeBase: vi.fn(),
    getKnowledgeBaseById: vi.fn(),
    getKnowledgeBases: vi.fn(),
    getKnowledgeItems: vi.fn(),
    removeFilesFromKnowledgeBase: vi.fn(),
    removeKnowledgeBase: vi.fn(),
  };
  const ragService = { getFileContents: vi.fn(), semanticSearchForChat: vi.fn() };
  const runtime = new KnowledgeBaseExecutionRuntime(
    ragService,
    knowledgeBaseService,
    documentService,
  );
  return { documentService, runtime };
};

describe('KnowledgeBaseExecutionRuntime.createDocument', () => {
  it.each([undefined, null, '', '  '])(
    'asks for a title instead of writing a document titled %j',
    async (title) => {
      const { documentService, runtime } = setup();

      const result = await runtime.createDocument({
        content: '# Notes',
        knowledgeBaseId: 'kb_1',
        title: title as unknown as string,
      });

      expect(result.success).toBe(false);
      expect(result.content).toContain('title');
      expect(documentService.createDocument).not.toHaveBeenCalled();
    },
  );

  it('creates a titled document', async () => {
    const { documentService, runtime } = setup();

    const result = await runtime.createDocument({
      content: '# Notes',
      knowledgeBaseId: 'kb_1',
      title: 'Notes',
    });

    expect(result.success).toBe(true);
    expect(documentService.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeBaseId: 'kb_1', title: 'Notes' }),
    );
  });
});
