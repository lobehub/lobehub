import { randomUUID } from 'node:crypto';

import { TRPCError } from '@trpc/server';
import debug from 'debug';

import type { LobeChatDatabase } from '@/database/type';
import { resolveAgentSender } from '@/server/services/aiAgent/agentSenderResolver';
import {
  AgentRelayHopLimitError,
  assertAgentRelayHop,
} from '@/server/services/aiAgent/sourceAttribution';
import { turnFollowUps } from '@/server/services/goAgentRuntime/turn/followUps';
import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { redisService } from '@/server/services/redis';
import {
  type SteerQueueScope,
  SteerQueueWriteUnknownError,
} from '@/server/services/redis/steerQueue';

import { cancelHeteroDelivery } from './heteroCancelSteer';
import type { QueuedFollowUp, QueuedFollowUpRequest } from './index';
import { completedNormally, findOwnLiveRuns, isRunAlive } from './liveRuns';

const log = debug('lobe-server:steer-queue');

/**
 * Who is queueing. Callers authorize the agent and the conversation before
 * calling in; these helpers only run the queue protocol.
 */
export interface FollowUpQueueContext {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}

export interface QueueFollowUpParams {
  audit?: QueuedFollowUp['audit'];
  /**
   * Queue only behind this run. When the newest own live run on the surface
   * is another one, nothing is stored and the result is `idle`.
   */
  behindOperationId?: string;
  composer?: QueuedFollowUp['composer'];
  /** The Follow-up behavior it was sent with, when not the user's setting. */
  followUpMode?: QueuedFollowUp['followUpMode'];
  /** Client-minted entry id; a retry with the same id appends at most once. */
  id?: string;
  /** The fresh-send request, already folded and stripped of branch-only fields. */
  request: QueuedFollowUpRequest;
  scope: SteerQueueScope;
  /** Another agent queueing through `lh topic send`; resolved into the sender now. */
  sourceOperationId?: string;
}

export type QueueFollowUpResult =
  | { queued: false; reason: 'full' | 'idle' | 'unavailable' }
  | { id: string; length: number; queued: true; state: 'delivering' | 'queued' | 'taken' };

type Behind = Pick<QueueFollowUpParams, 'behindOperationId' | 'scope'>;

async function queueBehindTurn(
  ctx: FollowUpQueueContext,
  params: Behind,
  turnId: string,
  entry: QueuedFollowUp,
): Promise<QueueFollowUpResult> {
  const { behindOperationId, scope } = params;
  const followUps = turnFollowUps(ctx.db);
  // Nobody runs that turn any more. The message starts the next run, which ends it.
  if (!followUps) return { queued: false, reason: 'idle' };
  const outcome = await followUps.queue(turnId, entry, scope);
  if (outcome === 'unknown')
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Queue unavailable' });
  if (outcome === 'ended') {
    // Somebody may have started the next turn already.
    const [newest] = behindOperationId ? [] : await findOwnLiveRuns(ctx, scope);
    if (newest && newest !== turnId) return storeFollowUp(ctx, params, newest, entry);
    return { queued: false, reason: 'idle' };
  }
  if (outcome !== 'queued') return { queued: false, reason: outcome };

  // The turn may have finished just before the message came into the queue.
  if (
    !(await isRunAlive(ctx, ctx.userId, turnId)) &&
    (await completedNormally(ctx, ctx.userId, turnId))
  ) {
    const { AiAgentService } = await import('@/server/services/aiAgent');
    await new AiAgentService(ctx.db, ctx.userId, {
      workspaceId: ctx.workspaceId ?? undefined,
    }).startQueuedFollowUp({ operationId: turnId, scope });
  }
  return { id: entry.id, length: 1, queued: true, state: 'queued' };
}

async function storeFollowUp(
  ctx: FollowUpQueueContext,
  params: Behind,
  behindOperationId: string,
  entry: QueuedFollowUp,
): Promise<QueueFollowUpResult> {
  if (isTurn(behindOperationId)) return queueBehindTurn(ctx, params, behindOperationId, entry);
  const { scope } = params;

  let length: Awaited<ReturnType<typeof redisService.steerQueue.append>>;
  try {
    length = await redisService.steerQueue.append(scope, entry, behindOperationId);
  } catch (error) {
    if (!(error instanceof SteerQueueWriteUnknownError)) throw error;
    // Neither "queued" nor "send directly" is safe to answer; the client
    // retries with the same entry id, which appends at most once.
    throw new TRPCError({ cause: error, code: 'SERVICE_UNAVAILABLE', message: error.message });
  }
  // Taken back after its command failed: definitely not stored.
  if (length === 'notStored') return { queued: false, reason: 'unavailable' };
  // Redis is a deployment requirement, so no client is an outage: an earlier
  // try of this id may have been stored. Unknown — the client keeps it the
  // server's and retries the same id.
  if (length === undefined)
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Queue unavailable' });
  if (length === 'full') return { queued: false, reason: 'full' };
  // A retry of a write that landed and was already taken by its run: it is
  // on its way, so the client must not send it again.
  if (length === 'taken') return { id: entry.id, length: 0, queued: true, state: 'taken' };

  // The run may have ended between the check above and the append, after its
  // drain: then nothing would ever start this entry. Take it back and let the
  // client send it. If the take-back loses, a drain already started it.
  if (
    !(await isRunAlive(
      { db: ctx.db, workspaceId: ctx.workspaceId },
      ctx.userId,
      behindOperationId,
    )) &&
    (await redisService.steerQueue.remove(scope, entry.id))
  )
    return { queued: false, reason: 'idle' };

  log(
    'append: topic=%s thread=%s id=%s length=%d',
    scope.topicId,
    scope.threadId,
    entry.id,
    length,
  );
  return { id: entry.id, length, queued: true, state: 'queued' };
}

/**
 * Queue a follow-up behind the newest own live run on the conversation.
 *
 * `queued: false` means nothing was stored and the caller should send the
 * message itself: no own run is live (`idle`), the queue is at its bound
 * (`full`), or the follow-up could not be stored (`unavailable`). A
 * `SERVICE_UNAVAILABLE` error means the outcome is unknown: retry with the
 * same `id`.
 */
export const queueFollowUp = async (
  ctx: FollowUpQueueContext,
  params: QueueFollowUpParams,
): Promise<QueueFollowUpResult> => {
  const { scope, sourceOperationId, request } = params;

  // A retry of an append whose answer was lost: what the server already holds
  // decides, before liveness — the run may have ended since, but the entry is
  // still delivered (or was), so the client must never send it too.
  if (params.id) {
    const state = await redisService.steerQueue.entryState(scope, params.id);
    // Redis cannot be read: an earlier try may be stored, and the run may
    // have ended since — neither "queued" nor "send directly".
    if (!state) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Queue unavailable' });
    if (state === 'queued') return { id: params.id, length: 1, queued: true, state: 'queued' };
    if (state === 'delivering' || state === 'taken')
      return { id: params.id, length: 0, queued: true, state };
    const given = await turnFollowUps(ctx.db)?.given(scope, params.id);
    if (given)
      return { id: params.id, length: given === 'queued' ? 1 : 0, queued: true, state: given };
  }
  const liveRuns = await findOwnLiveRuns({ db: ctx.db, workspaceId: ctx.workspaceId }, scope);
  if (liveRuns.length === 0) return { queued: false, reason: 'idle' };
  // More than one run can look live: a finished run keeps its row `running`
  // until its last step commits, and thread starts are not serialized. The
  // user types behind the newest one (the list is newest first); an older
  // run that ends later leaves entries bound to a live run alone.
  const [behindOperationId] = liveRuns;
  if (params.behindOperationId && params.behindOperationId !== behindOperationId) {
    return { queued: false, reason: 'idle' };
  }

  // Resolved now, while the sending run is still in flight to vouch for it:
  // the follow-up usually starts after that run has settled.
  const agentSender =
    sourceOperationId && request.agentId
      ? await resolveAgentSender(
          { db: ctx.db, userId: ctx.userId, workspaceId: ctx.workspaceId },
          { destinationAgentId: request.agentId, sourceOperationId },
        )
      : undefined;
  try {
    assertAgentRelayHop(agentSender);
  } catch (error) {
    if (!(error instanceof AgentRelayHopLimitError)) throw error;
    throw new TRPCError({ cause: error, code: 'TOO_MANY_REQUESTS', message: error.message });
  }

  const entry: QueuedFollowUp = {
    agentSender,
    audit: params.audit,
    composer: params.composer,
    createdAt: Date.now(),
    ...(params.followUpMode && { followUpMode: params.followUpMode }),
    id: params.id ?? randomUUID(),
    request,
    userId: ctx.userId,
  };

  return storeFollowUp(ctx, params, behindOperationId, entry);
};

export interface ListedFollowUp {
  createdAt: number;
  delivering: boolean;
  editorData?: Record<string, unknown>;
  fileIds?: string[];
  filesPreview?: Record<string, unknown>[];
  followUpMode?: QueuedFollowUp['followUpMode'];
  id: string;
  mentionedAgents?: QueuedFollowUpRequest['mentionedAgents'];
  prompt: string;
  selectedSkillIds?: QueuedFollowUpRequest['selectedSkillIds'];
  selectedToolIds?: QueuedFollowUpRequest['selectedToolIds'];
}

/**
 * The caller's follow-ups on a conversation that are not delivered yet, oldest
 * first. `delivering` ones were taken by a run that has not confirmed them:
 * they are withdrawn only by taking them back from the agent ({@link withdrawFollowUp}),
 * and come back as waiting should the delivery fail.
 */
export const listFollowUps = async (
  { db }: Pick<FollowUpQueueContext, 'db'>,
  scope: SteerQueueScope,
): Promise<ListedFollowUp[]> => {
  let snapshot: { delivering: QueuedFollowUp[]; waiting: QueuedFollowUp[] };
  let held: QueuedFollowUp[];
  try {
    // The turn first: what it gives back meanwhile is in the queue then.
    held = (await turnFollowUps(db)?.held(scope)) ?? [];
    snapshot = await redisService.steerQueue.snapshot<QueuedFollowUp>(scope);
  } catch (error) {
    // Unknown, not empty: a client must keep what it shows as queued.
    throw new TRPCError({
      cause: error,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Queue unavailable',
    });
  }
  const { delivering, waiting } = snapshot;
  const own = (entry: QueuedFollowUp) => entry.userId === scope.userId && !entry.externalOrigin;
  const waitingIds = new Set(waiting.map((entry) => entry.id));
  const queuedIds = new Set([...waiting, ...delivering].map((entry) => entry.id));
  return [
    ...held
      .filter((entry) => own(entry) && !queuedIds.has(entry.id))
      .map((entry) => ({ entry, delivering: false })),
    ...waiting.filter(own).map((entry) => ({ entry, delivering: false })),
    // An entry returned to the queue mid-read is listed once, as waiting.
    ...delivering
      .filter((entry) => own(entry) && !waitingIds.has(entry.id))
      .map((entry) => ({ entry, delivering: true })),
  ]
    .sort((a, b) => a.entry.createdAt - b.entry.createdAt)
    .map(({ entry, delivering: isDelivering }) => ({
      createdAt: entry.createdAt,
      delivering: isDelivering,
      editorData: entry.composer?.editorData,
      fileIds: entry.request.fileIds,
      filesPreview: entry.composer?.filesPreview,
      ...(entry.followUpMode && { followUpMode: entry.followUpMode }),
      id: entry.id,
      mentionedAgents: entry.request.mentionedAgents,
      prompt: entry.request.prompt,
      selectedSkillIds: entry.request.selectedSkillIds,
      selectedToolIds: entry.request.selectedToolIds,
    }));
};

/**
 * Withdraw a queued follow-up, in one step with reading where it is:
 * `removed`, or why not — `delivering` (a run took it and has not settled; it
 * may still come back), `taken` (delivered) or `absent` (never stored). The
 * queue is the caller's own, so only their follow-ups can be withdrawn.
 */
export const removeFollowUp = async (scope: SteerQueueScope, id: string) => {
  const state = await redisService.steerQueue.entryState(scope, id, { remove: true });
  // Without Redis nothing is known: it may still be delivered, so it must
  // neither read as withdrawn nor be resent.
  if (!state) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Queue unavailable' });
  return { removed: state === 'removed', state };
};

export const withdrawFollowUp = async (
  ctx: Pick<FollowUpQueueContext, 'db' | 'workspaceId'>,
  scope: SteerQueueScope,
  id: string,
  options: { cancelDelivery?: boolean } = {},
) => {
  const result = await removeFollowUp(scope, id);
  if (result.state === 'removed') await turnFollowUps(ctx.db)?.withdrawn(scope, id);
  if (result.state === 'absent') {
    const state = await turnFollowUps(ctx.db)?.takeBack(scope, id);
    if (state) return { removed: state === 'removed', state };
  }
  if (result.state !== 'delivering' || !options.cancelDelivery) return result;
  if (!(await cancelHeteroDelivery(ctx, scope, id))) return result;
  return { removed: true, state: 'removed' as const };
};
