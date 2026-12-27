// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { documents, files, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DocumentModel } from '../document';

const userId = 'document-parent-chain-user';

const serverDB: LobeChatDatabase = await getTestDB();
const documentModel = new DocumentModel(serverDB, userId);

const row = (id: string, extra: Partial<typeof documents.$inferInsert> = {}) => ({
  content: id,
  fileType: 'custom/folder',
  filename: id,
  id,
  source: 'document',
  sourceType: 'api' as const,
  title: id,
  totalCharCount: id.length,
  totalLineCount: 1,
  userId,
  ...extra,
});

/**
 * top > middle > note (backed by note-file) > under-note
 * loop-a <-> loop-b
 */
beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(files).values({
    fileType: 'custom/document',
    id: 'note-file',
    name: 'note',
    size: 1,
    url: 'internal://document/placeholder',
    userId,
  });
  await serverDB.insert(documents).values([row('top'), row('loop-a'), row('loop-b')]);
  await serverDB.insert(documents).values(row('middle', { parentId: 'top' }));
  await serverDB
    .insert(documents)
    .values(row('note', { fileId: 'note-file', fileType: 'custom/document', parentId: 'middle' }));
  await serverDB.insert(documents).values(row('under-note', { parentId: 'note' }));
  await serverDB.update(documents).set({ parentId: 'loop-b' }).where(eq(documents.id, 'loop-a'));
  await serverDB.update(documents).set({ parentId: 'loop-a' }).where(eq(documents.id, 'loop-b'));
});

describe('DocumentModel.isAncestorOf', () => {
  it('finds an ancestor anywhere up the chain, the node itself included', async () => {
    expect(await documentModel.isAncestorOf('top', 'note')).toBe(true);
    expect(await documentModel.isAncestorOf('middle', 'middle')).toBe(true);
  });

  it('does not treat a descendant or a stranger as an ancestor', async () => {
    expect(await documentModel.isAncestorOf('note', 'top')).toBe(false);
    expect(await documentModel.isAncestorOf('loop-a', 'note')).toBe(false);
  });

  it('returns on a stored cycle instead of recursing forever', async () => {
    expect(await documentModel.isAncestorOf('top', 'loop-a')).toBe(false);
    expect(await documentModel.isAncestorOf('loop-b', 'loop-a')).toBe(true);
  });
});

describe('DocumentModel.isFileOnParentChain', () => {
  it('finds the file’s own page on the chain', async () => {
    expect(await documentModel.isFileOnParentChain('note-file', 'note')).toBe(true);
    expect(await documentModel.isFileOnParentChain('note-file', 'under-note')).toBe(true);
  });

  it('is false when the file’s page sits elsewhere', async () => {
    expect(await documentModel.isFileOnParentChain('note-file', 'middle')).toBe(false);
    expect(await documentModel.isFileOnParentChain('note-file', 'loop-a')).toBe(false);
  });
});
