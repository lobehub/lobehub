// @vitest-environment node
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TaskModel } from '../task';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'task-list-cursor-test-user-id';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('TaskModel.list keyset cursor', () => {
  // A cursor's `at` round-trips through a JS `Date`, which keeps only
  // milliseconds, while the column holds Postgres microseconds. A page
  // boundary inside one millisecond must not make the next page skip the
  // rows left in it.
  it('should page through tasks stamped within one millisecond', async () => {
    const model = new TaskModel(serverDB, userId);
    const created = [];
    for (let i = 0; i < 5; i += 1) {
      created.push(await model.create({ instruction: `Sub-millisecond task ${i}` }));
    }
    const ids = created.map((t) => t.id);
    const micros = ['123100', '123200', '123300', '123400', '123500'];
    for (const [index, fraction] of micros.entries()) {
      await serverDB.execute(
        sql`update tasks set created_at = ${`2026-03-01T00:00:00.${fraction}Z`}, updated_at = ${`2026-03-01T00:00:00.${fraction}Z`} where id = ${ids[index]}`,
      );
    }

    for (const orderBy of ['createdAt', 'updatedAt'] as const) {
      const firstPage = (await model.list({ limit: 2, orderBy })).tasks;
      expect(firstPage.map((t) => t.id)).toEqual([ids[4], ids[3]]);

      const secondPage = (
        await model.list({
          after: { at: firstPage[1][orderBy], seq: firstPage[1].seq },
          limit: 2,
          orderBy,
        })
      ).tasks;
      expect(secondPage.map((t) => t.id)).toEqual([ids[2], ids[1]]);

      const thirdPage = (
        await model.list({
          after: { at: secondPage[1][orderBy], seq: secondPage[1].seq },
          limit: 2,
          orderBy,
        })
      ).tasks;
      expect(thirdPage.map((t) => t.id)).toEqual([ids[0]]);
    }
  });
});
