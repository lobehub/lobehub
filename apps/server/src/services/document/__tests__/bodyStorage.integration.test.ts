// @vitest-environment node
import { documentHistories, documents, users } from '@lobechat/database/schemas';
import { desc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { DocumentModel } from '@/database/models/document';
import type { LobeChatDatabase } from '@/database/type';

import { copyStoredBody } from '../bodyStorage';
import { DocumentService } from '../index';

const { objects, s3State } = vi.hoisted(() => ({
  objects: new Map<string, Uint8Array>(),
  s3State: { configured: true },
}));

vi.mock('@/server/modules/S3', () => ({
  FileS3: class {
    constructor() {
      if (!s3State.configured) throw new Error('S3 environment variables are not set completely');
    }

    async deleteFiles(keys: string[]) {
      for (const key of keys) objects.delete(key);
    }

    async getFileByteArray(key: string) {
      const bytes = objects.get(key);
      if (!bytes) throw Object.assign(new Error(`NoSuchKey: ${key}`), { name: 'NoSuchKey' });
      return bytes;
    }

    async listFileKeys(prefix: string) {
      return [...objects.keys()].filter((key) => key.startsWith(prefix));
    }

    async uploadBuffer(key: string, buffer: Buffer) {
      objects.set(key, new Uint8Array(buffer));
    }
  },
}));
vi.mock('@/envs/file', async (importOriginal) => {
  const actual = await importOriginal<{ fileEnv: Record<string, unknown> }>();
  return {
    ...actual,
    fileEnv: { ...actual.fileEnv, DOCUMENT_BODY_S3_ENABLED: true },
  };
});
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));
vi.mock('../../resourceEvents', () => ({ publishResourceEvent: vi.fn() }));
vi.mock('../../pageCollab/notify', () => ({ dropPageRooms: vi.fn() }));

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'document-body-storage-user';
const service = new DocumentService(serverDB, userId);

const editorDataWith = (text: string) => ({
  root: {
    children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }],
    type: 'root',
  },
});
// Serializes to a little over 600 KiB, past the 512 KiB inline limit.
const largeBody = (marker: string) => editorDataWith(marker + 'x'.repeat(600 * 1024));
const smallBody = (marker: string) => editorDataWith(marker);

const readRow = async (id: string) => {
  const [row] = await serverDB.select().from(documents).where(eq(documents.id, id));
  return row!;
};
const readHistories = (documentId: string) =>
  serverDB
    .select()
    .from(documentHistories)
    .where(eq(documentHistories.documentId, documentId))
    .orderBy(desc(documentHistories.savedAt));

const create = (editorData: Record<string, any>) =>
  service.createDocument(
    { content: '# Page', editorData, title: 'Page', writeSource: 'system' },
    { skipCountLimitCheck: true },
  );
const update = (id: string, editorData: Record<string, any>) =>
  service.updateDocument(id, { content: '# Page', editorData, writeSource: 'system' });

beforeEach(async () => {
  objects.clear();
  s3State.configured = true;
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(documentHistories);
  await serverDB.delete(documents);
  await serverDB.delete(users);
});

describe('DocumentService body storage', () => {
  it('stores a body over the inline limit in S3 and reads it back', async () => {
    const body = largeBody('A');
    const { id } = await create(body);

    const row = await readRow(id);
    expect(row.editorData).toBeNull();
    expect(row.content).toBe('# Page');
    expect(row.bodyKey).toMatch(new RegExp(`^documents/${id}/[\\da-f]{64}\\.json$`));
    expect(row.bodyBytes).toBe(Buffer.byteLength(JSON.stringify(body)));
    expect(JSON.parse(Buffer.from(objects.get(row.bodyKey!)!).toString('utf8'))).toEqual(body);

    expect((await service.getDocumentById(id))?.editorData).toEqual(body);
  });

  it('keeps a body under the limit inline', async () => {
    const { id } = await create(smallBody('A'));

    expect(await readRow(id)).toMatchObject({
      bodyBytes: null,
      bodyKey: null,
      editorData: smallBody('A'),
    });
    expect(objects.size).toBe(0);
  });

  it('moves the body between S3 and the row as it grows and shrinks', async () => {
    const { id } = await create(smallBody('A'));

    await update(id, largeBody('B'));
    const grown = await readRow(id);
    expect(grown.editorData).toBeNull();
    expect(grown.bodyKey).toMatch(/^documents\//);
    expect((await service.getDocumentById(id))?.editorData).toEqual(largeBody('B'));

    await update(id, smallBody('C'));
    expect(await readRow(id)).toMatchObject({
      bodyBytes: null,
      bodyKey: null,
      editorData: smallBody('C'),
    });
  });

  it('keeps a key-backed version in history and resolves it on read', async () => {
    const { id } = await create(largeBody('A'));
    const keyA = (await readRow(id)).bodyKey;

    await update(id, smallBody('B'));

    const [version] = await readHistories(id);
    expect(version).toMatchObject({ bodyKey: keyA, editorData: null });
    expect(
      (await service.getDocumentHistoryItem({ documentId: id, historyId: version!.id })).editorData,
    ).toEqual(largeBody('A'));
    expect(
      (await service.getDocumentHistoryItem({ documentId: id, historyId: 'head' })).editorData,
    ).toEqual(smallBody('B'));
  });

  it('clears the key when an autosave version is overwritten with an inline body', async () => {
    const { id } = await create(largeBody('A'));
    await update(id, smallBody('B'));
    // Same autosave window: the version written above now records B.
    await update(id, smallBody('C'));

    const rows = await readHistories(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ bodyBytes: null, bodyKey: null, editorData: smallBody('B') });
  });

  it('resolves a key-backed head document in history', async () => {
    const { id } = await create(largeBody('A'));

    expect(
      (await service.getDocumentHistoryItem({ documentId: id, historyId: 'head' })).editorData,
    ).toEqual(largeBody('A'));
  });

  it('keeps large bodies inline when S3 is not configured', async () => {
    s3State.configured = false;
    const { id } = await create(largeBody('A'));

    expect(await readRow(id)).toMatchObject({ bodyKey: null, editorData: largeBody('A') });
  });

  it('removes the stored bodies of a deleted document', async () => {
    const { id } = await create(largeBody('A'));
    await update(id, largeBody('B'));
    expect([...objects.keys()].filter((key) => key.startsWith(`documents/${id}/`))).toHaveLength(2);

    await service.deleteDocument(id);

    expect([...objects.keys()].filter((key) => key.startsWith(`documents/${id}/`))).toEqual([]);
  });

  it('keeps a copy readable after its source is deleted', async () => {
    const { id } = await create(largeBody('A'));

    const { rootId } = await new DocumentModel(serverDB, userId).copyToWorkspace(
      id,
      null,
      userId,
      undefined,
      { copyStoredBody },
    );
    expect((await readRow(rootId)).bodyKey).toMatch(new RegExp(`^documents/${rootId}/`));

    await service.deleteDocument(id);

    expect((await service.getDocumentById(rootId))?.editorData).toEqual(largeBody('A'));
  });
});
