// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import type { LobeChatDatabase } from '@/database/type';
import { answerUnkept } from '@/server/services/goAgentRuntime/host/internalCalls';

import { clearTables, fillTables } from './tables.testHelper';
import { buildUnused, type UnusedCase, unusedTables } from './unused.testHelper';

/**
 * Which documents of a long snapshot no request can have shown, as LobeHub Server tells the engine in
 * Go. Like `sources.integration.test.ts`, which says how to record.
 */
const FILE = path.join(
  __dirname,
  '../../../modules/AgentRuntime/__tests__/bothEngines/access/unusedSources.json.gz',
);

const held = vi.hoisted(() => ({ snapshots: {} as Record<string, unknown> }));
vi.mock('@/server/services/goAgentRuntime/turn/client', () => ({
  turnClient: () => ({
    getView: async ({ snapshotIds }: { snapshotIds: string[] }) => ({
      remainingSnapshotIds: [],
      snapshots: snapshotIds
        .filter((id) => held.snapshots[id])
        .map((id) => ({
          assistantMessageId: id,
          snapshotJson: JSON.stringify(held.snapshots[id]),
        })),
    }),
  }),
}));

const { cases, tables: rows } = buildUnused();
const tables = unusedTables(rows);
let db: LobeChatDatabase;

beforeAll(async () => {
  db = await getTestDB();
  await clearTables(db, tables);
  await fillTables(db, tables);
}, 60_000);
afterAll(() => clearTables(db, tables));

const answer = async ({ name: _, shareVisitor, snapshots, ...person }: UnusedCase) => {
  held.snapshots = snapshots;
  const result = await answerUnkept(
    { db, deployment: {} as never },
    {
      operation: { ...person, appContext: null, id: 'op', topicId: 't' } as never,
      request: {
        apiName: 'find_unused_document_sources',
        argumentsJson: JSON.stringify({ ids: [...Object.keys(snapshots), 'without-one'] }),
        toolCallId: '',
      },
      run: { principal: { actor: { shareVisitor } } } as never,
      step: {} as never,
    },
  );
  const { unused } = (result as unknown as { state: { unused?: string[] } }).state;
  // Absent when that cannot be told.
  return unused ? unused.sort() : null;
};

it('finds the documents that the engine in Go finds', { timeout: 60_000 }, async () => {
  const answers = [];
  for (const one of cases) answers.push({ ...one, unused: await answer(one) });

  // All three answers occur, and each kind of document makes a difference somewhere.
  const amounts = answers.map(({ unused }) => unused && unused.length > 0);
  expect(new Set(amounts)).toEqual(new Set([null, false, true]));

  const recorded = { cases: answers, tables };
  if (process.env.UPDATE_ENGINE_CASES)
    writeFileSync(FILE, gzipSync(JSON.stringify(recorded), { level: 9 }));
  expect(JSON.parse(gunzipSync(readFileSync(FILE)).toString())).toEqual(
    JSON.parse(JSON.stringify(recorded)),
  );
});
