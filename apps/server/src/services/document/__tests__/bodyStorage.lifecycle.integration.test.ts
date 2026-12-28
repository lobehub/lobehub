// @vitest-environment node
import { documentHistories, documents, users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';

import { sweepDeletedDocumentBodies } from '../bodyStorage';
import { DocumentService } from '../index';

const { flags, objects } = vi.hoisted(() => ({
  flags: { writes: true },
  objects: new Map<string, Uint8Array>(),
}));

vi.mock('@/envs/file', async (importOriginal) => {
  const actual = await importOriginal<{ fileEnv: Record<string, unknown> }>();
  return {
    ...actual,
    fileEnv: new Proxy(actual.fileEnv, {
      get: (target, key) =>
        key === 'DOCUMENT_BODY_S3_ENABLED' ? flags.writes : Reflect.get(target, key),
    }),
  };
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
    }
  },
}));
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));
vi.mock('../../resourceEvents', () => ({ publishResourceEvent: vi.fn() }));
vi.mock('../../pageCollab/notify', () => ({ dropPageRooms: vi.fn() }));

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'document-body-lifecycle-user';
const service = new DocumentService(serverDB, userId);

const editorDataWith = (text: string) => ({
  root: { children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }], type: 'root' },
});
const largeBody = (marker: string) => editorDataWith(marker + 'x'.repeat(600 * 1024));
const smallBody = (marker: string) => editorDataWith(marker);

const readRow = async (id: string) => {
  const [row] = await serverDB.select().from(documents).where(eq(documents.id, id));
  return row!;
};
const keysOf = (documentId: string) =>
  [...objects.keys()].filter((key) => key.startsWith(`documents/${documentId}/`)).sort();

const create = (editorData: Record<string, any>) =>
  service.createDocument(
    { content: '# Page', editorData, title: 'Page', writeSource: 'system' },
    { skipCountLimitCheck: true },
  );
const update = (
  id: string,
  editorData: Record<string, any>,
  saveSource: 'autosave' | 'manual' = 'autosave',
) =>
  service.updateDocument(id, { content: '# Page', editorData, saveSource, writeSource: 'system' });

beforeEach(async () => {
  objects.clear();
  flags.writes = true;
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(documentHistories);
  await serverDB.delete(documents);
  await serverDB.delete(users);
});

describe('DOCUMENT_BODY_S3_ENABLED', () => {
  it('keeps large bodies inline while writes are off', async () => {
    flags.writes = false;

    const { id } = await create(largeBody('A'));

    expect(await readRow(id)).toMatchObject({ bodyKey: null, editorData: largeBody('A') });
    expect(objects.size).toBe(0);
  });

  it('still reads bodies stored while writes were on', async () => {
    const { id } = await create(largeBody('A'));
    flags.writes = false;

    expect((await service.getDocumentById(id))?.editorData).toEqual(largeBody('A'));
  });

  it('writes the next save inline once writes are turned off', async () => {
    const { id } = await create(largeBody('A'));
    flags.writes = false;

    await update(id, largeBody('B'));

    expect(await readRow(id)).toMatchObject({ bodyKey: null, editorData: largeBody('B') });
  });
});

describe('superseded bodies', () => {
  it('deletes a body no row references after an autosave version moves past it', async () => {
    const { id } = await create(largeBody('A'));
    const keyA = (await readRow(id)).bodyKey!;
    await update(id, largeBody('B')); // version: A; document: B
    const keyB = (await readRow(id)).bodyKey!;
    expect(keysOf(id)).toEqual([keyA, keyB].sort());

    await update(id, largeBody('C')); // same autosave window: version becomes B

    const keyC = (await readRow(id)).bodyKey!;
    expect(keysOf(id)).toEqual([keyB, keyC].sort());
  });

  it('keeps a body a version still references when the page moves on', async () => {
    const { id } = await create(largeBody('A'));
    const keyA = (await readRow(id)).bodyKey!;

    await update(id, smallBody('B'));

    expect(keysOf(id)).toEqual([keyA]);
  });

  it('deletes the bodies of versions trimmed past the limit', async () => {
    const { id } = await create(largeBody('v0'));
    const firstKey = (await readRow(id)).bodyKey!;
    // Manual versions keep 20; the 21st save trims the version holding v0.
    for (let i = 1; i <= 21; i++) await update(id, largeBody(`v${i}`), 'manual');

    const versions = await serverDB
      .select({ bodyKey: documentHistories.bodyKey })
      .from(documentHistories)
      .where(eq(documentHistories.documentId, id));
    expect(versions).toHaveLength(20);
    expect(versions.map((row) => row.bodyKey)).not.toContain(firstKey);
    expect(objects.has(firstKey)).toBe(false);
  });
});

describe('sweepDeletedDocumentBodies', () => {
  it('removes the bodies of documents that are gone and keeps the others', async () => {
    const { id: gone } = await create(largeBody('gone'));
    const { id: kept } = await create(largeBody('kept'));
    await serverDB.delete(documents).where(eq(documents.id, gone));

    await sweepDeletedDocumentBodies(serverDB, [gone, kept]);

    expect(keysOf(gone)).toEqual([]);
    expect(keysOf(kept)).toHaveLength(1);
  });
});
