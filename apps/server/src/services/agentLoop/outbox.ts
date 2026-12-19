import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import { and, asc, lt, or, sql } from 'drizzle-orm';

import { getServerDB } from '@/database/core/db-adaptor';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { type LoopDeployment, readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { DispatchService } from '@/server/modules/AgentLoop/proto/loop_pb';

import { loopState } from './state';
import { abandonmentMs, TurnStore } from './turnStore';

const intervalMs = 15_000;

export async function wakeTurn(turnId: string, deployment: LoopDeployment) {
  const client = createClient(
    DispatchService,
    createConnectTransport({
      baseUrl: deployment.LOOP_WORKER_URL,
      defaultTimeoutMs: 5000,
      httpVersion: '1.1',
      interceptors: [
        (next) => async (request) => {
          request.header.set('Authorization', 'Bearer ' + deployment.LOOP_SERVICE_TOKEN);
          return next(request);
        },
      ],
      readMaxBytes: 4096,
      useBinaryFormat: true,
    }),
  );
  try {
    const receipt = await client.wake({
      acceptedSeq: 1n,
      eventId: turnId + ':1',
      generation: 1n,
      kind: 'start',
      turnId,
    });
    if (receipt.acceptedSeq === 1n) return;
  } catch {
    // A lost receipt is indistinguishable from a lost request. The worker
    // deduplicates on (turnId, generation). The state changes only at Acquire.
  }
  console.warn('[AgentLoop] Wake not acknowledged, retry scheduled', { turnId });
}

export async function drainOutbox(db: LobeChatDatabase, deployment: LoopDeployment) {
  const pending = JSON.stringify({
    loop: { deploymentId: deployment.LOOP_DEPLOYMENT_ID, pending: true },
  });
  const cutoff = new Date(Date.now() - abandonmentMs);
  const batch = await db
    .select({
      id: agentOperations.id,
      metadata: agentOperations.metadata,
      updatedAt: agentOperations.updatedAt,
    })
    .from(agentOperations)
    .where(
      and(
        sql`${agentOperations.metadata} @> ${pending}::jsonb`,
        lt(agentOperations.updatedAt, new Date(Date.now() - intervalMs)),
        or(
          lt(agentOperations.updatedAt, cutoff),
          sql`${agentOperations.metadata}->'loop'->>'phase' in ('queued','committed')`,
        ),
      ),
    )
    .orderBy(asc(agentOperations.updatedAt))
    .limit(32);
  const store = new TurnStore(db, deployment);
  for (const row of batch) {
    const state = loopState(row, deployment.LOOP_DEPLOYMENT_ID);
    if (!state) continue;
    try {
      if (state.phase === 'committed') await store.settle(row.id);
      else if (row.updatedAt < cutoff) await store.expire(row.id);
      else if (state.phase === 'queued') await wakeTurn(row.id, deployment);
    } catch {
      console.warn('[AgentLoop] Recovery deferred', { turnId: row.id });
    }
  }
}

let started = false;
export async function startLoopOutbox(env: Record<string, string | undefined>) {
  const deployment = readLoopDeployment(env);
  if (!deployment || started) return;
  const db = await getServerDB();
  if (started) return;
  started = true;
  const run = async () => {
    try {
      await drainOutbox(db, deployment);
    } catch {
      console.warn('[AgentLoop] Recovery unavailable, retry scheduled');
    } finally {
      setTimeout(run, intervalMs).unref();
    }
  };
  await run();
}
