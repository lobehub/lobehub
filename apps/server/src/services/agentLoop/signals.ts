import { Code, ConnectError } from '@connectrpc/connect';
import { and, eq, isNull, sql } from 'drizzle-orm';
import pMap from 'p-map';
import { z } from 'zod';

import { UserModel } from '@/database/models/user';
import { agentLoopOutbox as jobs, agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { FileS3 } from '@/server/modules/S3';
import { emitAgentSignalSourceEvent } from '@/server/services/agentSignal';
import { AGENT_SIGNAL_DEFAULTS } from '@/server/services/agentSignal/constants';
import {
  isSelfLearningEnabledInPreference,
  primeAgentSignalUserGateCache,
} from '@/server/services/agentSignal/featureGate';
import { toAgentSignalTraceEvents } from '@/server/services/agentSignal/observability/traceEvents';

import { claimBatch, outboxBatchSizes } from './outboxClaims';
import type { LockedTurn } from './state';
import type { TerminalSignalEvent } from './traceArchive/manifest';
import { publishTerminalSignals, retentionDays } from './traceArchive/store';
import { assertStillAuthorized, readTurn } from './transaction';

type Delivery = Awaited<ReturnType<typeof claimBatch>>['batch'][number];

// Preserve the CLI's chain and result fields. Do not carry policy inputs,
// memory payloads, arbitrary decisions or upstream error bodies into a trace.
const label = z.string().optional();
const events = z
  .array(
    z.object({
      type: z.enum([
        'agent_signal.source',
        'agent_signal.signal',
        'agent_signal.action',
        'agent_signal.result',
      ]),
      timestamp: z.number().nonnegative(),
      data: z.object({
        actionId: label,
        actionType: label,
        attemptCurrent: z.number().optional(),
        attemptStatus: label,
        chainId: label,
        detail: label,
        errorCode: label,
        parentNodeId: label,
        rootSourceId: label,
        runId: label,
        scopeKey: label,
        signalId: label,
        signalType: label,
        sourceId: label,
        sourceType: label,
        status: label,
      }),
    }),
  )
  .nonempty();
const recovered = z.union([
  events,
  z
    .array(
      z.object({
        type: z.literal('loop.signal.unknown'),
        timestamp: z.number(),
        data: z.strictObject({}),
      }),
    )
    .length(1),
]);

async function emitCompletion(turn: LockedTurn, event: Delivery) {
  const { db, row, state } = turn;
  if (!row.agentId || !row.topicId) return;
  const preference = await new UserModel(db, row.userId).getUserPreference();
  primeAgentSignalUserGateCache(row.userId, preference);
  if (!isSelfLearningEnabledInPreference(preference)) return;
  const [source] = await db
    .select({
      assistantMessageId: messages.id,
      calls: agentOperations.llmCalls,
      completedAt: agentOperations.completedAt,
    })
    .from(agentOperations)
    .leftJoin(
      messages,
      and(
        eq(messages.id, state.tailMessageId ?? state.assistantMessageId),
        eq(messages.role, 'assistant'),
        eq(messages.topicId, row.topicId),
        eq(messages.userId, row.userId),
        notTrashed(messages.isDeleted),
        sql`${messages.metadata}->>'operationId'=${row.id}`,
      ),
    )
    .where(eq(agentOperations.id, row.id));
  if (!source?.completedAt) return;
  const reason =
    row.status === 'done' &&
    state.finishReason &&
    ['max_steps', 'cost_limit', 'tool_call_repeat_limit', 'waiting_for_human'].includes(
      state.finishReason,
    )
      ? state.finishReason
      : row.status;
  const turnCount = source.calls ?? 0;
  const shared = {
    agentId: row.agentId,
    operationId: row.id,
    reason,
    topicId: row.topicId,
    turnCount,
  };
  const sourceId = row.id + ':complete:' + reason;
  // The underlying dedupe key includes the timestamp and expires. Fence
  // the effect durably before entering the pipeline. No PG lock spans it.
  const timestamp = source.completedAt.getTime();
  const seconds = AGENT_SIGNAL_DEFAULTS.signalDedupeTtlSeconds;
  const [started] = await db
    .update(jobs)
    .set({
      handoff: sql`jsonb_build_object('kind','signal-started','timestamp',${timestamp}::bigint,
      'until',floor(extract(epoch from now())*1000)::bigint+${seconds * 1000}::bigint)`,
      nextAt: sql`now()+interval '1 second' * ${seconds}`,
    })
    .where(and(eq(jobs.id, event.id), isNull(jobs.ackAt), isNull(jobs.handoff)))
    .returning({ id: jobs.id });
  if (!started) return false;
  const emission = await emitAgentSignalSourceEvent(
    reason === 'error'
      ? {
          sourceId,
          timestamp,
          sourceType: 'agent.execution.failed',
          payload: { ...shared, errorMessage: 'Agent execution failed' },
        }
      : {
          sourceId,
          timestamp,
          sourceType: 'agent.execution.completed',
          payload: {
            ...shared,
            steps: turnCount,
            anchorMessageId: source.assistantMessageId ?? undefined,
            assistantMessageId: source.assistantMessageId ?? undefined,
          },
        },
    { agentId: row.agentId, db, userId: row.userId, workspaceId: row.workspaceId ?? undefined },
    { ignoreError: true },
  );
  if (!emission || emission.deduped || state.tracePolicy !== 'full' || !state.traceSeq) return;
  return events.parse(
    toAgentSignalTraceEvents({
      actions: emission.orchestration.actions,
      results: emission.orchestration.results,
      signals: emission.orchestration.emittedSignals,
      source: emission.source,
    }),
  );
}

async function deliverSignal(db: LobeChatDatabase, deployment: LoopDeployment, event: Delivery) {
  if (!event.exists) return;
  const turn = await readTurn(db, deployment, event.turnId);
  const { row, state } = turn;
  if (state.phase !== 'committed' || state.accessRevoked || state.agentShare || !state.agentSignals)
    return;
  await assertStillAuthorized(turn);
  const binding = JSON.stringify([
    'loop.signal.v1',
    deployment.LOOP_DEPLOYMENT_ID,
    row.id,
    event.id,
    state.epoch,
    state.traceSeq,
  ]);
  const retained =
    state.tracePolicy === 'full' &&
    state.traceSeq > 0 &&
    row.createdAt.getTime() + retentionDays() * 86_400_000 > Date.now();
  let completionEvents: TerminalSignalEvent[];
  if (event.handoff?.kind === 'signal') {
    if (!retained) return;
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    const bytes = await vault.decryptObject(Buffer.from(event.handoff.sealed, 'base64'), binding);
    completionEvents = recovered.parse(JSON.parse(bytes.toString()));
  } else {
    if (event.handoff && event.handoff.kind !== 'signal-started')
      throw new Error('Invalid signal handoff');
    // Obtain the key before dispatch. Failure to obtain it cannot turn a
    // missing handoff into a second invocation.
    const vault = retained ? await KeyVaultsGateKeeper.initWithEnvKey() : undefined;
    if (event.handoff) {
      // A crash after dispatch cannot distinguish a lost reply from a lost
      // request. Publish a diagnostic gap, never another learning action.
      if (!vault) return;
      completionEvents = [
        { type: 'loop.signal.unknown', timestamp: event.handoff.timestamp, data: {} },
      ];
    } else {
      const emitted = await emitCompletion(turn, event);
      if (emitted === false) return false;
      if (!emitted || !vault) return;
      completionEvents = emitted;
    }
    const sealed = (
      await vault.encryptObject(Buffer.from(JSON.stringify(completionEvents)), binding)
    ).toString('base64');
    // Persist the short-lived encrypted result before the first S3 request.
    // A failed upload retries only publication, never the policy or model.
    const [saved] = await db
      .update(jobs)
      .set({ handoff: { kind: 'signal', sealed }, nextAt: sql`now()+interval '10 seconds'` })
      .where(
        and(
          eq(jobs.id, event.id),
          isNull(jobs.ackAt),
          sql`${jobs.handoff}->>'kind'='signal-started'`,
          event.handoff
            ? sql`(${jobs.handoff}->>'until')::bigint <= floor(extract(epoch from now())*1000)::bigint`
            : undefined,
        ),
      )
      .returning({ id: jobs.id });
    if (!saved) return false;
  }
  await publishTerminalSignals(db, deployment, new FileS3(), {
    operationId: row.id,
    turnId: row.id,
    epoch: BigInt(state.epoch),
    expectedSeq: BigInt(state.traceSeq),
    completionEvents,
  });
}

// Keep a slow policy or archive independent from wake, stop and settlement.
// A lost source invalidates the pending work, including any sealed result.
export async function drainSignals(db: LobeChatDatabase, deployment: LoopDeployment) {
  const { batch, more } = await claimBatch(db, deployment.LOOP_DEPLOYMENT_ID, 'signal');
  await pMap(
    batch,
    async (event) => {
      try {
        if ((await deliverSignal(db, deployment, event)) === false) return;
      } catch (error) {
        if (!(
          error instanceof ConnectError &&
          (error.code === Code.NotFound || error.code === Code.PermissionDenied)
        )) {
          console.warn('[AgentLoop] Completion signal deferred', { eventId: event.eventId });
          return;
        }
      }
      await db.update(jobs).set({ ackAt: new Date(), handoff: null }).where(eq(jobs.id, event.id));
    },
    { concurrency: outboxBatchSizes.signal },
  );
  return more;
}
