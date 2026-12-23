import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  files,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { readLaunch, readTurnHistory } from './planProjection';
import { PlanChanged } from './sources';
import { withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-history-once-user';
const agentId = 'loop-history-once-agent';
const topicId = 'tpc_loop_history_once';
const userMessageId = 'msg_loop_once_user';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  userMessageId,
  'msg_loop_once_reply',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
const stringify = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? String(value) : value;
const options = { appContext: { topicId }, parentMessageId: 'msg_old_answer' };

type Query = (statement: string, ...rest: unknown[]) => unknown;
type Run = (tx: { query: Query }) => unknown;

// The counter wraps the PGlite client.
const itOnPGlite = it.skipIf(process.env.TEST_SERVER_DB === '1');

/** Count every statement that selects message bodies, in or out of a transaction. */
function countReads() {
  let reads = 0;
  const note = (statement: string) => {
    if (/^\s*(?:select|with)[\s\S]*"messages"\."content"/i.test(statement)) reads++;
  };
  const client = (
    db as unknown as { $client: { query: Query; transaction: (run: Run) => unknown } }
  ).$client;
  const { query, transaction } = client;
  vi.spyOn(client, 'query').mockImplementation((statement, ...rest) => {
    note(statement);
    return query.call(client, statement, ...rest);
  });
  vi.spyOn(client, 'transaction').mockImplementation((run) =>
    transaction.call(client, (tx) =>
      run(
        new Proxy(tx, {
          get(target, key) {
            const value = Reflect.get(target, key);
            if (typeof value !== 'function') return value;
            return (...args: unknown[]) => {
              if (key === 'query') note(String(args[0]));
              return value.apply(target, args);
            };
          },
        }),
      ),
    ),
  );
  return () => reads;
}

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' }, systemRole: 'role' });
  await db.insert(topics).values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, userId });
  const base = { agentId, topicId, userId };
  await db.insert(messages).values([
    { ...base, content: 'old question', createdAt: new Date(1), id: 'msg_old_user', role: 'user' },
    {
      ...base,
      content: 'old answer',
      createdAt: new Date(2),
      id: 'msg_old_answer',
      parentId: 'msg_old_user',
      role: 'assistant',
    },
  ]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const sync = (turnId: string, acquired: Awaited<ReturnType<typeof store.acquire>>, epoch = 1n) =>
  store.sync(
    create(SyncRequestSchema, {
      epoch,
      historyRev: acquired.historyRev,
      lastApplied: 1n,
      turnId,
      versions: acquired.plan?.versions,
      workerId: 'worker',
    }),
  );

itOnPGlite('reads the conversation once, whatever claims, checks or edits follow', async () => {
  const { operationId: turnId } = await send(options);
  const reads = countReads();
  const first = await store.acquire(acquireRequest(turnId));
  const texts = first.messages.map((item) => item.content);
  expect(texts).toContain('old question');
  expect(texts).toContain('old answer');

  // An edit made while the turn runs belongs to the next turn.
  await db
    .update(messages)
    .set({ content: 'edited', updatedAt: new Date() })
    .where(eq(messages.id, 'msg_old_user'));
  expect((await store.acquire(acquireRequest(turnId))).messages).toEqual(first.messages);
  expect((await sync(turnId, first)).revoked).toBe(false);
  // Another worker takes over.
  const second = await store.acquire(acquireRequest(turnId, 1n, 2n));
  expect(second.messages).toEqual(first.messages);
  expect((await sync(turnId, second, 2n)).revoked).toBe(false);
  expect(reads()).toBe(0);
});

it('stops once the message it answers is deleted', async () => {
  const { turnId, acquired, request } = await fixture(false, options);
  await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, userMessageId));
  await expect(store.dispatch(request)).rejects.toMatchObject({ code: Code.PermissionDenied });
  expect((await sync(turnId, acquired)).revoked).toBe(true);
});

it('withholds what an earlier turn read once its document is gone', async () => {
  const base = { agentId, topicId, userId };
  const fileId = 'file_loop_once';
  const call = {
    apiName: 'readKnowledge',
    arguments: JSON.stringify({ fileIds: [fileId] }),
    id: 'call_read',
    identifier: 'lobe-knowledge-base',
    type: 'builtin',
  };
  await db
    .insert(files)
    .values({ fileType: 'text/plain', id: fileId, name: 'a.txt', size: 1, url: 'a.txt', userId });
  await db.insert(messages).values([
    {
      ...base,
      content: '',
      createdAt: new Date(3),
      id: 'msg_old_call',
      parentId: 'msg_old_answer',
      role: 'assistant',
      tools: [call],
    },
    {
      ...base,
      content: 'body of the file',
      createdAt: new Date(4),
      id: 'msg_old_result',
      parentId: 'msg_old_call',
      role: 'tool',
    },
  ]);
  await db.insert(messagePlugins).values({
    apiName: call.apiName,
    arguments: call.arguments,
    id: 'msg_old_result',
    identifier: call.identifier,
    state: { files: [{ fileId }] },
    toolCallId: call.id,
    userId,
  });
  const { turnId, acquired, request } = await fixture(false, {
    ...options,
    parentMessageId: 'msg_old_result',
  });
  expect(JSON.stringify(acquired.messages, stringify)).toContain('body of the file');
  await db.delete(files).where(eq(files.id, fileId));
  await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
  const next = await sync(turnId, acquired);
  expect(next.revoked).toBe(false);
  expect(next.plan?.versions?.policy).not.toBe(acquired.plan?.versions?.policy);
  const history = await readTurnHistory(db, turnId);
  const texts = JSON.stringify(history?.messages, stringify);
  expect(texts).toContain('old question');
  expect(texts).not.toContain('body of the file');
  await store.dispatch({ ...request, plan: next.plan });
});

itOnPGlite(
  'reads the history of a turn without one at its first claim, and only then',
  async () => {
    const { operationId: turnId } = await send(options);
    // A turn the engine starts by itself, for example after a late approval.
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const { records } = await import('./execution');
      const store = records(turn.db, turnId);
      const { data, version } = (await store.get<Record<string, unknown>>('launch', 'plan'))!;
      const { history: _history, ...launch } = data;
      await store.write('launch', 'plan', launch, version);
    });
    const reads = countReads();
    const first = await store.acquire(acquireRequest(turnId));
    const once = reads();
    expect(once).toBeGreaterThan(0);
    expect((await readLaunch(db, turnId)).history).toBeTruthy();
    expect((await store.acquire(acquireRequest(turnId, 1n, 2n))).messages).toEqual(first.messages);
    expect(reads()).toBe(once);
  },
);
