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

  it('stores an S3-backed body as key and size with no inline editor data', async () => {
    const result = await documentModel.create({
      bodyBytes: 600 * 1024,
      bodyKey: 'documents/docs_large/abc123.json',
      content: '# Large page',
      editorData: null,
      fileType: 'custom/document',
      source: 'page',
      sourceType: 'api',
      totalCharCount: 12,
      totalLineCount: 1,
    });

    const stored = await documentModel.findById(result.id);
    expect(stored).toMatchObject({
      bodyBytes: 600 * 1024,
      bodyKey: 'documents/docs_large/abc123.json',
      content: '# Large page',
      editorData: null,
    });
  });

  it('leaves the body key and size empty for inline bodies', async () => {
    const result = await documentModel.create({
      content: 'small',
      editorData: { root: { children: [] } },
      fileType: 'custom/document',
      source: 'page',
      sourceType: 'api',
      totalCharCount: 5,
      totalLineCount: 1,
    });

    expect(await documentModel.findById(result.id)).toMatchObject({
      bodyBytes: null,
      bodyKey: null,
    });
  });
});
