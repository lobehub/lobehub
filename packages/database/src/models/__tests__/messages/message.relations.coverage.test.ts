// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { files, messages, messagesFiles, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const creatorId = 'message-relations-coverage-creator';
const visitorId = 'message-relations-coverage-visitor';
const topicId = 'message-relations-coverage-topic';
const emptyTopicId = 'message-relations-coverage-empty-topic';

const messageModel = new MessageModel(serverDB, creatorId);

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: creatorId }, { id: visitorId }]);
  await serverDB.insert(topics).values([
    { id: topicId, title: 'relations coverage', userId: creatorId },
    { id: emptyTopicId, title: 'relations coverage empty', userId: creatorId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, creatorId));
  await serverDB.delete(users).where(eq(users.id, visitorId));
});

describe('MessageModel relation coverage', () => {
  it('returns no chunk relations for an empty message list', async () => {
    const result = await messageModel.query({ topicId: emptyTopicId });

    expect(result).toEqual([]);
  });

  it('gives an anchor message with no Works an explicit empty list', async () => {
    await serverDB.insert(messages).values({
      content: 'done',
      id: 'relations-coverage-anchor',
      metadata: { work: { rootOperationId: 'op-relations-coverage-missing' } },
      role: 'assistant',
      topicId,
      userId: creatorId,
    });

    const result = await messageModel.query({ topicId });

    expect(result.find((item) => item.id === 'relations-coverage-anchor')?.works).toEqual([]);
  });

  it("resolves a visitor attachment through the visitor's own file scope", async () => {
    await serverDB.insert(messages).values({
      content: 'see attached',
      id: 'relations-coverage-msg',
      role: 'user',
      topicId,
      userId: creatorId,
    });
    await serverDB.insert(files).values([
      {
        fileType: 'text/plain',
        id: 'relations-coverage-visitor-file',
        name: 'visitor.txt',
        size: 1,
        url: 'k-visitor',
        userId: visitorId,
      },
      {
        fileType: 'text/plain',
        id: 'relations-coverage-creator-file',
        name: 'creator.txt',
        size: 2,
        url: 'k-creator',
        userId: creatorId,
      },
    ]);
    await serverDB.insert(messagesFiles).values([
      {
        fileId: 'relations-coverage-visitor-file',
        messageId: 'relations-coverage-msg',
        userId: creatorId,
      },
      {
        fileId: 'relations-coverage-creator-file',
        messageId: 'relations-coverage-msg',
        userId: creatorId,
      },
    ]);

    const [message] = await messageModel.query(
      { topicId },
      { allowShareVisitor: true, attachmentOwner: { userId: visitorId } },
    );

    const fileList = message.fileList ?? [];

    const visitorFile = fileList.find((file) => file.id === 'relations-coverage-visitor-file');
    const creatorFile = fileList.find((file) => file.id === 'relations-coverage-creator-file');

    expect(visitorFile).toMatchObject({ name: 'visitor.txt' });
    expect(visitorFile?.inaccessible).toBeUndefined();
    expect(creatorFile).toMatchObject({ inaccessible: true });
  });
});
