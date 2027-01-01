// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  chunks,
  fileChunks,
  files,
  messageQueries,
  messageQueryChunks,
  messages,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageRelationQueries } from '../../message/relations';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'message-knowledge-relations-test';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('MessageRelationQueries.queryMessageKnowledgeRelations', () => {
  it('returns query metadata and chunks as independent relations for multiple message ids', async () => {
    await serverDB.insert(messages).values([
      { content: 'query only', id: 'query-only', role: 'user', userId },
      { content: 'chunk only', id: 'chunk-only', role: 'assistant', userId },
      { content: 'query anchor', id: 'query-anchor', role: 'user', userId },
    ]);

    const [queryOnly, chunkQuery] = await serverDB
      .insert(messageQueries)
      .values([
        {
          messageId: 'query-only',
          rewriteQuery: 'rewritten query',
          userId,
          userQuery: 'raw query',
        },
        { messageId: 'query-anchor', userId },
      ])
      .returning();
    const [chunk] = await serverDB
      .insert(chunks)
      .values({ metadata: { startTime: 12.5 }, text: 'retrieved text', userId })
      .returning();
    await serverDB.insert(files).values({
      fileType: 'text/plain',
      id: 'knowledge-file',
      name: 'knowledge.txt',
      size: 14,
      url: 'knowledge.txt',
      userId,
    });
    await serverDB.insert(fileChunks).values({
      chunkId: chunk.id,
      fileId: 'knowledge-file',
      userId,
    });
    await serverDB.insert(messageQueryChunks).values({
      chunkId: chunk.id,
      messageId: 'chunk-only',
      queryId: chunkQuery.id,
      similarity: '0.71234',
      userId,
    });

    const queries = new MessageRelationQueries(serverDB, userId);
    const ids = ['missing', 'chunk-only', 'query-only'];
    const relations = await queries.queryMessageKnowledgeRelations(ids);
    const largePage = await queries.queryMessageKnowledgeRelations([
      ...ids,
      ...Array.from({ length: 33_000 }, (_, index) => `missing-${index}`),
    ]);

    expect(largePage).toEqual(relations);
    expect(relations.messageQueriesList).toEqual([
      {
        id: queryOnly.id,
        messageId: 'query-only',
        rewriteQuery: 'rewritten query',
        userQuery: 'raw query',
      },
    ]);
    expect(relations.chunksList).toEqual([
      {
        fileId: 'knowledge-file',
        filename: 'knowledge.txt',
        fileType: 'text/plain',
        fileUrl: 'knowledge.txt',
        id: chunk.id,
        messageId: 'chunk-only',
        similarity: '0.71234',
        startTime: 12.5,
        text: 'retrieved text',
      },
    ]);
  });
});
