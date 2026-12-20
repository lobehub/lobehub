import { create, toBinary } from '@bufbuild/protobuf';
import { count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';

import { getTestDatabaseUrl, getTestDB } from '@/database/core/getTestDB';
import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  CommitRequestSchema,
  ModelResultSchema,
  StreamModelRequestSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { finalizeAttempt } from './attempts';
import { sha256 } from './state';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));

const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: ['profile-agent'],
  LOOP_ENABLED_USERS: ['profile-user'],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};

type Wire = { bytesRead: number; bytesWritten: number };
function empty() {
  return { sql: 0, tx: 0, spine: 0, reads: 0, writes: 0, received: 0, sent: 0, ms: 0, calls: 0 };
}

// Isolate a single TCP connection. SQL counts come from Drizzle and bytes
// from the socket itself. No queries, arguments, ids or headers are logged.
async function probe(connectionString: string) {
  const pool = new Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
  let connects = 0;
  pool.on('connect', () => {
    connects++;
  });
  const client = await pool.connect();
  const socket = (client as unknown as { connection: { stream: Wire } }).connection.stream;
  client.release();
  let total = empty();
  const db = drizzle(pool, {
    schema,
    logger: {
      logQuery(text) {
        if (/^\s*(begin|commit|rollback|savepoint|release)\b/i.test(text)) {
          total.tx++;
          return;
        }
        total.sql++;
        if (/with recursive chain/i.test(text)) total.spine++;
        if (/^\s*(insert|update|delete|with "reserved_attempt")/i.test(text)) total.writes++;
        else total.reads++;
      },
    },
  }) as unknown as LobeChatDatabase;
  async function measure<T>(bucket: ReturnType<typeof empty>, fn: () => Promise<T>) {
    total = bucket;
    const { bytesRead, bytesWritten } = socket;
    const started = performance.now();
    try {
      return await fn();
    } finally {
      bucket.calls++;
      bucket.ms += performance.now() - started;
      bucket.received += socket.bytesRead - bytesRead;
      bucket.sent += socket.bytesWritten - bytesWritten;
      total = empty();
      expect(connects).toBe(1);
    }
  }
  return { db, measure, close: () => pool.end() };
}

async function record(
  { db, measure }: Awaited<ReturnType<typeof probe>>,
  steps: number,
  bytes: number,
  repetition: number,
) {
  const { agents, users, agentLoopAdmissions, agentOperations, messages, agentLoopAttempts } =
    schema;
  const userId = 'profile-user',
    agentId = 'profile-agent';
  const store = new TurnStore(db, deployment);
  const phases = {
    admit: empty(),
    acquire: empty(),
    dispatch: empty(),
    finalize: empty(),
    commit: empty(),
  };
  const send = createAdmissionFixture(
    db,
    deployment,
    userId,
    agentId,
    'tpc_profile',
    'msg_profile_user',
    'msg_profile_assistant',
    { systemRole: 'x'.repeat(bytes) },
  );
  await db.insert(users).values({ id: userId });
  try {
    await db.insert(agents).values({ id: agentId, userId });
    const { operationId: turnId, generation } = await measure(phases.admit, () =>
      send({ maxSteps: Math.max(500, steps) }),
    );
    const acquired = await measure(phases.acquire, () =>
      store.acquire(acquireRequest(turnId, BigInt(generation ?? 1))),
    );
    const { plan, provider, model, epoch, historyRev } = acquired;
    if (!plan) throw new Error('missing turn plan');
    const result = create(ModelResultSchema, { finishReason: 'stop', causeId: plan.causeId });
    const usage = create(TokenUsageSchema, { inputTokens: 2n, outputTokens: 3n, totalTokens: 5n });
    for (let runNo = 1; runNo <= steps; runNo++) {
      const attemptId = 'attempt-' + runNo;
      const input = create(StreamModelRequestSchema, {
        turnId,
        epoch,
        plan,
        provider,
        model,
        attemptId,
        messages: acquired.messages,
        runNo,
        planDigest: 'digest-' + runNo,
        requestKey: 'key-' + runNo,
      });
      await measure(phases.dispatch, () => store.dispatch(input));
      await measure(phases.finalize, () => finalizeAttempt(db, input, 'completed', usage));
      result.attemptId = attemptId;
      result.outputText = 'answer-' + runNo;
      result.runs.push(
        create(ModelResultSchema, {
          runs: [
            {
              runNo,
              attemptId,
              provider,
              model,
              response: { id: 'reply-' + runNo, role: 'assistant', content: result.outputText },
            },
          ],
        }).runs[0],
      );
    }
    const commit = create(CommitRequestSchema, {
      turnId,
      epoch,
      historyRev,
      seenSeq: 1n,
      commitId: 'commit',
      digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
      delta: { case: 'result', value: result },
    });
    await measure(phases.commit, () => store.commit(commit));
    const [saved] = await db
      .select({ n: count() })
      .from(messages)
      .where(eq(messages.userId, userId));
    const [attempts] = await db
      .select({ n: count() })
      .from(agentLoopAttempts)
      .where(eq(agentLoopAttempts.turnId, turnId));
    const [op] = await db
      .select({ status: agentOperations.status })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect([saved.n, attempts.n, op.status]).toEqual([steps + 1, steps, 'done']);
    expect(phases.acquire.spine).toBe(1);
    expect(phases.dispatch.spine + phases.finalize.spine + phases.commit.spine).toBe(0);
    expect(phases.dispatch.received).toBeGreaterThan(0);
    console.info(
      'TURN_PROFILE',
      JSON.stringify({
        steps,
        bytes,
        repetition,
        planBytes: toBinary(PlanSchema, plan).length,
        phases,
      }),
    );
  } finally {
    await db.delete(agentLoopAdmissions).where(eq(agentLoopAdmissions.userId, userId));
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  }
}

// The normal test suite never runs a load matrix. Run on a disposable local
// PostgreSQL test database, not a shared database or the app connection.
it.skipIf(process.env.LOOP_TURN_PROFILE !== '1' || process.env.TEST_SERVER_DB !== '1')(
  'measures the SQL and wire cost of completed turns',
  async () => {
    const url = await getTestDatabaseUrl();
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname))
      throw new Error('Use local PostgreSQL');
    await getTestDB();
    const fixture = await probe(url);
    try {
      const repeats = Number(process.env.LOOP_PROFILE_REPEATS ?? 1);
      if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 10)
        throw new Error('Expected 1 through 10 repetitions');
      for (let repetition = 1; repetition <= repeats; repetition++)
        for (const steps of [1, 3, 20, 50, 200, 300, 400, 500, 816])
          for (const bytes of repetition % 2 ? [4096, 131072] : [131072, 4096])
            await record(fixture, steps, bytes, repetition);
    } finally {
      await fixture.close();
    }
  },
  1200000,
);
