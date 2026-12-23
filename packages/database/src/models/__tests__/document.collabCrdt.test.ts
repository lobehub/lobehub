// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { documents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DocumentModel } from '../document';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'document-collab-crdt-user';

const insertPage = (metadata: Record<string, unknown> | null) =>
  serverDB.insert(documents).values({
    content: 'body',
    fileType: 'custom/document',
    id: 'docs_collab_crdt',
    metadata,
    source: 'page',
    sourceType: 'api',
    title: 'Page',
    totalCharCount: 4,
    totalLineCount: 1,
    userId,
  });

const readRow = async () => {
  const [row] = await serverDB.select().from(documents).where(eq(documents.id, 'docs_collab_crdt'));
  return row!;
};

const model = () => new DocumentModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(documents);
  await serverDB.delete(users);
});

describe('DocumentModel collaboration format', () => {
  it('records the format beside the metadata already stored, without moving the version', async () => {
    await insertPage({ emoji: '📄' });
    const before = await readRow();

    await model().setCollabCrdt('docs_collab_crdt', 'loro');

    const row = await readRow();
    expect(row.metadata).toEqual({ collabCrdt: 'loro', emoji: '📄' });
    expect(row.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it('records the format on a page without metadata', async () => {
    await insertPage(null);

    await model().setCollabCrdt('docs_collab_crdt', 'loro');

    expect((await readRow()).metadata).toEqual({ collabCrdt: 'loro' });
  });

  it('keeps the recorded format when a save sends metadata read before the move', async () => {
    await insertPage({ collabCrdt: 'loro', emoji: '📄' });

    await model().update('docs_collab_crdt', { metadata: { emoji: '🚀' } });

    expect((await readRow()).metadata).toEqual({ collabCrdt: 'loro', emoji: '🚀' });
  });

  it('ignores a format a caller sends with the metadata', async () => {
    await insertPage({ emoji: '📄' });

    await model().update('docs_collab_crdt', { metadata: { collabCrdt: 'loro', emoji: '🚀' } });
    expect((await readRow()).metadata).toEqual({ emoji: '🚀' });

    await model().setCollabCrdt('docs_collab_crdt', 'loro');
    await model().update('docs_collab_crdt', { metadata: { collabCrdt: 'yjs' } });
    expect((await readRow()).metadata).toEqual({ collabCrdt: 'loro' });
  });

  it('keeps the format when a save clears the metadata', async () => {
    await insertPage({ collabCrdt: 'loro', emoji: '📄' });

    await model().update('docs_collab_crdt', { metadata: null as any });

    expect((await readRow()).metadata).toEqual({ collabCrdt: 'loro' });
  });
});
