// @vitest-environment node
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';
import fixture from './bothLanguages/stats.json';

/**
 * The API service in Go answers the same calls. `go/pkg/api/stats/stats_test.go` reads the same
 * file, so a rule that changes here needs the same change there.
 */
let db: LobeChatDatabase;

type Row = Record<string, unknown>;

const insert = async (table: string, { repeat = 1, ...row }: Row) => {
  const columns = sql.join(
    Object.keys(row).map((it) => sql.identifier(it)),
    sql`, `,
  );
  for (let i = 0; i < Number(repeat); i++) {
    const value = JSON.stringify(Number(repeat) > 1 ? { ...row, id: `${row.id}-${i}` } : row);
    await db.execute(
      sql`INSERT INTO ${sql.identifier(table)} (${columns}) SELECT ${columns} FROM json_populate_record(NULL::${sql.identifier(table)}, ${value}::json)`,
    );
  }
};

const clear = () =>
  db.execute(sql`DELETE FROM users WHERE id IN ${fixture.rows.users.map((it) => it.id)}`);

/** Only the days with something: the others are all the same. */
const busy = (days: { count: number; date: string; level: number }[]) =>
  Object.fromEntries(
    days
      .filter((it) => it.count || it.level)
      .map(({ count, date, level }) => [date, { count, level }]),
  );

beforeAll(async () => {
  db = await getTestDB();
  await clear();
  for (const [table, rows] of Object.entries(fixture.rows))
    for (const row of rows) await insert(table, row);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await clear();
});

describe('the usage page in both languages', () => {
  it.each(fixture.cases)('$name', async (it) => {
    vi.useFakeTimers({ now: new Date(it.now), toFake: ['Date'] });
    const model = new MessageModel(db, it.user, it.workspace);

    expect(await model.rankModels()).toEqual(it.models);

    for (const [days, expected] of [
      [await model.getHeatmaps(), it.messages],
      [await model.getTokenHeatmaps(), it.tokens],
    ] as const) {
      expect(busy(days)).toEqual(expected);
      expect([days[0].date, days.at(-1)!.date, days.length]).toEqual([
        it.first,
        it.last,
        it.length,
      ]);
    }
  });
});
