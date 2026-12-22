import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { agentLoopOutbox, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ViewService } from '@/server/modules/AgentLoop/proto/control_pb';
import { ContextService, DispatchService } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ControlService } from '@/server/modules/AgentLoop/proto/recovery_pb';
import { hostPhase } from '@/server/utils/loopHostObservation';

import {
  finalEventId,
  type LockedTurn,
  type LoopState,
  queueTimeoutMs,
  scopeKey,
  sha256,
} from './state';

export const childStartPrefix = 'child-start:';
export const childCancelPrefix = 'child-cancel:';

/** The dispatch and its recovery intent are written together. A child never
 * requires a streaming model or tool connection to stay open. */
export async function enqueueChild(turn: LockedTurn, actionId: string, cancel = false) {
  const { db, row, state } = turn;
  await db
    .insert(agentLoopOutbox)
    .values({
      acceptedSeq: state.acceptedSeq,
      deploymentId: state.deploymentId,
      eventId: (cancel ? childCancelPrefix : childStartPrefix) + actionId,
      generation: state.generation,
      kind: cancel ? 'child-cancel' : 'child-start',
      turnId: row.id,
    })
    .onConflictDoNothing();
}

export type OutboxEvent = {
  id: string;
  kind:
    | 'start'
    | 'stop'
    | 'command'
    | 'receipt'
    | 'resume'
    | 'final'
    | 'expire'
    | 'child-start'
    | 'child-complete'
    | 'child-cancel'
    | 'cancel-children'
    | 'legacy-queue'
    | 'external-usage'
    | 'settle'
    | 'hook'
    | 'signal'
    | 'followUp'
    | 'watch';
};

function connect(deployment: LoopDeployment) {
  return createConnectTransport({
    baseUrl: deployment.LOOP_WORKER_URL,
    defaultTimeoutMs: 5000,
    httpVersion: '1.1',
    interceptors: [
      (next) => async (request) => {
        request.header.set('Authorization', 'Bearer ' + deployment.LOOP_SERVICE_TOKEN);
        return next(request);
      },
    ],
    readMaxBytes: 8 * 1024 * 1024,
    useBinaryFormat: true,
  });
}

export function controlService(deployment: LoopDeployment) {
  return createClient(ControlService, connect(deployment));
}

export function viewService(deployment: LoopDeployment) {
  return createClient(ViewService, connect(deployment));
}

export function contextService(deployment: LoopDeployment) {
  return createClient(ContextService, connect(deployment));
}

export function pendingEvent(
  turnId: string,
  state: LoopState,
  kind: OutboxEvent['kind'],
  seq = state.acceptedSeq,
) {
  const eventId =
    kind === 'stop'
      ? [turnId, 'stop', state.claimId].join(':')
      : kind === 'legacy-queue'
        ? [turnId, kind, state.legacyQueue].join(':')
        : kind === 'final'
          ? finalEventId(turnId)
          : [turnId, kind, state.generation, seq].join(':');
  return {
    acceptedSeq: seq,
    deploymentId: state.deploymentId,
    eventId,
    generation: state.generation,
    kind,
    turnId,
  };
}

export function watchEvent(turnId: string, state: LoopState) {
  return {
    ...pendingEvent(turnId, state, 'watch'),
    eventId: turnId + ':watch:' + state.generation,
    nextAt: new Date(
      state.leaseUntilMs ?? Date.now() + (state.branchId ? queueTimeoutMs : 60 * 60_000),
    ),
  };
}

export async function enqueue(
  db: LobeChatDatabase,
  turnId: string,
  state: LoopState,
  kind: OutboxEvent['kind'],
  seq = state.acceptedSeq,
) {
  const event = pendingEvent(turnId, state, kind, seq);
  await db.insert(agentLoopOutbox).values(event).onConflictDoNothing();
  if (kind === 'start' || kind === 'resume') await scheduleWatch(db, turnId, state);
  return event.eventId;
}

export async function scheduleWatch(db: LobeChatDatabase, turnId: string, state: LoopState) {
  const event = watchEvent(turnId, state);
  await db
    .insert(agentLoopOutbox)
    .values(event)
    .onConflictDoUpdate({
      target: [agentLoopOutbox.deploymentId, agentLoopOutbox.eventId],
      set: { nextAt: event.nextAt },
    });
}

export async function acknowledge(db: LobeChatDatabase, event: Pick<OutboxEvent, 'id'>) {
  await db
    .update(agentLoopOutbox)
    .set({ ackAt: new Date() })
    .where(eq(agentLoopOutbox.id, event.id));
}

/** An acknowledged wake confirms durable queueing. Only Acquire may move the epoch. */
export async function deliver(db: LobeChatDatabase, deployment: LoopDeployment, eventId: string) {
  const [event] = await db
    .select({
      id: agentLoopOutbox.id,
      turnId: agentLoopOutbox.turnId,
      eventId: agentLoopOutbox.eventId,
      kind: agentLoopOutbox.kind,
      acceptedSeq: agentLoopOutbox.acceptedSeq,
      generation: agentLoopOutbox.generation,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
      routeVersion: sql<string | null>`${agentOperations.metadata}->'loop'->>'gatewayRouteVersion'`,
    })
    .from(agentLoopOutbox)
    .innerJoin(agentOperations, eq(agentOperations.id, agentLoopOutbox.turnId))
    .where(
      and(
        eq(agentLoopOutbox.deploymentId, deployment.LOOP_DEPLOYMENT_ID),
        eq(agentLoopOutbox.eventId, eventId),
        isNull(agentLoopOutbox.ackAt),
      ),
    );
  if (
    !event ||
    event.kind === 'repair' ||
    event.kind === 'control' ||
    event.kind === 'snapshot' ||
    event.kind === 'archive' ||
    event.kind === 'published' ||
    event.kind === 'session' ||
    event.kind === 'deadline' ||
    event.kind === 'admission' ||
    event.kind === 'purge' ||
    event.kind === 'hook' ||
    event.kind === 'signal' ||
    event.kind === 'child-start' ||
    event.kind === 'child-complete' ||
    event.kind === 'child-cancel' ||
    event.kind === 'cancel-children' ||
    event.kind === 'watch' ||
    event.kind === 'legacy-queue' ||
    event.kind === 'external-usage' ||
    event.kind === 'settle' ||
    event.kind === 'followUp'
  )
    return;
  const client = createClient(DispatchService, connect(deployment));
  try {
    const receipt = await hostPhase('turn.wake', () =>
      client.wake({
        acceptedSeq: BigInt(event.acceptedSeq),
        turnId: event.turnId,
        eventId: event.eventId,
        generation: BigInt(event.generation),
        kind: event.kind,
        workspaceKey: event.routeVersion ? sha256(scopeKey(event)) : undefined,
        // Turns accepted by stage one predate negotiated routes.
        routeVersion: BigInt(event.routeVersion ?? '1'),
        finalEventId: event.kind === 'final' ? event.eventId : undefined,
      }),
    );
    if (receipt.acceptedSeq >= BigInt(event.acceptedSeq)) return acknowledge(db, event);
  } catch {
    // The durable outbox will retry without changing the event identity.
  }
  console.warn('[AgentLoop] Wake deferred', { eventId });
}
