// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { files, messages, messagesFiles, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'message-image-thumbhash-test';
const messageModel = new MessageModel(serverDB, userId);
const postProcessUrl = async (path: string | null) => `https://cdn.example.com/${path}`;
const thumbhash = '1QcSHQRnh493V4dIh4eXh1h4kJUI';

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(messages).values({
    content: 'two photos',
    id: 'th-message',
    role: 'user',
    userId,
  });
  await serverDB.insert(files).values([
    {
      fileType: 'image/png',
      id: 'th-photo',
      metadata: { height: 600, ratio: 4 / 3, thumbhash, width: 800 },
      name: 'photo.png',
      size: 100,
      url: 'photo',
      userId,
    },
    // Uploaded before ThumbHash was recorded
    { fileType: 'image/png', id: 'th-legacy', name: 'old.png', size: 100, url: 'old', userId },
  ]);
  await serverDB.insert(messagesFiles).values([
    { fileId: 'th-photo', messageId: 'th-message', userId },
    { fileId: 'th-legacy', messageId: 'th-message', userId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('MessageModel image ThumbHash', () => {
  it.each([
    ['query', () => messageModel.query({}, { postProcessUrl })],
    ['queryByIds', () => messageModel.queryByIds(['th-message'], { postProcessUrl })],
  ])('%s carries the upload ThumbHash onto imageList', async (_, run) => {
    const [message] = await run();
    const byId = new Map(message.imageList?.map((image) => [image.id, image]));

    expect(byId.get('th-photo')).toMatchObject({ height: 600, thumbhash, width: 800 });
    expect(byId.get('th-legacy')).not.toHaveProperty('thumbhash');
  });
});
