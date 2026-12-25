// The agent runtime re-reads the topic at every step. A window that slides by
// whole rounds changes the oldest message the model sees every few steps, which
// throws away the provider's prompt cache for the entire history.
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messages, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';
import { seedCursorRounds } from './cursorQueryTestUtils';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'stable-head-query-test';
const messageModel = new MessageModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.transaction(async (trx) => {
    await trx.delete(users).where(eq(users.id, userId));
    await trx.insert(users).values([{ id: userId }]);
  });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('MessageModel.query with stableHeadChunkSize', () => {
  it('keeps the oldest loaded message fixed while an over-limit topic grows step by step', async () => {
    const topicId = 't-stable-head';
    // 6 rounds of (user + 2 assistant steps) = 18 rows, more than pageSize.
    const { lastId } = await seedCursorRounds(serverDB, userId, topicId, 6, 2);

    const window = { pageSize: 12, stableHeadChunkSize: 6, topicId };
    const heads: string[] = [];
    let parentId = lastId;
    for (let step = 1; step <= 6; step += 1) {
      // Each agent step appends one more row to the running round.
      const id = `${topicId}-step${step}`;
      await serverDB.insert(messages).values({
        content: `step ${step}`,
        createdAt: new Date(2023, 0, 1, 1, step),
        id,
        parentId,
        role: 'assistant',
        topicId,
        userId,
      });
      parentId = id;

      const page = await messageModel.query(window);
      expect(page.length).toBeLessThanOrEqual(window.pageSize);
      expect(page[0].role).toBe('user');
      expect(page.at(-1)!.id).toBe(id);
      heads.push(page[0].id);
    }

    expect(new Set(heads)).toEqual(new Set([`${topicId}-u5`]));
  });

  it('moves the head forward by whole chunks once the topic outgrows the window', async () => {
    const topicId = 't-stable-head-advance';
    await seedCursorRounds(serverDB, userId, topicId, 9, 2); // 27 rows

    // 27 rows, limit 12, chunk 6: drop ceil(15/6)*6 = 18 rows → rows 19..27,
    // round 7 (u7 is row 19) onwards.
    const page = await messageModel.query({ pageSize: 12, stableHeadChunkSize: 6, topicId });

    expect(page.map((message) => message.id)).toEqual([
      `${topicId}-u7`,
      `${topicId}-a7-1`,
      `${topicId}-a7-2`,
      `${topicId}-u8`,
      `${topicId}-a8-1`,
      `${topicId}-a8-2`,
      `${topicId}-u9`,
      `${topicId}-a9-1`,
      `${topicId}-a9-2`,
    ]);
  });

  it('returns the whole topic when it fits in the window', async () => {
    const topicId = 't-stable-head-short';
    const { ids } = await seedCursorRounds(serverDB, userId, topicId, 3, 2); // 9 rows

    const page = await messageModel.query({ pageSize: 12, stableHeadChunkSize: 6, topicId });

    expect(page.map((message) => message.id)).toEqual(ids);
  });

  it('rejects a chunk size that is not smaller than the page size', async () => {
    const topicId = 't-stable-head-invalid';
    await seedCursorRounds(serverDB, userId, topicId, 1, 2);

    // A chunk equal to (or larger than) the page would never drop a row, so the
    // window could not stay stable — the caller is misconfigured, not the topic.
    await expect(
      messageModel.query({ pageSize: 6, stableHeadChunkSize: 6, topicId }),
    ).rejects.toThrow(RangeError);
  });
});
