// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';
import { answerUnkept } from '@/server/services/goAgentRuntime/host/internalCalls';

import { type Asker, buildSources } from './sources.testHelper';
import { clearTables, fillTables } from './tables.testHelper';

/**
 * What a run may still read, as LobeHub Server answers the engine in Go. The engine can find it out by
 * itself, and its test reads the same file: `go/internal/agentruntime/store/sources_test.go`.
 *
 * `UPDATE_ENGINE_CASES=1` writes the answers of LobeHub Server into the file. Do that only
 * together with the same change in Go, whose test fails otherwise.
 *
 * Recording asks everybody about every source, one query each. Without it each person is asked about
 * one source in seven, another one than the next person: all of them take minutes in CI.
 */
const FILE = path.join(
  __dirname,
  '../../../modules/AgentRuntime/__tests__/bothEngines/access/sources.json.gz',
);

const recording = !!process.env.UPDATE_ENGINE_CASES;
const PARTS = 7;

const { askers, named, sources, tables } = buildSources();
let db: LobeChatDatabase;

beforeAll(async () => {
  db = await getTestDB();
  await clearTables(db, tables);
  await fillTables(db, tables);
}, 60_000);
afterAll(() => clearTables(db, tables));

const ask = async (asker: Asker, apiName: string, ids: string[]) => {
  const { shareVisitor, topicId = null, ...rest } = asker;
  const operation = { ...rest, appContext: null, id: 'op', topicId };
  const result = await answerUnkept(
    { db, deployment: {} as never },
    {
      operation: operation as never,
      request: { apiName, argumentsJson: JSON.stringify({ ids }), toolCallId: '' },
      run: { principal: { actor: { shareVisitor } } } as never,
      step: {} as never,
    },
  );
  return (result as unknown as { state: Record<string, any> }).state;
};

const answer = async (asker: Asker, asked: string[]) => {
  const { held } = await ask(asker, 'find_held_documents', named);
  const { revoked } = await ask(asker, 'check_context_sources', asked);
  const lost = new Set<string>(revoked);
  // In the order of the question, with what it names twice.
  expect(revoked).toEqual(asked.filter((source) => lost.has(source)));
  return {
    ...asker,
    held: Object.fromEntries(
      Object.entries(held as Record<string, string[]>)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([id, bindings]) => [id, bindings.sort()]),
    ),
    readable: [...new Set(asked)].filter((source) => !lost.has(source)),
  };
};

it('answers as the engine in Go does', { timeout: 120_000 }, async () => {
  const { deleted } = await ask(askers[0], 'find_deleted_sources', sources);
  let cases = {
    answers: [] as Awaited<ReturnType<typeof answer>>[],
    deleted,
    named,
    sources,
    tables,
  };
  if (recording) {
    for (const asker of askers) cases.answers.push(await answer(asker, sources));
    writeFileSync(FILE, gzipSync(JSON.stringify(cases), { level: 9 }));
  } else {
    const recorded: typeof cases = JSON.parse(gunzipSync(readFileSync(FILE)).toString());
    expect({ ...recorded, answers: [] }).toEqual(cases);
    expect(recorded.answers).toHaveLength(askers.length);
    for (const [at, asker] of askers.entries()) {
      const asked = sources.filter((_, index) => index % PARTS === at % PARTS);
      const { readable, ...rest } = recorded.answers[at];
      const open = new Set(readable);
      expect(await answer(asker, asked)).toEqual({
        ...rest,
        readable: [...new Set(asked)].filter((source) => open.has(source)),
      });
    }
    cases = recorded;
  }
  const { answers } = cases;

  // Of every kind that the engine judges, some can be read and some cannot.
  const kindOf = (source: string) => /^(?:memory:[^:]*|[^:]*)(?=:)/.exec(source)?.[0];
  const kinds = [
    ...['document', 'document-read', 'file', 'goal', 'knowledgeBase', 'memory-persona', 'project'],
    ...['task', 'topic', 'unverified-memory'],
    ...['activities', 'contexts', 'identities', 'preferences'].map((type) => `memory:${type}`),
  ];
  const reading = answers.filter(
    ({ agentId, shareVisitor, topicId, userId, workspaceId = 'team' }) =>
      userId === 'me' &&
      agentId === 'agt' &&
      ['', 'other', 'team'].includes(workspaceId) &&
      (!shareVisitor ||
        (shareVisitor.allowReadMemory && shareVisitor.agentId === 'agt' && topicId === 't')),
  );
  for (const kind of kinds) {
    const all = sources.filter((source) => kindOf(source) === kind).length;
    for (const { name, readable } of reading) {
      const some = readable.filter((source) => kindOf(source) === kind).length;
      expect(some, `${name} reads no ${kind}`).toBeGreaterThan(0);
      expect(some, `${name} reads every ${kind}`).toBeLessThan(all);
    }
  }
  // Roles and levels matter, or the cases do not show it.
  const different = new Map<string, string[]>();
  for (const { held, name, readable } of answers) {
    const key = JSON.stringify([readable, held]);
    different.set(key, [...(different.get(key) ?? []), name]);
  }
  expect([...different.values()].filter((names) => names.length > 1)).toEqual([
    ['in the personal space', 'with an empty workspace', 'with a blank workspace'],
  ]);
});
