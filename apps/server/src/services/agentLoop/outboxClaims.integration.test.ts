import { randomUUID } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentLoopOutbox as jobs, agentOperations as ops } from '@/database/schemas';

import { adoptPendingPage, claimBatch, dueDeliveries, pendingOperations } from './outboxClaims';

const db = await getTestDB();
const deploymentId = 'queue-' + randomUUID();
const owner = eq(jobs.deploymentId, deploymentId);
const turn = (n: number) => 'op_go_' + deploymentId + '_' + String(n).padStart(3, '0');
const op = (n: number, props: Record<string, unknown> = {}) => ({
  id: turn(n),
  userId: deploymentId,
  status: 'idle' as const,
  metadata: {
    loop: {
      deploymentId,
      phase: 'queued',
      assistantMessageId: 'msg',
      commandDigest: 'digest',
      pending: true,
      ...props,
    },
  },
});

describe('bounded recovery queues', () => {
  afterEach(async () => {
    await db.delete(jobs).where(owner);
    await db.delete(ops).where(eq(ops.userId, deploymentId));
  });

  it('replays legacy pages without duplicating starts, reviving ACKs or extending watches', async () => {
    await db
      .insert(ops)
      .values([
        ...Array.from({ length: 62 }, (_, i) => op(i)),
        op(62, { phase: 'committed' }),
        op(63, { phase: 'dispatched', stopRequested: true, claimId: 'claim' }),
        op(64, { phase: 'claimed', leaseUntilMs: 9999 }),
        op(65, { branchId: 'current' }),
        op(66, { pending: false }),
        op(67, { deploymentId: 'other' }),
        { ...op(68), id: 'opXgoY' + deploymentId },
      ]);
    const adopt = (after = '') => adoptPendingPage(db, deploymentId, after);
    const events = () => db.select().from(jobs).where(owner);
    const [a, b] = await Promise.all([adopt(), adopt()]);
    expect([a, b]).toEqual([turn(31), turn(31)]);
    expect(await events()).toHaveLength(64);
    const first = and(owner, eq(jobs.turnId, turn(0)));
    await db
      .update(jobs)
      .set({ ackAt: new Date(1), nextAt: new Date(2) })
      .where(first);
    expect(await adopt()).toBe(a);
    const c = await adopt(a);
    expect(c).toBe(turn(63));
    expect(await adopt(c)).toBeUndefined();
    const all = await events();
    expect(all).toHaveLength(128);
    expect(
      all
        .filter((e) => e.turnId === turn(0))
        .every((e) => e.ackAt?.getTime() === 1 && e.nextAt.getTime() === 2),
    ).toBe(true);
    expect(all.filter((e) => e.kind === 'start')).toHaveLength(62);
    const kinds = (i: number) =>
      all
        .filter((e) => e.turnId === turn(i))
        .map((e) => e.kind)
        .sort();
    expect(kinds(62)).toEqual(['settle']);
    expect(kinds(63)).toEqual(['stop', 'watch']);
    expect(kinds(64)).toEqual(['watch']);
    expect(all.find((e) => e.turnId === turn(64))?.nextAt.getTime()).toBe(9999);
  });

  it('keeps all three budgets available across replicas with earlier cleanup, future and closed work', async () => {
    const create = (kind: typeof jobs.$inferInsert.kind, i: number) => ({
      eventId: kind + '-' + i,
      turnId: turn(i),
      kind,
      deploymentId,
      acceptedSeq: i,
      generation: 1,
      nextAt: new Date(kind === 'purge' ? 0 : 1),
    });
    await db.insert(ops).values(op(0));
    await db
      .insert(jobs)
      .values([
        ...Array.from({ length: 900 }, (_, i) => create('purge', i)),
        ...Array.from({ length: 64 }, (_, i) => create('command', i)),
        ...Array.from({ length: 16 }, (_, i) => create('external-usage', i)),
        ...Array.from({ length: 8 }, (_, i) => create('signal', i)),
        ...(['repair', 'session', 'archive', 'admission', 'published'] as const).map((kind) =>
          create(kind, 0),
        ),
        { ...create('command', 64), ackAt: new Date(1) },
        { ...create('command', 65), nextAt: new Date(Date.now() + 86_400_000) },
      ]);
    const take = (q: 'delivery' | 'external-usage' | 'signal') => claimBatch(db, deploymentId, q);
    const batches = await Promise.all([
      take('delivery'),
      take('external-usage'),
      take('signal'),
      take('delivery'),
      take('external-usage'),
      take('signal'),
    ]);
    expect(batches.map((e) => e.batch.length)).toEqual([32, 8, 4, 32, 8, 4]);
    expect(batches.every((e) => e.more)).toBe(true);
    const all = batches.flatMap((e) => e.batch);
    expect(new Set(all.map((e) => e.eventId)).size).toBe(88);
    expect(all.filter((e) => e.exists)).toHaveLength(3);
    expect(all.filter((e) => e.kind === 'command')).toHaveLength(64);
    expect(all.filter((e) => e.kind === 'external-usage')).toHaveLength(16);
    expect(await take('delivery')).toEqual({ batch: [], more: false });
    expect(await take('external-usage')).toEqual({ batch: [], more: false });
    expect(all.filter((e) => e.kind === 'signal')).toHaveLength(8);
    expect(await take('signal')).toEqual({ batch: [], more: false });
    await db
      .update(jobs)
      .set({ nextAt: sql`now()` })
      .where(and(owner, eq(jobs.eventId, 'command-1')));
    expect((await take('delivery')).batch.map((e) => e.eventId)).toEqual(['command-1']);
  });
});

// Uses the same Drizzle queries as the worker, on a separate, pre-seeded
// disposable database. EXPLAIN ANALYZE takes row locks, so always roll back.
it.runIf(!!process.env.LOOP_PROFILE_DATABASE_URL)(
  'checks recovery plans on the volume fixture',
  async () => {
    const connectionString = process.env.LOOP_PROFILE_DATABASE_URL!;
    const url = new URL(connectionString);
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(url.hostname);
    expect(url.pathname).toBe('/loop_reuse_plans');
    const pool = new Pool({ connectionString, max: 1 });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Reassign eight future watches without changing the fixture's row
      // count. The indexed lease query must skip earlier purge and command work.
      await client.query(`UPDATE agent_loop_outbox SET kind='signal',next_at=now()
        WHERE deployment_id='volume' AND kind='watch'
        AND event_id IN (SELECT 'event-'||n FROM generate_series(50001,50008) n)`);
      for (const [name, query] of [
        ['delivery', dueDeliveries(db, 'volume', 'delivery')],
        ['usage', dueDeliveries(db, 'volume', 'external-usage')],
        ['signal', dueDeliveries(db, 'volume', 'signal')],
        ['adoption', pendingOperations(db, 'volume')],
        ['next', pendingOperations(db, 'volume', 'op_go_hot_18000')],
      ] as const) {
        const compiled = query.toSQL();
        const result = await client.query(
          'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + compiled.sql,
          compiled.params,
        );
        const report = result.rows[0]['QUERY PLAN'][0];
        const nodes: Array<{
          index: string;
          rows: number;
          loops: number;
          filtered: number;
          op: string;
        }> = [];
        function visit(plan: Record<string, unknown>) {
          nodes.push({
            op: String(plan['Node Type']),
            index: String(plan['Index Name'] ?? ''),
            rows: Number(plan['Actual Rows']),
            loops: Number(plan['Actual Loops']),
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
            reads: report.Plan['Shared Read Blocks'],
          }),
        );
        expect(nodes.some((n) => n.op === 'Seq Scan' || n.op === 'Hash')).toBe(false);
        if (name === 'delivery' || name === 'usage' || name === 'signal') {
          const size = { delivery: 32, usage: 0, signal: 4 }[name];
          expect(nodes.find((n) => n.index === 'agent_loop_outbox_due')).toMatchObject({
            filtered: 0,
            rows: size,
          });
          expect(nodes.find((n) => n.index === 'agent_operations_pkey')?.loops).toBe(size);
        } else {
          expect(nodes.some((n) => n.index === 'agent_operations_metadata_idx')).toBe(true);
          expect(nodes[0].rows).toBeLessThanOrEqual(32);
        }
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
