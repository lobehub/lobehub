import { describe, expect, it, vi } from 'vitest';

import { KnowledgeBaseExecutionRuntime } from './index';

const updatedAt = new Date('2026-01-01');

const createRuntime = (folder?: Record<string, unknown>) => {
  const getKnowledgeItems = vi.fn(async (_params: Record<string, unknown>) => ({
    hasMore: false,
    items: [
      {
        fileType: 'text/markdown',
        id: 'docs_a',
        name: 'rest.md',
        path: 'binance/rest.md',
        size: 1,
        sourceType: 'file',
        updatedAt,
      },
      {
        fileType: 'text/markdown',
        id: 'docs_b',
        name: 'overview.md',
        size: 1,
        sourceType: 'file',
        updatedAt,
      },
    ],
  }));
  const runtime = new KnowledgeBaseExecutionRuntime(
    { getFileContents: vi.fn(), semanticSearchForChat: vi.fn() },
    {
      getKnowledgeBaseById: async (id: string) => ({ avatar: null, id, name: 'KB', updatedAt }),
      getKnowledgeItems,
    } as any,
    { getDocumentById: async () => folder } as any,
  );
  return { getKnowledgeItems, runtime };
};

describe('KnowledgeBaseExecutionRuntime.viewKnowledgeBase', () => {
  it('lists items by path, and by name at the root', async () => {
    const { runtime } = createRuntime();

    const result = await runtime.viewKnowledgeBase({ id: 'kb' });

    expect(result.content).toContain('`docs_a` | file | binance/rest.md |');
    expect(result.content).toContain('`docs_b` | file | overview.md |');
  });

  it('browses a folder of this knowledge base', async () => {
    const { getKnowledgeItems, runtime } = createRuntime({
      fileType: 'custom/folder',
      id: 'docs_binance',
      knowledgeBaseId: 'kb',
      title: 'binance',
    });

    const result = await runtime.viewKnowledgeBase({ id: 'kb', parentId: ' docs_binance ' });

    expect(getKnowledgeItems).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeBaseId: 'kb', parentId: 'docs_binance' }),
    );
    expect(result.content).toContain('in folder "binance"');
  });

  it('does not list anything for a folder of another knowledge base', async () => {
    const { getKnowledgeItems, runtime } = createRuntime({
      id: 'docs_x',
      knowledgeBaseId: 'kb_other',
    });

    const result = await runtime.viewKnowledgeBase({ id: 'kb', parentId: 'docs_x' });

    expect(result.success).toBe(false);
    expect(getKnowledgeItems).not.toHaveBeenCalled();
  });

  it('treats a blank parentId as omitted', async () => {
    const { getKnowledgeItems, runtime } = createRuntime();

    const result = await runtime.viewKnowledgeBase({ id: 'kb', parentId: '' });

    expect(result.success).toBe(true);
    expect(getKnowledgeItems.mock.calls[0][0]).not.toHaveProperty('parentId');
  });
});
