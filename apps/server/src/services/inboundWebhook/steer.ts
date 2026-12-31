import { createHash } from 'node:crypto';

import type {
  ExternalOriginMetadata,
  InboundWebhookChannelDelivery,
  InboundWebhookChannelRoute,
  InboundWebhookDeliveryPlanSnapshot,
  UserInterventionConfig,
} from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import type { InboundWebhookView } from '@/database/models/inboundWebhook';
import type { AgentOperationItem } from '@/database/schemas';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { AgentRuntimeCoordinator } from '@/server/modules/AgentRuntime/AgentRuntimeCoordinator';
import type { QueuedFollowUp } from '@/server/services/aiAgent/steerQueue';
import { appendBoundFollowUp } from '@/server/services/aiAgent/steerQueue/append';
import { canJoinRunningTurn } from '@/server/services/aiAgent/steerQueue/inject';
import { findOwnLiveRuns, isRunAlive } from '@/server/services/aiAgent/steerQueue/liveRuns';
import { readWrittenFollowUps } from '@/server/services/aiAgent/steerQueue/written';
import { turnFollowUps } from '@/server/services/goAgentRuntime/turn/followUps';
import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { redisService } from '@/server/services/redis';

import { webhookRouteDigest } from './routeGrant';
import {
  readSteeredClaims,
  releaseWebhookSignalClaim,
  renewWebhookSignalClaim,
  settleWebhookSignals,
  type WebhookSignalClaim,
} from './wakeClaim';

/**
 * Batches of one group a live run may hold before it takes them in. More wait and go as one: the
 * run reads them all at once anyway, and the queue is shared with what the user types.
 */
export const MAX_WAITING_STEERS_PER_GROUP = 5;

const CHECK_MIN_SECONDS = 10;
const CHECK_MAX_SECONDS = 300;

/** When to look again whether a run took a batch in: soon at first, later the longer it runs. */
export const steerCheckDelay = (claim: WebhookSignalClaim) =>
  Math.round(
    Math.min(
      CHECK_MAX_SECONDS,
      Math.max(CHECK_MIN_SECONDS, (Date.now() - (claim.steer?.at ?? Date.now())) / 10_000),
    ),
  );

/** One entry per claim, so handing the same batch over again never delivers it twice. */
const entryIdOf = ({ token }: WebhookSignalClaim) => `webhook-${token}`;

const scopeOf = (claim: WebhookSignalClaim, topicId: string) => ({
  topicId,
  userId: claim.row.userId,
});

export const NO_TARGETS = 'none';

/**
 * The Channel targets of a webhook, as one value ({@link NO_TARGETS} without any). A run takes its report
 * hook, its delivery instructions and its route grant from them at its start.
 */
export const channelTargetsOf = (
  row: InboundWebhookView,
  delivery: InboundWebhookChannelDelivery | undefined,
  routes: InboundWebhookChannelRoute[],
): string =>
  delivery || routes.length
    ? createHash('sha256')
        .update(
          JSON.stringify([
            row.id,
            delivery?.channelId,
            delivery?.threadId,
            routes.map(webhookRouteDigest).sort(),
          ]),
        )
        .digest('hex')
    : NO_TARGETS;

const operationsOf = (db: LobeChatDatabase, { row }: WebhookSignalClaim) =>
  new AgentOperationModel(db, row.userId, row.workspaceId ?? undefined);

/** Writes down where a run this webhook started reports, for the batches that may join it. */
export const recordChannelTargets = async (
  db: LobeChatDatabase,
  claim: WebhookSignalClaim,
  operationId: string,
  channelTargets: string,
) => {
  await operationsOf(db, claim)
    .mergeMetadata(operationId, { webhookChannelTargets: channelTargets })
    // Later batches wait for the end of the run then.
    .catch((error) => console.error('[inboundWebhook:steer] Recording targets failed', error));
};

/**
 * Asked before anything is queued: a run that cannot take the batch in would end early for it
 * (TypeScript engine), or keep it until the end. The run asks again when it reads the queue.
 */
const canJoin = async (db: LobeChatDatabase, operationId: string, entry: QueuedFollowUp) => {
  // Without a queue nobody could tell later whether the run took the batch in.
  if (!(await redisService.steerQueue.isAvailable())) return false;
  if (isTurn(operationId)) return !!(await turnFollowUps(db)?.couldJoin(operationId, entry));
  // A CLI agent (Claude Code, Codex) has no state here; its session takes any text.
  const state = await new AgentRuntimeCoordinator().loadAgentState(operationId);
  return !state || canJoinRunningTurn(entry, state);
};

/**
 * A run that answers only in its conversation: one a person started, or one from before triggers.
 * Not one with hooks: in the Topic of a Task, what it says at its end becomes the Task's result.
 */
const isRunOfPerson = ({ metadata, trigger }: AgentOperationItem) =>
  (!trigger || trigger === RequestTrigger.Chat) && !(metadata?._hooks as unknown[])?.length;

/**
 * Where a run reports, or undefined when a batch must not join it. Only known kinds of runs count:
 * any other can answer elsewhere (a bot in its chat, a Channel, a Task) or have tools of its caller (the
 * Runs and Responses APIs), none of which the webhook's own run would reach.
 */
const targetsOfRun = (run?: AgentOperationItem | null): string | undefined => {
  // Written down by the webhook or event that started the run. Until then, and for one that did not,
  // its trigger is not one of a person's run.
  const written = run?.metadata?.webhookChannelTargets;
  if (typeof written === 'string') return written;
  return run && isRunOfPerson(run) ? NO_TARGETS : undefined;
};

export interface WebhookSteerRequest {
  /**
   * Where its results go ({@link channelTargetsOf}). Only a run this webhook started with the same
   * targets reports there: not one a person started, nor one from before the targets were edited.
   */
  channelTargets: string;
  /** Recorded with the batch, for the delivery log. */
  deliveryPlan: InboundWebhookDeliveryPlanSnapshot;
  externalOrigin: ExternalOriginMetadata;
  prompt: string;
  topicId: string;
  trigger: RequestTrigger;
  userInterventionConfig: UserInterventionConfig;
}

/**
 * Hand a claimed batch to the run that is live in its Topic, which reads it before its next model
 * call. The signals stay `pending`, marked with the run, until {@link settleSteeredClaims} sees
 * that the run took them in. The entry is join-only: a run that ends first never turns it into a
 * turn without the webhook's settings, it comes back here instead.
 *
 * - `steered`: the run has it, or may have it.
 * - `idle`: no run of the owner is live; start one.
 * - `busy`: a run is live that cannot take it in; try later.
 */
export const steerIntoLiveRun = async (
  db: LobeChatDatabase,
  claim: WebhookSignalClaim,
  request: WebhookSteerRequest,
): Promise<'busy' | 'idle' | 'steered'> => {
  const { row } = claim;
  const { topicId } = request;
  const ctx = { db, userId: row.userId, workspaceId: row.workspaceId };
  const scope = scopeOf(claim, topicId);
  const [operationId] = await findOwnLiveRuns(ctx, scope);
  if (!operationId) return 'idle';
  // Both ways: a webhook without targets must not speak in a run that posts to another's Channel.
  const run = await operationsOf(db, claim).findById(operationId);
  if (targetsOfRun(run) !== request.channelTargets) return 'busy';

  const entry: QueuedFollowUp = {
    createdAt: Date.now(),
    externalOrigin: request.externalOrigin,
    followUpMode: 'steer',
    id: entryIdOf(claim),
    joinOnly: true,
    request: {
      agentId: row.agentId,
      appContext: { topicId },
      prompt: request.prompt,
      trigger: request.trigger,
      userInterventionConfig: request.userInterventionConfig,
    },
    userId: row.userId,
  };
  if (!(await canJoin(db, operationId, entry))) return 'busy';

  // Written down first: a crash after the append must not start the same batch a second time.
  claim.steer = { at: Date.now(), deliveryPlan: request.deliveryPlan, operationId, topicId };
  if (!(await renewWebhookSignalClaim(db, claim))) {
    claim.steer = undefined;
    return 'busy';
  }
  const outcome = await appendBoundFollowUp(ctx, operationId, { entry, scope }).catch((error) => {
    console.error('[inboundWebhook:steer] Handing a batch to a run failed', row.id, error);
    return 'unknown' as const;
  });
  if (outcome === 'queued' || outcome === 'unknown') return 'steered';

  claim.steer = undefined;
  return outcome === 'ended' && (await renewWebhookSignalClaim(db, claim)) ? 'idle' : 'busy';
};

const GIVE_BACK_MS = 10 * 60_000;

const endedLongAgo = async (db: LobeChatDatabase, operationId: string) => {
  const [operation] = await db
    .select({ completedAt: agentOperations.completedAt })
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId))
    .limit(1);
  const endedAt = operation?.completedAt;
  return !operation || (!!endedAt && Date.now() - endedAt.getTime() > GIVE_BACK_MS);
};

/** What became of a batch a run was given: `lost` ones are free to start a run of their own. */
const fateOf = async (
  db: LobeChatDatabase,
  claim: WebhookSignalClaim,
): Promise<'delivered' | 'lost' | 'waiting'> => {
  const { row } = claim;
  const { operationId, topicId } = claim.steer!;
  const scope = scopeOf(claim, topicId);
  const id = entryIdOf(claim);
  // Asked before the queue is read: what a run did up to its end is there then.
  const alive = await isRunAlive({ db, workspaceId: row.workspaceId }, row.userId, operationId);
  const followUps = isTurn(operationId) ? turnFollowUps(db) : undefined;
  const state = await redisService.steerQueue.entryState(scope, id, { remove: !alive });
  if (state === 'taken') return 'delivered';
  // Unknown without Redis; being delivered, it is taken or comes back.
  if (!state || state === 'delivering') return 'waiting';
  if (state === 'removed') return 'lost';
  if (alive) {
    if (state === 'queued') return 'waiting';
    // Go answers the same for a message it holds and one it has read; the conversation tells.
    if (followUps && (await readWrittenFollowUps(db, scope, [id])).has(id)) return 'delivered';
    const given = await followUps?.given(scope, id);
    if (given === 'taken') return 'delivered';
    return given ? 'waiting' : 'lost';
  }
  const taken = await followUps?.takeBack(scope, id);
  if (taken === 'taken') return 'delivered';
  // The turn gives back what it left shortly after its end. One that never does lost it.
  return taken === 'delivering' && !(await endedLongAgo(db, operationId)) ? 'waiting' : 'lost';
};

/**
 * Settle the batches runs took in, and free those whose run ended without them.
 *
 * @returns every batch by what became of it
 */
export const settleSteeredClaims = async (
  db: LobeChatDatabase,
  row: WebhookSignalClaim['row'],
): Promise<Record<'delivered' | 'lost' | 'waiting', WebhookSignalClaim[]>> => {
  const claims: Record<'delivered' | 'lost' | 'waiting', WebhookSignalClaim[]> = {
    delivered: [],
    lost: [],
    waiting: [],
  };
  for (const claim of await readSteeredClaims(db, row)) {
    const fate = await fateOf(db, claim).catch((error) => {
      console.error('[inboundWebhook:steer] Checking a batch failed', row.id, error);
      return 'waiting' as const;
    });
    claims[fate].push(claim);
    if (fate === 'delivered')
      await settleWebhookSignals(db, claim, claim.batch, 'processed', 'steered_into_run', {
        deliveryPlan: claim.steer!.deliveryPlan,
        operationId: claim.steer!.operationId,
        steered: true,
        topicId: claim.steer!.topicId,
      });
    if (fate === 'lost') await releaseWebhookSignalClaim(db, claim, true);
  }
  return claims;
};
