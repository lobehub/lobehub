// @vitest-environment node
import { documentHistories, documents, users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';

import { releaseDocumentBodyKeys } from '../bodyStorage';
import { DocumentService } from '../index';

/**
 * A save that writes the same bytes as a body another save just released puts
 * the same content-addressed key. The release must never delete it from under
 * that save: the page or version would point at a missing object and fail to open.
 */
const { hooks, objects } = vi.hoisted(() => ({
  hooks: { afterUpload: undefined as undefined | ((key: string) => Promise<void>) },
  objects: new Map<string, Uint8Array>(),
}));

vi.mock('@/envs/file', async (importOriginal) => {
  const actual = await importOriginal<{ fileEnv: Record<string, unknown> }>();
  return { ...actual, fileEnv: { ...actual.fileEnv, DOCUMENT_BODY_S3_ENABLED: true } };
});

vi.mock('@/server/modules/S3', () => ({
  FileS3: class {
    async deleteFile(key: string) {
      objects.delete(key);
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
      await hooks.afterUpload?.(key);
    }
  },
}));
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));
vi.mock('../../resourceEvents', () => ({ publishResourceEvent: vi.fn() }));
vi.mock('../../pageCollab/notify', () => ({ dropPageRooms: vi.fn() }));

const isServerDB = process.env.TEST_SERVER_DB === '1';
const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'document-body-race-user';
const service = new DocumentService(serverDB, userId);

const editorDataWith = (text: string) => ({
  root: { children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }], type: 'root' },
});
const largeBody = (marker: string) => editorDataWith(marker + 'x'.repeat(600 * 1024));

const readRow = async (id: string) => {
  const [row] = await serverDB.select().from(documents).where(eq(documents.id, id));
  return row!;
};

/** A document whose current body is B, after A was saved and released. */
const documentPastA = async () => {
  const { id } = await service.createDocument(
    { content: '# Page', editorData: largeBody('A'), title: 'Page', writeSource: 'system' },
    { skipCountLimitCheck: true },
  );
  const keyA = (await readRow(id)).bodyKey!;
  await serverDB
    .update(documents)
    .set({ bodyBytes: 1, bodyKey: `documents/${id}/b.json`, editorData: null })
    .where(eq(documents.id, id));
  objects.set(
    `documents/${id}/b.json`,
    new Uint8Array(Buffer.from(JSON.stringify(largeBody('B')))),
  );
  await releaseDocumentBodyKeys(serverDB, [keyA]);
  expect(objects.has(keyA)).toBe(false);
  return { id, keyA };
};

/**
 * Runs the release of `key` as soon as the save has uploaded it, while that save
 * is still in flight. The save waits until the release finishes or is held back
 * (by the save's own lock) for a moment, then goes on.
 */
const releaseDuringUpload = (key: string) => {
  let release: Promise<void> | undefined;
  hooks.afterUpload = async (uploaded) => {
    if (uploaded !== key || release) return;
    release = releaseDocumentBodyKeys(serverDB, [key]);
    await Promise.race([release, new Promise((resolve) => setTimeout(resolve, 200))]);
  };
  return () => release;
};

beforeEach(async () => {
  objects.clear();
  hooks.afterUpload = undefined;
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  hooks.afterUpload = undefined;
  await serverDB.delete(documentHistories);
  await serverDB.delete(documents);
  await serverDB.delete(users);
});

describe('releasing a body another save is writing again', () => {
  it('keeps the body of a version snapshot that re-stores the released bytes', async () => {
    const { id, keyA } = await documentPastA();
    const releaseOf = releaseDuringUpload(keyA);

    const saved = await service.trySaveCurrentDocumentHistory(id, 'system', largeBody('A'));
    await releaseOf();

    expect(objects.has(keyA)).toBe(true);
    expect(
      (await service.getDocumentHistoryItem({ documentId: id, historyId: saved!.historyId }))
        .editorData,
    ).toEqual(largeBody('A'));
  });

  // PGlite runs one transaction at a time, so a save's upload cannot interleave
  // with another session there; this needs a real Postgres (TEST_SERVER_DB=1).
  it.skipIf(!isServerDB)(
    'keeps the body of a page save that re-stores the released bytes',
    async () => {
      const { id, keyA } = await documentPastA();
      const releaseOf = releaseDuringUpload(keyA);

      await service.updateDocument(id, {
        content: '# Page',
        editorData: largeBody('A'),
        writeSource: 'system',
      });
      await releaseOf();

      expect(objects.has(keyA)).toBe(true);
      expect((await service.getDocumentById(id))?.editorData).toEqual(largeBody('A'));
    },
  );
});
