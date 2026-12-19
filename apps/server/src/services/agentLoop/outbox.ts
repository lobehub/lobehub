import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import { and, asc, inArray, lt, or, sql } from 'drizzle-orm';

import { getServerDB } from '@/database/core/db-adaptor';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { type LoopDeployment, readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { DispatchService } from '@/server/modules/AgentLoop/proto/loop_pb';

import { loopState } from './state';
import { abandonmentMs, TurnStore } from './turnStore';

const intervalMs = 15_000;

export async function wakeTurn(turnId: string, deployment: LoopDeployment, stopClaim?: string) {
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
      eventId: stopClaim ? turnId + ':stop:' + stopClaim : turnId + ':1',
      generation: 1n,
      kind: stopClaim ? 'stop' : 'start',
      turnId,
    });
    if (receipt.acceptedSeq === 1n) return;
  } catch {
    // A lost receipt is indistinguishable from a lost request. The worker
    // deduplicates on (turnId, generation). The state changes only at Acquire.
  }
  console.warn('[AgentLoop] Wake not acknowledged, retry scheduled', { turnId });
}

export async function stopLoopTurn(
  db: LobeChatDatabase,
  turnId: string,
  userId: string,
  topicId?: string,
) {
  const deployment = readLoopDeployment();
  if (!deployment) throw new ConnectError('Turn owner unavailable', Code.Unavailable);
  const claimId = await new TurnStore(db, deployment).stop(turnId, userId, topicId);
  if (claimId) await wakeTurn(turnId, deployment, claimId);
  return { operationId: turnId, success: true };
}

// Move each selected batch behind all untried work before network I/O.
// updatedAt remains the real progress clock for the abandonment check.
export async function claimBatch(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  now = Date.now(),
) {
  const pending = JSON.stringify({
    loop: { deploymentId: deployment.LOOP_DEPLOYMENT_ID, pending: true },
  });
  const cutoff = new Date(now - abandonmentMs);
  const retry = sql`COALESCE(${agentOperations.metadata}->'loop'->'retryAfterMs','0'::jsonb)`;
  return db.transaction(async (tx) => {
    const batch = await tx
      .select({
        id: agentOperations.id,
        metadata: agentOperations.metadata,
        updatedAt: agentOperations.updatedAt,
      })
      .from(agentOperations)
      .where(
        and(
          sql`${agentOperations.metadata} @> ${pending}::jsonb`,
          lt(agentOperations.updatedAt, new Date(now - intervalMs)),
          sql`${retry} <= to_jsonb(${now}::bigint)`,
          or(
            lt(agentOperations.updatedAt, cutoff),
            sql`${agentOperations.metadata}->'loop'->'stopRequested' = 'true'::jsonb`,
            sql`${agentOperations.metadata}->'loop'->>'phase' in ('queued','committed')`,
          ),
        ),
      )
      .orderBy(asc(retry), asc(agentOperations.updatedAt), asc(agentOperations.id))
      .limit(32)
      .for('update', { skipLocked: true });
    if (batch.length)
      await tx
        .update(agentOperations)
        .set({
          metadata: sql`jsonb_set(${agentOperations.metadata},'{loop,retryAfterMs}',to_jsonb(${now + intervalMs}::bigint))`,
          updatedAt: sql`${agentOperations.updatedAt}`,
        })
        .where(
          inArray(
            agentOperations.id,
            batch.map((row) => row.id),
          ),
        );
    return batch;
  });
}

export async function drainOutbox(db: LobeChatDatabase, deployment: LoopDeployment) {
  const cutoff = new Date(Date.now() - abandonmentMs);
  const batch = await claimBatch(db, deployment);
  const store = new TurnStore(db, deployment);
  for (let offset = 0; offset < batch.length; offset += 8) {
    await Promise.all(
      batch.slice(offset, offset + 8).map(async (row) => {
        const state = loopState(row, deployment.LOOP_DEPLOYMENT_ID);
        if (!state) return;
        try {
          if (state.phase === 'committed') await store.settle(row.id);
          else if (row.updatedAt < cutoff) await store.expire(row.id);
          else if (state.stopRequested && state.claimId)
            await wakeTurn(row.id, deployment, state.claimId);
          else if (state.phase === 'queued') await wakeTurn(row.id, deployment);
        } catch {
          console.warn('[AgentLoop] Recovery deferred', { turnId: row.id });
        }
      }),
    );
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
