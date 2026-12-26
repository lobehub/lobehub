import { describe, expect, it, vi } from 'vitest';

import { KnowledgeBaseExecutionRuntime } from './index';

const createRuntime = (hasMore: boolean) =>
  new KnowledgeBaseExecutionRuntime(
    { getFileContents: vi.fn(), semanticSearchForChat: vi.fn() },
    undefined,
    undefined,
    { getKnowledgeItems: async () => ({ hasMore, items: [] }) } as any,
  );

describe('KnowledgeBaseExecutionRuntime.listFiles', () => {
  it('points past a page whose files are all left out', async () => {
    const result = await createRuntime(true).listFiles({ limit: 1, offset: 2 });

    expect(result.content).toContain('offset=3');
    expect(result.state).toMatchObject({ files: [], hasMore: true });
  });

  it('says the library is empty only on the last page', async () => {
    const result = await createRuntime(false).listFiles({});

    expect(result.content).toBe('No files found in your resource library.');
    expect(result.state).toMatchObject({ hasMore: false });
  });
});
