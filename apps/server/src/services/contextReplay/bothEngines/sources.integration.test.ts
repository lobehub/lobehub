// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';
import { answerUnkept } from '@/server/services/goAgentRuntime/host/internalCalls';

import { type Asker, buildSources } from './sources.testHelper';

/**
 * What a run may still read, as LobeHub Server answers the engine in Go. The engine can find it out by
 * itself, and its test reads the same file: `go/internal/agentruntime/store/sources_test.go`.
 *
 * `UPDATE_ENGINE_CASES=1` writes the answers of LobeHub Server into the file. Do that only
 * together with the same change in Go, whose test fails otherwise.
 */
const FILE = path.join(
  __dirname,
  '../../../modules/AgentRuntime/__tests__/bothEngines/access/sources.json.gz',
);

const { askers, left, named, sources, tables } = buildSources();
let db: LobeChatDatabase;

const empty = async () => {
  for (const { rows, table } of [...tables].reverse())
    if (rows.length > 0 && table !== 'resource_permissions')
      await db.execute(sql`DELETE FROM ${sql.identifier(table)}`);
};

beforeAll(async () => {
  db = await getTestDB();
  await empty();
  for (const { columns, rows, table } of tables) {
    const names = sql.join(
      columns.map((column) => sql.identifier(column)),
      sql`, `,
    );
    const records = rows.map((row) => Object.fromEntries(columns.map((c, at) => [c, row[at]])));
    await db.execute(
      sql`INSERT INTO ${sql.identifier(table)} (${names}) SELECT ${names}
        FROM jsonb_populate_recordset(NULL::${sql.identifier(table)}, ${JSON.stringify(records)}::jsonb)`,
    );
  }
}, 60_000);
afterAll(empty);

const ask = async (asker: Asker, apiName: string, ids: string[]) => {
  const operation = { ...asker, appContext: null, id: 'op', topicId: null };
  const result = await answerUnkept(
    { db, deployment: {} as never },
    {
      operation: operation as never,
      request: { apiName, argumentsJson: JSON.stringify({ ids }), toolCallId: '' },
      run: {} as never,
      step: {} as never,
    },
  );
  return (result as unknown as { state: Record<string, any> }).state;
};

const answer = async (asker: Asker) => {
  const { held } = await ask(asker, 'find_held_documents', named);
  const { revoked } = await ask(asker, 'check_context_sources', sources);
  const lost = new Set<string>(revoked);
  // In the order of the question, with what it names twice.
  expect(revoked).toEqual(sources.filter((source) => lost.has(source)));
  return {
    ...asker,
    held: Object.fromEntries(
      Object.entries(held as Record<string, string[]>)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([id, bindings]) => [id, bindings.sort()]),
    ),
    readable: [...new Set(sources)].filter((source) => !lost.has(source)),
  };
};

it('answers as the engine in Go does', { timeout: 120_000 }, async () => {
  const answers = [];
  for (const asker of askers) answers.push(await answer(asker));
  const { deleted } = await ask(askers[0], 'find_deleted_sources', sources);

  // Of every kind that the engine judges, some can be read and some cannot.
  const judged = sources.filter((source) => !left.includes(source));
  const kindOf = (source: string) => /^(?:memory:[^:]*|[^:]*)/.exec(source)![0];
  const kinds = new Set(judged.map(kindOf));
  for (const kind of kinds) {
    const all = judged.filter((source) => kindOf(source) === kind).length;
    for (const { name, readable } of answers.filter(({ userId }) => userId === 'me')) {
      const some = readable.filter((source) => kindOf(source) === kind).length;
      if (kind === 'skill' || kind === 'tool') continue;
      expect(some, `${name} reads no ${kind}`).toBeGreaterThan(0);
      expect(some, `${name} reads every ${kind}`).toBeLessThan(all);
    }
  }
  // Roles and levels matter, or the cases do not show it.
  const different = new Set(answers.map(({ readable }) => JSON.stringify(readable)));
  expect(different.size).toBe(answers.length);

  const cases = { answers, deleted, left, named, sources, tables };
  if (process.env.UPDATE_ENGINE_CASES)
    writeFileSync(FILE, gzipSync(JSON.stringify(cases), { level: 9 }));
  expect(JSON.parse(gunzipSync(readFileSync(FILE)).toString())).toEqual(cases);
});
