// @vitest-environment node
import {
  documents,
  files,
  knowledgeBaseFiles,
  knowledgeBases,
  users,
} from '@lobechat/database/schemas';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';

import { knowledgeBaseRuntime } from '../knowledgeBase';

const mocks = vi.hoisted(() => ({
  searchChunks: vi.fn(),
  searchKnowledgeBaseDocuments: vi.fn(),
}));

// No object storage, embedding provider or search index in tests; the rows are real.
vi.mock('@/server/services/file', () => ({ FileService: class {} }));
vi.mock('@/database/models/chunk', () => ({
  ChunkModel: class {
    semanticSearchForChat = mocks.searchChunks;
  },
}));
vi.mock('@/server/services/knowledgeBase/fileEmbeddingModel', () => ({
  resolveFileEmbeddingModel: async () => ({ model: 'embedding', provider: 'openai' }),
}));
vi.mock('@/server/modules/ModelRuntime', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  initModelRuntimeFromDB: async () => ({ embeddings: async () => [[0]] }),
}));
vi.mock('@/server/services/ftsSearch', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createFtsSearchRepo: async () => ({
    searchKnowledgeBaseDocuments: mocks.searchKnowledgeBaseDocuments,
  }),
}));

const db: LobeChatDatabase = await getTestDB();
const userId = 'kb-paths-user';
const strangerId = 'kb-paths-stranger';
const kbId = 'kb-paths-exchanges';
const otherKbId = 'kb-paths-other';

const folder = (id: string, title: string, extra: Partial<typeof documents.$inferInsert> = {}) => ({
  fileType: 'custom/folder',
  filename: title,
  id,
  knowledgeBaseId: kbId,
  source: 'document',
  sourceType: 'api' as const,
  title,
  totalCharCount: 0,
  totalLineCount: 0,
  userId,
  ...extra,
});

const parsedFile = async (id: string, parentId: string | null, content: string) => {
  await db.insert(files).values({
    fileType: 'text/markdown',
    id: `file_${id}`,
    name: 'rest.md',
    parentId,
    size: content.length,
    url: `files/${id}`,
    userId,
  });
  await db.insert(knowledgeBaseFiles).values({
    fileId: `file_${id}`,
    knowledgeBaseId: kbId,
    userId,
  });
  await db.insert(documents).values({
    ...folder(`docs_${id}`, 'rest.md', { content, knowledgeBaseId: null, parentId }),
    fileId: `file_${id}`,
    fileType: 'text/markdown',
    sourceType: 'file',
  });
};

const createRuntime = () =>
  knowledgeBaseRuntime.factory({ serverDB: db, toolManifestMap: {}, userId } as any) as any;

const clear = () => db.delete(users).where(inArray(users.id, [userId, strangerId]));

beforeEach(async () => {
  vi.clearAllMocks();
  await clear();
  await db.insert(users).values([{ id: userId }, { id: strangerId }]);
  await db.insert(knowledgeBases).values([
    { id: kbId, name: 'Exchanges', userId },
    { id: otherKbId, name: 'Other', userId },
  ]);
  await db
    .insert(documents)
    .values([
      folder('docs_binance', 'binance'),
      folder('docs_okx', 'okx'),
      folder('docs_other_folder', 'elsewhere', { knowledgeBaseId: otherKbId }),
      folder('docs_stranger', 'private plans', { knowledgeBaseId: null, userId: strangerId }),
    ]);
  await db.insert(documents).values(folder('docs_spot', 'spot', { parentId: 'docs_okx' }));
  await parsedFile('a', 'docs_binance', 'binance limits');
  await parsedFile('b', 'docs_spot', 'okx limits');
  await parsedFile('c', null, 'overview');
});

afterEach(clear);

describe('knowledge base results tell files with the same name apart', () => {
  it('lists every item with its path', async () => {
    const result = await createRuntime().viewKnowledgeBase({ id: kbId });

    expect(result.content).toContain('| binance/rest.md |');
    expect(result.content).toContain('| okx/spot/rest.md |');
    expect(result.content).toContain('| okx/spot | custom/folder');
    expect(result.content).toContain('| rest.md |');
  });

  it('browses one folder', async () => {
    const result = await createRuntime().viewKnowledgeBase({ id: kbId, parentId: 'docs_okx' });

    expect(result.success).toBe(true);
    expect(result.state.files.map((file: { id: string }) => file.id)).toEqual(['docs_spot']);
  });

  it.each([
    ['of another knowledge base', 'docs_other_folder'],
    ['of another user', 'docs_stranger'],
    ['that does not exist', 'docs_missing'],
  ])('refuses a folder %s', async (_, parentId) => {
    const result = await createRuntime().viewKnowledgeBase({ id: kbId, parentId });

    expect(result.success).toBe(false);
    expect(result.content).toContain(`Folder "${parentId}" not found in knowledge base`);
    expect(result.content).not.toContain('private plans');
  });

  it('reads files with their path', async () => {
    const result = await createRuntime().readKnowledge({ fileIds: ['docs_a', 'file_b', 'docs_c'] });

    expect(result.content).toContain('<file id="docs_a" name="rest.md" path="binance/rest.md"');
    expect(result.content).toContain('<file id="file_b" name="rest.md" path="okx/spot/rest.md"');
    expect(result.content).toContain('<file id="docs_c" name="rest.md" lines=');
  });

  it('searches with paths on both result types', async () => {
    mocks.searchChunks.mockResolvedValue([
      { fileId: 'file_a', fileName: 'rest.md', id: 'chunk-a', similarity: 0.9, text: 'limits' },
    ]);
    mocks.searchKnowledgeBaseDocuments.mockResolvedValue([
      {
        documentId: 'docs_b',
        fileId: 'file_b',
        knowledgeBaseId: kbId,
        relevance: 1,
        snippet: 'limits',
        title: 'rest.md',
        updatedAt: new Date(),
      },
    ]);

    const runtime = createRuntime();
    const result = await runtime.searchKnowledgeBase(
      { query: 'limits' },
      { knowledgeBaseIds: [kbId] },
    );

    expect(result.content).toContain('<file id="file_a" name="rest.md" path="binance/rest.md"');
    expect(result.content).toContain('title="rest.md" path="okx/spot/rest.md"');
  });
});
