// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { documents, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DocumentModel } from '../document';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'document-create-test-user-id';
const documentModel = new DocumentModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(documents);
  await serverDB.delete(users);
});

describe('DocumentModel.create', () => {
  it('returns the row exactly as it is stored', async () => {
    const result = await documentModel.create({
      content: 'body',
      editorData: { root: { children: [{ text: 'body' }] } },
      fileType: 'article',
      source: 'https://example.com/stored',
      sourceType: 'web',
      totalCharCount: 4,
      totalLineCount: 1,
    });

    expect(result).toEqual(await documentModel.findById(result.id));
  });
});
