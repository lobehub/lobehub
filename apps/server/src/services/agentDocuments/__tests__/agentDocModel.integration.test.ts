// @vitest-environment node
import { agents, documents, users } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';

import { AgentDocModel } from '../agentDocModel';

const { objects } = vi.hoisted(() => ({ objects: new Map<string, Uint8Array>() }));

vi.mock('@/server/modules/S3', () => ({
  FileS3: class {
    async getFileByteArray(key: string) {
      const bytes = objects.get(key);
      if (!bytes) throw Object.assign(new Error(`NoSuchKey: ${key}`), { name: 'NoSuchKey' });
      return bytes;
    }

    async uploadBuffer(key: string, buffer: Buffer) {
      objects.set(key, new Uint8Array(buffer));
    }
  },
}));

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'agent-doc-body-user';
const agentId = 'agent-doc-body-agent';
const body = { root: { children: [{ text: 'stored in S3', type: 'text' }], type: 'root' } };

/** An agent document whose body has been moved to S3, as a large page save does. */
const createStoredDocument = async (model: AgentDocModel) => {
  const created = await model.create(agentId, 'large.md', '# Large', {
    editorData: { root: { children: [{ text: 'old', type: 'text' }], type: 'root' } },
  });
  const key = `documents/${created.documentId}/sha.json`;
  objects.set(key, new Uint8Array(Buffer.from(JSON.stringify(body))));
  await serverDB
    .update(documents)
    .set({ bodyBytes: 1, bodyKey: key, editorData: null })
    .where(eq(documents.id, created.documentId));
  return { created, key };
};

beforeEach(async () => {
  objects.clear();
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, userId });
});

describe('AgentDocModel', () => {
  it('reads an agent document whose body is in S3 with that body', async () => {
    const model = new AgentDocModel(serverDB, userId);
    const { created } = await createStoredDocument(model);

    expect((await model.findById(created.id))?.editorData).toEqual(body);
    expect((await model.findByFilename(agentId, 'large.md'))?.editorData).toEqual(body);
    expect((await model.findByDocumentId(agentId, created.documentId))?.editorData).toEqual(body);
  });

  it('leaves documents without a stored body untouched', async () => {
    const model = new AgentDocModel(serverDB, userId);
    const created = await model.create(agentId, 'small.md', 'small', {
      editorData: { root: { children: [], type: 'root' } },
    });

    expect((await model.findById(created.id))?.editorData).toEqual({
      root: { children: [], type: 'root' },
    });
  });

  it('copies the stored body under the copy', async () => {
    const model = new AgentDocModel(serverDB, userId);
    const { created } = await createStoredDocument(model);

    const copied = await model.copy(created.id, 'Large copy');

    const [row] = await serverDB
      .select()
      .from(documents)
      .where(eq(documents.id, copied!.documentId));
    expect(row!.bodyKey).toBe(`documents/${copied!.documentId}/sha.json`);
    expect(objects.has(row!.bodyKey!)).toBe(true);
    expect((await model.findById(copied!.id))?.editorData).toEqual(body);
  });
});
