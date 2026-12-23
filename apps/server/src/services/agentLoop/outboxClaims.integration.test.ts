import './recoveryMocks.testHelper';

import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { agentOperations as ops, messages } from '@/database/schemas';
import { branchHead } from '@/database/utils/loopBranch';

import { deliver } from './delivery';
import { connection } from './execution';
import { stopLoopTurn } from './inbox';
import { drainOutbox } from './outbox';
import { pendingOperations, reconcileStarts } from './outboxClaims';
import {
  db,
  deployment,
  expireQueue,
  fixture,
  operation,
  send,
  topicId,
  userId,
} from './recovery.testHelper';
import { runtimeFixture } from './turnFixture';
import { acknowledge, claim, peek, type Queue, retry, schedule, type WorkKind } from './work';

const deploymentId = deployment.LOOP_DEPLOYMENT_ID;
const turn = (n: number) => 'op_go_' + userId + '_' + String(n).padStart(3, '0');
const op = (n: number, props: Record<string, unknown> = {}) => ({
  id: turn(n),
  userId,
  status: 'running' as const,
  createdAt: new Date(0),
  metadata: {
    loop: { deploymentId, assistantMessageId: 'msg', commandDigest: 'digest', ...props },
  },
});

describe('bounded recovery queues', () => {
  it('uses the original microseconds and key at each page boundary', async () => {
    await db
      .insert(ops)
      .values([
        ...Array.from({ length: 62 }, (_, i) => op(i)),
        op(62, { deploymentId: 'other' }),
        { ...op(63), status: 'done' },
        { ...op(64), status: 'idle' },
        { ...op(65), status: 'waiting_for_human' },
        { ...op(66), id: 'opXgoY' + userId },
        op(67, { epoch: 1 }),
      ]);
    await db
      .update(ops)
      .set({ createdAt: sql`'2025-09-01 00:00:00.000037+00'::timestamptz` })
      .where(eq(ops.userId, userId));
    const all: string[] = [];
    let after: { at: string; id: string } | undefined;
    for (let page = 0; page < 4; page++) {
      const batch = await pendingOperations(db, deploymentId, after);
      expect(batch).toHaveLength([24, 24, 14, 0][page]);
      if (!batch.length) break;
      all.push(...batch.map((r) => r.id));
      const last = batch.at(-1)!;
      expect(last.cursorAt).toContain('.000037');
      after = { at: last.cursorAt, id: last.id };
    }
    expect(all).toEqual(Array.from({ length: 62 }, (_, i) => turn(i)));
  });
  it('reconciles only a missing Start, tolerates a lost reply and leaves a live lease alone', async () => {
    const start = vi
      .spyOn(connection(db).dispatch, 'start')
      .mockRejectedValueOnce(new Error('dropped'));
    const { operationId: id } = await send();
    await deliver(db, deployment, id);
    expect(start).toHaveBeenCalledOnce();
    expect(runtimeFixture.heads.has(id)).toBe(false);
    await reconcileStarts(db, deployment);
    expect(start).toHaveBeenCalledOnce();
    await db
      .update(ops)
      .set({ createdAt: new Date(0) })
      .where(eq(ops.id, id));
    await reconcileStarts(db, deployment);
    await reconcileStarts(db, deployment);
    expect(start).toHaveBeenCalledTimes(2);
    expect(runtimeFixture.heads.get(id)).toMatchObject({ found: true, acceptedSeq: 1n });
    expect(await db.select().from(ops).where(eq(ops.userId, userId))).toHaveLength(1);
  });
  it('never replays an acquired operation after loss and retries the original settlement', async () => {
    const { turnId } = await fixture();
    const start = vi.spyOn(connection(db).dispatch, 'start');
    const inspect = vi.spyOn(connection(db).dispatch, 'inspect');
    await db
      .update(ops)
      .set({ createdAt: new Date(0) })
      .where(eq(ops.id, turnId));
    await reconcileStarts(db, deployment);
    expect(inspect).not.toHaveBeenCalled();
    await db
      .update(ops)
      .set({ updatedAt: new Date(10000), startedAt: new Date(4000) })
      .where(eq(ops.id, turnId));
    await reconcileStarts(db, deployment);
    expect((await operation(turnId)).status).toBe('running');
    runtimeFixture.heads.delete(turnId);
    runtimeFixture.values.delete(turnId);
    await reconcileStarts(db, deployment);
    expect(await operation(turnId)).toMatchObject({
      status: 'error',
      processingTimeMs: 6000,
      completionReason: 'error',
    });
    expect((await branchHead(db, { userId }, topicId))?.activeTurnId).toBeNull();
    expect(
      (
        await db
          .select({ content: messages.content })
          .from(messages)
          .where(eq(messages.topicId, topicId))
      ).map((x) => x.content),
    ).toContain('');
    vi.mocked(settleAgentRunFee).mockRejectedValueOnce(new Error('retry billing'));
    await drainOutbox(db, deployment);
    expireQueue('settlement');
    await drainOutbox(db, deployment);
    expect(settleAgentRunFee).toHaveBeenCalledTimes(2);
    expect(settleAgentRunFee).toHaveBeenLastCalledWith(
      expect.objectContaining({ operationId: turnId, durationMs: 6000, userId }),
    );
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(userId, turnId);
    expect(await claim(db, 'admission', 5)).toHaveLength(0);
    expect(start).not.toHaveBeenCalled();
  });
  it.each(['missing', 'rejected'] as const)(
    'retires a %s waiting execution only after its terminal fee is acknowledged',
    async (kind) => {
      const { turnId } = await fixture();
      await db
        .update(ops)
        .set({ createdAt: new Date(0), updatedAt: new Date(1), status: 'waiting_for_human' })
        .where(eq(ops.id, turnId));
      const start = vi.spyOn(connection(db).dispatch, 'start');
      if (kind === 'missing') runtimeFixture.heads.delete(turnId);
      else runtimeFixture.heads.get(turnId)!.phase = 'rejected';
      await reconcileStarts(db, deployment);
      expect((await operation(turnId)).status).toBe('waiting_for_human');
      await reconcileStarts(db, deployment, true);
      expect((await operation(turnId)).status).toBe('error');
      expect(runtimeFixture.values.has(turnId)).toBe(true);
      await drainOutbox(db, deployment);
      expect(settleAgentRunFee).toHaveBeenCalledOnce();
      // Retirement drops what is still queued, so it follows every other effect.
      expect(runtimeFixture.values.has(turnId)).toBe(true);
      expireQueue('settlement');
      await drainOutbox(db, deployment);
      expect(settleAgentRunFee).toHaveBeenCalledOnce();
      expect(runtimeFixture.heads.has(turnId)).toBe(false);
      expect(runtimeFixture.values.has(turnId)).toBe(false);
      expect(start).not.toHaveBeenCalled();
    },
  );
  it('asks a stale parked owner to recheck wakeSeq without dispatching a new run', async () => {
    const { turnId } = await fixture();
    const { dispatch } = connection(db);
    const wake = vi.spyOn(dispatch, 'wake');
    const start = vi.spyOn(dispatch, 'start');
    runtimeFixture.heads.get(turnId)!.phase = 'parked';
    await db
      .update(ops)
      .set({ createdAt: new Date(0), updatedAt: new Date(1) })
      .where(eq(ops.id, turnId));
    await reconcileStarts(db, deployment);
    expect(wake).toHaveBeenCalledWith(
      expect.objectContaining({ turnId, acceptedSeq: 1n, generation: 1n }),
    );
    expect(start).not.toHaveBeenCalled();
    expect((await operation(turnId)).status).toBe('running');
  });
  it('lets the user stop a turn whose first Start never reached the worker', async () => {
    const { operationId: id } = await send();
    const append = vi.spyOn(connection(db).dispatch, 'append');
    expect(await stopLoopTurn(db, id, userId)).toMatchObject({ success: true });
    expect(append).not.toHaveBeenCalled();
    expect(await operation(id)).toMatchObject({
      status: 'interrupted',
      metadata: { loop: { commitId: 'stop-before-start' } },
    });
    expect((await branchHead(db, { userId }, topicId))?.activeTurnId).toBeNull();
    await drainOutbox(db, deployment);
    expect(settleAgentRunFee).toHaveBeenCalledOnce();
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(userId, id);
    expireQueue('settlement');
    await drainOutbox(db, deployment);
    expect(runtimeFixture.values.has(id)).toBe(false);
    // A late Start or a repeated stop cannot revive the closed turn.
    await deliver(db, deployment, id);
    expect(runtimeFixture.starts.has(id)).toBe(false);
    expect(await stopLoopTurn(db, id, userId)).toMatchObject({ success: true });
  });
  it('uses independent budgets, de-duplicates jobs and rejects stale acknowledgement', async () => {
    const put = (queue: Queue, kind: WorkKind, n: number, at = 1) =>
      schedule(db, queue, { kind, eventId: kind + n, turnId: turn(n) }, at);
    for (let i = 0; i < 70; i++) await put('cleanup', 'deleted', i);
    for (let i = 0; i < 64; i++) await put('delivery', 'deadline', i);
    for (let i = 0; i < 8; i++) await put('signal', 'signal', i);
    expect(await put('delivery', 'deadline', 0)).toBe(false);
    await put('delivery', 'deadline', 64, Date.now() + 86400000);
    const take = () => [claim(db, 'delivery', 32), claim(db, 'signal', 4)];
    const batches = await Promise.all([...take(), ...take()]);
    expect(batches.map((e) => e.length)).toEqual([32, 4, 32, 4]);
    expect(new Set(batches.flat().map((e) => e.eventId)).size).toBe(72);
    expect(await claim(db, 'delivery', 32)).toEqual([]);
    const old = batches[0][0];
    expect(await peek(db, 'delivery', old.turnId, old.id)).toMatchObject({ id: old.id });
    await retry(db, old, 1);
    const [next] = await claim(db, 'delivery', 1);
    expect(next).toMatchObject({ id: old.id, attempts: 1 });
    expect(await acknowledge(db, old)).toBe(false);
    expect(await acknowledge(db, next)).toBe(true);
    expect(await peek(db, 'delivery', old.turnId, old.id)).toBeUndefined();
    expect(await claim(db, 'cleanup', 16)).toHaveLength(16);
  });
});

// The dedicated local fixture is a clone of the upstream migrations.
it.runIf(!!process.env.LOOP_PROFILE_DATABASE_URL)(
  'uses the existing partial index for both recovery pages',
  async () => {
    const connectionString = process.env.LOOP_PROFILE_DATABASE_URL!;
    const url = new URL(connectionString);
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(url.hostname);
    expect(url.pathname).toMatch(/^\/loop_reuse_plans(?:14)?$/);
    const pool = new Pool({ connectionString, max: 1 });
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      for (const [name, query] of [
        ['first', pendingOperations(db, 'volume')],
        [
          'next',
          pendingOperations(db, 'volume', {
            at: '2000-01-01 00:00:00.000035+00',
            id: 'op_go_hot_18000',
          }),
        ],
      ] as const) {
        const compiled = query.toSQL();
        const result = await client.query(
          'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + compiled.sql,
          compiled.params,
        );
        const report = result.rows[0]['QUERY PLAN'][0];
        const nodes: Array<{ index: string; op: string; rows: number; filtered: number }> = [];
        function visit(plan: Record<string, unknown>) {
          nodes.push({
            op: String(plan['Node Type']),
            index: String(plan['Index Name'] ?? ''),
            rows: Number(plan['Actual Rows']),
            filtered: Number(plan['Rows Removed by Filter'] ?? 0),
          });
          if (Array.isArray(plan.Plans)) plan.Plans.forEach(visit);
        }
        visit(report.Plan);
        console.info(
          'RECOVERY_PLAN',
          JSON.stringify({
            name,
            nodes,
            ms: report['Execution Time'],
            hits: report.Plan['Shared Hit Blocks'],
          }),
        );
        expect(nodes.some((n) => n.op === 'Seq Scan')).toBe(false);
        expect(nodes.some((n) => n.index === 'agent_operations_running_created_at_idx')).toBe(true);
        expect(nodes[0].rows).toBe(24);
      }
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
        await pool.end();
      }
    }
  },
);
