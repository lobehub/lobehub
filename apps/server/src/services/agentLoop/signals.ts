import { Code, ConnectError } from '@connectrpc/connect';
import { and, eq, sql } from 'drizzle-orm';
import pMap from 'p-map';
import { z } from 'zod';

import { UserModel } from '@/database/models/user';
import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { emitAgentSignalSourceEvent } from '@/server/services/agentSignal';
import { AGENT_SIGNAL_DEFAULTS } from '@/server/services/agentSignal/constants';
import {
  isSelfLearningEnabledInPreference,
  primeAgentSignalUserGateCache,
} from '@/server/services/agentSignal/featureGate';
import { toAgentSignalTraceEvents } from '@/server/services/agentSignal/observability/traceEvents';

import { isCappedCompletionReason } from '../agentRuntime/completionReason';
import { connection, records } from './execution';
import type { LockedTurn } from './state';
import type { TerminalSignalEvent } from './traceArchive/manifest';
import { retentionDays } from './traceDestination';
import { assertStillAuthorized, readTurn } from './transaction';
import { acknowledge, claim, type Pending, retry } from './work';

type Delivery = Pending;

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
    (isCappedCompletionReason(state.finishReason) || state.finishReason === 'waiting_for_human')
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
  const store = records(db, row.id, BigInt(state.epoch));
  await store.write('signal', event.id, {
    kind: 'signal-started',
    timestamp,
    until: Date.now() + seconds * 1000,
  });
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
  if (!emission || emission.deduped || state.tracePolicy !== 'full') return;
  return events.parse(
    toAgentSignalTraceEvents({
      actions: emission.orchestration.actions,
      results: emission.orchestration.results,
      signals: emission.orchestration.emittedSignals,
      source: emission.source,
    }),
  );
}

function signalBinding({ row, state }: LockedTurn, id: string) {
  return JSON.stringify([
    'loop.signal.v1',
    state.deploymentId,
    row.id,
    id,
    state.epoch,
    state.generation,
    state.sealedSeq,
    state.tailMessageId ?? state.assistantMessageId,
  ]);
}
function retainedTrace({ row, state }: LockedTurn) {
  return (
    state.tracePolicy === 'full' &&
    row.createdAt.getTime() + retentionDays() * 86_400_000 > Date.now()
  );
}

async function deliverSignal(db: LobeChatDatabase, deployment: LoopDeployment, event: Delivery) {
  const turn = await readTurn(db, deployment, event.turnId);
  const { row, state } = turn;
  if (state.phase !== 'committed' || state.accessRevoked || state.agentShare || !state.agentSignals)
    return;
  const binding = signalBinding(turn, event.id);
  const retained = retainedTrace(turn);
  const store = records(db, row.id, BigInt(state.epoch));
  const prior = await store.get<Delivery['handoff'] | { kind: 'delivered' }>('signal', event.id);
  if (prior?.data?.kind === 'delivered') return;
  const discard = async () => {
    const pending = await store.get<{ kind: string }>('signal', event.id);
    if (pending && pending.data.kind !== 'delivered')
      await store.write('signal', event.id, { kind: 'delivered' }, pending.version);
  };
  const authorized = async (current: LockedTurn) => {
    try {
      await assertStillAuthorized(current);
      return true;
    } catch (error) {
      if (!(error instanceof ConnectError && error.code === Code.PermissionDenied)) throw error;
      await discard();
      return false;
    }
  };
  if (!(await authorized(turn))) return;
  event.handoff = prior?.data;
  let completionEvents: TerminalSignalEvent[];
  if (event.handoff?.kind === 'signal') {
    if (!retained) return discard();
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
      if (event.handoff.until > Date.now()) return false;
      if (!vault) return;
      completionEvents = [
        { type: 'loop.signal.unknown', timestamp: event.handoff.timestamp, data: {} },
      ];
    } else {
      const emitted = await emitCompletion(turn, event);
      if (!emitted || !vault) return;
      completionEvents = emitted;
    }
    const sealed = (
      await vault.encryptObject(Buffer.from(JSON.stringify(completionEvents)), binding)
    ).toString('base64');
    // Persist the short-lived encrypted result before handing it to Go.
    // A failed upload retries only publication, never the policy or model.
    await store.replace('signal', event.id, { kind: 'signal', sealed });
  }
  // The policy runs without a database lock. A revocation, deleted source
  // or expired retention window during that work invalidates the handoff.
  const current = await readTurn(db, deployment, event.turnId);
  if (
    current.state.phase !== 'committed' ||
    current.state.agentShare ||
    current.state.accessRevoked ||
    !current.state.agentSignals ||
    !retainedTrace(current) ||
    signalBinding(current, event.id) !== binding
  )
    return discard();
  if (!(await authorized(current))) return;
  await connection(db).trace.attachSignals({
    operationId: row.id,
    eventId: event.id,
    epoch: BigInt(state.epoch),
    resultJson: Buffer.from(JSON.stringify(completionEvents)),
  });
  await store.replace('signal', event.id, { kind: 'delivered' });
}

// Keep a slow policy or archive independent from wake, stop and settlement.
// A lost source invalidates the pending work, including any sealed result.
export async function drainSignals(db: LobeChatDatabase, deployment: LoopDeployment) {
  const batch = await claim(db, 'signal', 4, 120000);
  await pMap(
    batch,
    async (event) => {
      try {
        if ((await deliverSignal(db, deployment, event)) === false) {
          await retry(db, event);
          return;
        }
      } catch (error) {
        if (!(
          error instanceof ConnectError &&
          (error.code === Code.NotFound || error.code === Code.PermissionDenied)
        )) {
          await retry(db, event);
          console.warn('[AgentLoop] Completion signal deferred', { eventId: event.eventId });
          return;
        }
      }
      await acknowledge(db, event);
    },
    { concurrency: 4 },
  );
  return batch.length === 4;
}
