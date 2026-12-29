import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messages, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'message-odd-metadata';
const messageModel = new MessageModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId });
});
afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

// Rows of old imports. The content of a reply must not be lost with them.
it.each(['null', '"text"', '[1]'])('writes over metadata that is %s', async (metadata) => {
  await serverDB.insert(messages).values({ id: 'odd-metadata', role: 'assistant', userId });
  const spoil = () =>
    serverDB
      .update(messages)
      .set({ metadata: sql`${metadata}::jsonb` })
      .where(eq(messages.id, 'odd-metadata'));
  await spoil();
  const { success } = await messageModel.update('odd-metadata', {
    content: 'reply',
    metadata: { finishType: 'stop' },
  });
  expect(success).toBe(true);
  await spoil();
  await messageModel.updateMetadata('odd-metadata', { finishType: 'done' });
  const [row] = await serverDB.select().from(messages).where(eq(messages.id, 'odd-metadata'));
  expect(row).toMatchObject({ content: 'reply', metadata: { finishType: 'done' } });
});
