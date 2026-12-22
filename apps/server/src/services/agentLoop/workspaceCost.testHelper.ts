import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pMap from 'p-map';
import { Pool } from 'pg';
import { expect } from 'vitest';

import * as schema from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { runtimeFixture } from './runtime.testHelper';
import { createAdmissionFixture, createTurnFixture } from './turnFixture';
import { TurnStore } from './turnStore';

function percentiles(samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b);
  const p = (n: number) => Math.round(sorted[Math.ceil(sorted.length * n) - 1] * 100) / 100;
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
}

// Separate pool so test-suite cleanup cannot touch the seeded workload.
// The fixture must be a disposable, local clone with synthetic owners.
export async function profileWorkspace(connectionString: string, base: LoopDeployment) {
  const url = new URL(connectionString);
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(url.hostname);
  expect(url.pathname).toBe('/loop_reuse_workspace');
  const app = 'bench-' + randomUUID();
  const size = 16;
  const pool = new Pool({ connectionString, application_name: app, max: size });
  const monitor = new Pool({ connectionString, max: 1 });
  const db = drizzle(pool, { schema }) as unknown as LobeChatDatabase;
  const { users, agentOperations: ops, messages, topics } = schema;
  const workspaceId = 'hot-workspace',
    agentId = 'hot-agent';
  const members = Array.from({ length: size }, (_, i) => 'hot-member-' + (i + 2));
  const deployment = {
    ...base,
    LOOP_DEPLOYMENT_ID: app,
    LOOP_ENABLED_USERS: members,
    LOOP_ENABLED_AGENTS: [agentId],
  };
  const store = new TurnStore(db, deployment);
  const created = new Set<string>();
  const prefix = app.slice(6, 14);
  async function wave(round: number, scenario: 'independent' | 'same-command' | 'same-topic') {
    const requests = members.map((userId, i) => {
      const label = prefix + '_' + round + '_' + i;
      const topicId = 'tpc_' + (scenario === 'same-topic' ? prefix + '_shared' : label);
      const commandId = scenario === 'same-command' ? prefix + '-shared' : 'command-' + label;
      const send = createAdmissionFixture(
        db,
        deployment,
        userId,
        agentId,
        topicId,
        'msg_u_' + label,
        'msg_a_' + label,
        { workspaceId, userId: 'hot-member-1', visibility: 'public' },
      );
      return { userId, topicId, send: () => send({ appContext: { topicId }, commandId }) };
    });
    const rows = requests.filter(({ topicId }) => {
      if (created.has(topicId)) return false;
      created.add(topicId);
      return true;
    });
    await db.insert(topics).values(
      rows.map(({ topicId, userId }) => ({
        id: topicId,
        userId,
        agentId,
        workspaceId,
        metadata: { harness: 'go-v1' as const },
      })),
    );
    let end = false;
    const samples: { waiting: number; active: number; longest: number }[] = [];
    const watch = (async () => {
      do {
        const { rows } = await monitor.query(
          `
        SELECT count(*) filter(where wait_event_type='Lock')::int waiting,
          count(*) filter(where state<>'idle')::int active,
          coalesce(max(extract(epoch from clock_timestamp()-xact_start)*1000),0)::float8 longest
        FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1`,
          [app],
        );
        samples.push(rows[0]);
        if (!end) await delay(10);
      } while (!end);
    })();
    const nTickets = () =>
      [...runtimeFixture.scheduled.values()].filter((row) => row.queue === 'admission').length;
    const before = nTickets();
    const admittedTurns = new Set<string>();
    const gate = Promise.withResolvers<void>();
    let done = 0;
    const t0 = performance.now();
    const runRequest = async (req: (typeof requests)[number]) => {
      const begin = performance.now();
      let accepted = begin;
      const fixture = createTurnFixture({
        db,
        deployment,
        store,
        userId: req.userId,
        send: async () => {
          try {
            const admitted = await req.send();
            accepted = performance.now();
            // Settlement removes the admission lease. Observe it while the
            // winner is still live and verify removal after all commits.
            const leases = [...runtimeFixture.scheduled.values()].filter(
              (row) => row.queue === 'admission' && row.turnId === admitted.operationId,
            );
            expect(leases).toHaveLength(1);
            admittedTurns.add(admitted.operationId);
            return admitted;
          } finally {
            if (++done === requests.length) gate.resolve();
            // Keep the winner active while the remaining contenders arrive.
            if (scenario !== 'independent') await gate.promise;
          }
        },
      });
      const run = await fixture();
      const acquired = performance.now();
      await run.dispatch();
      const replied = performance.now();
      await run.commit(1n);
      return {
        id: run.turnId,
        req,
        admit: accepted - begin,
        acquire: acquired - accepted,
        run: replied - acquired,
        commit: performance.now() - replied,
        total: performance.now() - begin,
      };
    };
    // Every participant must reach the admission gate before any run can finish.
    const attempts = await pMap(
      requests,
      async (req) => {
        try {
          return { status: 'fulfilled', value: await runRequest(req) } as const;
        } catch (reason) {
          return { status: 'rejected', reason } as const;
        }
      },
      { concurrency: size },
    );
    const elapsedMs = performance.now() - t0;
    end = true;
    await watch;
    const passed = attempts.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const expected = scenario === 'independent' ? members.length : 1;
    if (passed.length !== expected)
      throw new AggregateError(
        attempts.flatMap((r) => (r.status === 'rejected' ? [r.reason] : [])),
        'Unexpected admission count ' + passed.length,
      );
    const tickets = admittedTurns.size;
    expect(tickets).toBe(expected);
    expect(nTickets()).toBe(before);
    const ids = rows.map((r) => r.topicId);
    const saved = await db
      .select({ id: ops.id, status: ops.status })
      .from(ops)
      .where(inArray(ops.topicId, ids));
    expect(saved).toHaveLength(expected);
    expect(saved.every((r) => r.status === 'done')).toBe(true);
    expect(new Set(saved.map((r) => r.id))).toEqual(new Set(passed.map((r) => r.id)));
    const replies = await db
      .select({ role: messages.role })
      .from(messages)
      .where(inArray(messages.topicId, ids));
    expect(replies.filter((r) => r.role === 'user')).toHaveLength(expected);
    expect(replies.filter((r) => r.role === 'assistant')).toHaveLength(expected);
    const replay = await passed[0].req.send();
    expect(replay.operationId).toBe(passed[0].id);
    console.info(
      'WORKSPACE_PROFILE',
      JSON.stringify({
        round,
        scenario,
        tickets,
        attempts: attempts.length,
        completed: saved.length,
        elapsedMs,
        samples: samples.length,
        waiting: samples.filter((r) => r.waiting > 0).length,
        maxWaiting: Math.max(...samples.map((r) => r.waiting)),
        maxActive: Math.max(...samples.map((r) => r.active)),
        maxTransactionMs: Math.max(...samples.map((r) => r.longest)),
        timings: Object.fromEntries(
          (['admit', 'acquire', 'run', 'commit', 'total'] as const).map((k) => [
            k,
            percentiles(passed.map((r) => r[k])),
          ]),
        ),
      }),
    );
  }
  try {
    const { rows } = await monitor.query(
      "select current_database() as db,(select count(*) from agent_operations where workspace_id='hot-workspace')::int as turns",
    );
    expect(rows[0]).toEqual({ db: 'loop_reuse_workspace', turns: 20000 });
    expect(
      await db.select({ id: users.id }).from(users).where(inArray(users.id, members)),
    ).toHaveLength(size);
    for (let i = 1; i <= 4; i++) await wave(i, 'independent');
    await wave(5, 'same-command');
    await wave(6, 'same-topic');
  } finally {
    try {
      if (created.size)
        await db.transaction(async (tx) => {
          const owned = and(eq(ops.workspaceId, workspaceId), inArray(ops.topicId, [...created]));
          await tx.delete(ops).where(owned);
          await tx
            .delete(topics)
            .where(and(eq(topics.workspaceId, workspaceId), inArray(topics.id, [...created])));
        });
    } finally {
      await Promise.all([monitor.end(), pool.end()]);
    }
  }
}
