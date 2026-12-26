// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, users } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { McpInvocationModel } from '../mcpInvocation';

const db: LobeChatDatabase = await getTestDB();

const userId = 'mcp-claim-race-cov-a';

const readOperation = async (id: string) =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0];

/** An expired renderer-owned MCP client step: a client-recovery candidate at `now`. */
const seedClientStep = async (id: string, now: number) => {
  await db.insert(agentOperations).values({
    id,
    metadata: { clientMcpStep: { deadline: now - 61_000, leaseUntil: 0 } },
    status: 'waiting_for_client',
    userId,
  });
};

/**
 * Wait until another backend is blocked on a lock held by `holderPid`. Polled from a separate
 * connection: inside the holder's transaction `pg_stat_activity` would stay a cached snapshot.
 */
const waitUntilBlockedBy = async (holderPid: number) => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { rows } = await db.execute<{ waiting: number }>(
      sql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${holderPid} = ANY(pg_blocking_pids(pid))`,
    );
    if (Number(rows[0]?.waiting) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('recovery worker never blocked on the operation row lock');
};

/**
 * Run a recovery worker whose candidate query sees the committed (claimable) operation, while
 * a concurrent transaction changes that operation and commits only once the worker is waiting
 * for the row lock. This is the race the locked re-check inside `recoveryWork` guards against.
 */
const raceRecoveryWorker = async (
  operationId: string,
  now: number,
  concurrentChange: (tx: Transaction) => Promise<unknown>,
) => {
  let worker!: ReturnType<typeof McpInvocationModel.recoveryWork>;
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
    // Taking the row lock (via the update) before the worker starts makes it wait.
    await concurrentChange(tx);
    worker = McpInvocationModel.recoveryWork(db, now);
    // Keep a rejection from surfacing as unhandled before it is awaited below.
    worker.catch(() => {});
    await waitUntilBlockedBy(Number(rows[0].pid));
  });
  const result = await worker;
  return result.clients.filter((row) => row.operationId === operationId);
};

// Holding a row lock on one backend while another backend waits for it needs a real
// multi-connection Postgres pool. The default client-db PGlite engine serves a single
// connection, so the worker's queries only run after the holder's transaction commits and the
// wait never happens. Run these against node-postgres (`TEST_SERVER_DB=1`).
describe.skipIf(process.env.TEST_SERVER_DB !== '1')(
  'McpInvocationModel.recoveryWork locked re-check',
  () => {
    beforeEach(async () => {
      await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
      await db.insert(users).values({ id: userId });
    });

    afterEach(async () => {
      await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
    });

    it('skips an operation that finished while the worker waited for its row lock', async () => {
      const now = Date.now();
      const id = 'mcp-claim-race-cov-a-finished';
      await seedClientStep(id, now);

      const claimed = await raceRecoveryWorker(id, now, (tx) =>
        tx.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, id)),
      );

      expect(claimed).toEqual([]);
      const op = await readOperation(id);
      expect(op.status).toBe('done');
      expect(op.metadata?.mcpClientRecoveryUntil).toBeUndefined();
    });

    it('skips an operation another worker claimed while this one waited for its row lock', async () => {
      const now = Date.now();
      const id = 'mcp-claim-race-cov-a-claimed';
      await seedClientStep(id, now);
      const otherWorkerLease = now + 15_000;

      const claimed = await raceRecoveryWorker(id, now, (tx) =>
        tx
          .update(agentOperations)
          .set({
            metadata: sql`${agentOperations.metadata} || ${JSON.stringify({ mcpClientRecoveryUntil: otherWorkerLease })}::jsonb`,
          })
          .where(eq(agentOperations.id, id)),
      );

      expect(claimed).toEqual([]);
      const op = await readOperation(id);
      // The other worker's lease is kept, not overwritten with this worker's own claim.
      expect(op.metadata?.mcpClientRecoveryUntil).toBe(otherWorkerLease);
      expect(op.status).toBe('waiting_for_client');
    });

    it('claims the same operation when nothing changed concurrently', async () => {
      const now = Date.now();
      const id = 'mcp-claim-race-cov-a-control';
      await seedClientStep(id, now);

      const claimed = await raceRecoveryWorker(id, now, (tx) =>
        // Lock only, no change: the worker re-reads the same row and claims it.
        tx.execute(sql`SELECT id FROM agent_operations WHERE id = ${id} FOR UPDATE`),
      );

      expect(claimed.map((row) => row.operationId)).toEqual([id]);
      expect((await readOperation(id)).metadata?.mcpClientRecoveryUntil).toBe(now + 15_000);
    });
  },
);
