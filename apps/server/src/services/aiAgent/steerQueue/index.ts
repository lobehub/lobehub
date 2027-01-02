import { createHash, randomUUID } from 'node:crypto';

import { isGoOperation } from '@lobechat/const/operationId';
import type {
  AgentSenderMetadata,
  ComposerUserMessage,
  ExternalOriginMetadata,
  FollowUpBehavior,
  MessageMetadata,
} from '@lobechat/types';
import {
  COMPOSER_USER_MESSAGE_METADATA_KEYS,
  mergeMcpAppSource,
  toComposerUserMessage,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { MessageModel } from '@/database/models/message';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { foldLegacyUserMessageFields } from '@/server/routers/lambda/aiAgent/execSchemas';
import { assertCanUseAgentRunConversation } from '@/server/routers/lambda/aiAgent/guards';
import { redisService } from '@/server/services/redis';
import {
  type SteerQueueEntry,
  type SteerQueueScope,
  SteerQueueUnavailableError,
} from '@/server/services/redis/steerQueue';

import { type ComposerRunContext, type ComposerRunRequest, startComposerRun } from '../composerRun';
import { followUpsSentAt } from '../sentAt';
import {
  createFollowUpModeResolver,
  entryFollowUpMode,
  takeLeadingSteers,
} from './entryFollowUpMode';
import { readEndedRuns } from './leftBehind';
import { completedNormally, findOwnLiveRuns } from './liveRuns';
import { unwrittenFollowUps } from './written';

const log = debug('lobe-server:steer-queue');

/**
 * The part of a composer send a queued follow-up keeps: a fresh message typed
 * into a running conversation. Resume, regenerate and supersede fields have no
 * meaning for a turn that starts later, so they are never stored.
 */
export type QueuedFollowUpRequest = Omit<
  ComposerRunRequest,
  | 'autoStart'
  | 'clientOperations'
  | 'existingMessageIds'
  | 'includeFinalState'
  | 'parentMessageId'
  | 'queuedSuccessor'
  | 'replacesOperationId'
  | 'requireDevice'
  | 'resumeApproval'
  | 'resumeApprovals'
  | 'resumeToolResult'
  | 'sourceOperationId'
  | 'steer'
  | 'title'
>;

export interface QueuedFollowUp extends SteerQueueEntry {
  /**
   * The sending agent, when another agent queued this (`lh topic send` into a
   * busy conversation). Resolved by the server when it was queued: by the time
   * the follow-up starts, the sending run has usually settled and can no longer
   * vouch for it.
   */
  agentSender?: AgentSenderMetadata;
  /** Server-derived provenance of the request that queued it. */
  audit?: { clientIp?: string; userAgent?: string };
  /**
   * The composer state the follow-up was sent from, opaque to the server, so a
   * client that reloads can show and resend it exactly as typed (selections,
   * mentions). Never used to run it.
   */
  composer?: { editorData?: Record<string, unknown>; filesPreview?: Record<string, unknown>[] };
  /**
   * The outside event the server queued this for (a webhook call), set by the
   * server only. It keeps its source on the message, never merges with what the
   * user typed, and is not listed among the user's own follow-ups.
   */
  externalOrigin?: ExternalOriginMetadata;
  /**
   * The Follow-up behavior it was sent with, when not the owner's setting
   * (Cmd/Ctrl+Enter sends with the opposite one). Unset: the setting decides.
   */
  followUpMode?: FollowUpBehavior;
  request: QueuedFollowUpRequest;
  /**
   * Queued by a parent agent for its running `callSubAgent` child (see
   * `queueSubAgentSteer`), so it is written for exactly that run: it joins the
   * child's turn as it is, whatever device or executor settings the run has.
   */
  subAgentSteer?: boolean;
  /** Who queued it; only the run owner's own follow-ups are started for them. */
  userId: string;
}

const uniq = <T>(items: T[]) => [...new Set(items)];

/**
 * Every follow-up's attached content is kept, in queue order. Rich text belongs
 * to one message's text, so it survives only when a single follow-up is sent:
 * a merged send's text is the joined prompts.
 */
const mergeComposerUserMessages = (
  messages: (ComposerUserMessage | undefined)[],
): ComposerUserMessage | undefined => {
  const metadata: Record<string, unknown> = {};
  for (const key of COMPOSER_USER_MESSAGE_METADATA_KEYS) {
    if (key === 'mcpAppSource') continue;
    const values = messages.flatMap((message): unknown[] => message?.metadata?.[key] ?? []);
    if (values.length) metadata[key] = values;
  }
  const mcpAppSource = mergeMcpAppSource(
    messages.map((message) => message?.metadata?.mcpAppSource),
  );
  if (mcpAppSource) metadata.mcpAppSource = mcpAppSource;
  const editorData = messages.length === 1 ? messages[0]?.editorData : undefined;

  return toComposerUserMessage({ editorData, metadata: metadata as MessageMetadata });
};

/**
 * Fold every waiting follow-up into one request, the way the client merges its
 * own queue: the texts in queue order, every attachment and selection kept.
 * The newest entry decides the run settings (model, device, approvals), since
 * that is what the user last had selected when they queued.
 */
export const mergeQueuedFollowUps = (entries: QueuedFollowUp[]): QueuedFollowUpRequest => {
  const sorted = [...entries].sort((a, b) => a.createdAt - b.createdAt);
  const latest = sorted.at(-1)!.request;

  const fileIds = uniq(sorted.flatMap((entry) => entry.request.fileIds ?? []));
  const selectedSkillIds = uniq(sorted.flatMap((entry) => entry.request.selectedSkillIds ?? []));
  const selectedToolIds = uniq(sorted.flatMap((entry) => entry.request.selectedToolIds ?? []));
  const mentionedAgents = [
    ...new Map(
      sorted.flatMap((entry) => entry.request.mentionedAgents ?? []).map((a) => [a.id, a]),
    ).values(),
  ];

  return {
    ...latest,
    // Client-minted row ids belong to one optimistic send; a merged send
    // creates rows none of the queued sends announced.
    clientIds: sorted.length === 1 ? latest.clientIds : undefined,
    fileIds: fileIds.length ? fileIds : undefined,
    mentionedAgents: mentionedAgents.length ? mentionedAgents : undefined,
    prompt: sorted.map((entry) => entry.request.prompt).join('\n\n'),
    selectedSkillIds: selectedSkillIds.length ? selectedSkillIds : undefined,
    selectedToolIds: selectedToolIds.length ? selectedToolIds : undefined,
    userMessage: mergeComposerUserMessages(sorted.map((entry) => entry.request.userMessage)),
  };
};

const senderKey = (entry: QueuedFollowUp) =>
  entry.externalOrigin
    ? `external|${entry.externalOrigin.provider}|${entry.externalOrigin.resourceId}`
    : entry.agentSender
      ? [entry.agentSender.agentId, entry.agentSender.topicId, entry.agentSender.threadId].join('|')
      : '';

/**
 * Split off the leading follow-ups that share one author — the person, or one
 * sending agent's conversation. Merged follow-ups become one user message with
 * one author, so an agent's message must not be folded into the person's (it
 * would read as typed by them) nor into another agent's (the reply would go to
 * only one of them). The rest wait for the next turn.
 */
export const takeSameSenderFollowUps = (
  entries: QueuedFollowUp[],
): {
  agentSender?: AgentSenderMetadata;
  externalOrigin?: ExternalOriginMetadata;
  rest: QueuedFollowUp[];
  taken: QueuedFollowUp[];
} => {
  const sorted = [...entries].sort((a, b) => a.createdAt - b.createdAt);
  if (sorted.length === 0) return { rest: [], taken: [] };
  const key = senderKey(sorted[0]);
  const firstOther = sorted.findIndex((entry) => senderKey(entry) !== key);
  const taken = firstOther === -1 ? sorted : sorted.slice(0, firstOther);

  return {
    agentSender: sorted[0].agentSender,
    externalOrigin: sorted[0].externalOrigin,
    rest: sorted.slice(taken.length),
    taken,
  };
};

/** Guard outcomes that mean the user may no longer start this turn. */
const DENIED_CODES = new Set<TRPCError['code']>(['FORBIDDEN', 'NOT_FOUND']);

/**
 * A drained batch: the follow-ups a run took, held in Redis under `drainId`
 * until the run acknowledges or returns them (see `steerQueue.settle`).
 */
export interface DrainedFollowUps {
  drainId: string;
  entries: QueuedFollowUp[];
}

/**
 * Some or all drained follow-ups did not go anywhere: put them back at the
 * head of the queue, unbound. Never throws — if Redis cannot be reached the
 * batch goes back on its own once its lease lapses.
 */
export const returnFollowUps = async (
  scope: SteerQueueScope,
  drained: Pick<DrainedFollowUps, 'drainId'>,
  entries: QueuedFollowUp[],
  reason: unknown,
) => {
  if (entries.length === 0) return;
  console.error(
    '[steerQueue] %d queued follow-ups go back to the queue: %O',
    entries.length,
    reason,
  );
  await redisService.steerQueue
    .settle(
      scope,
      drained.drainId,
      entries.map((entry) => entry.id),
    )
    .catch((error) => {
      console.error(
        '[steerQueue] returning %d follow-ups for topic %s failed; they return when batch %s lapses: %O',
        entries.length,
        scope.topicId,
        drained.drainId,
        error,
      );
    });
};

/**
 * The drained batch reached its destination (or was dropped): acknowledge it.
 * Never throws — an unacknowledged batch lapses back into the queue, which
 * would only redeliver it.
 */
export const ackFollowUps = async (
  scope: SteerQueueScope,
  drained: Pick<DrainedFollowUps, 'drainId'>,
) => {
  await redisService.steerQueue.settle(scope, drained.drainId).catch((error) => {
    console.error('[steerQueue] acknowledging batch %s failed: %O', drained.drainId, error);
  });
};

/**
 * Take the follow-ups `operationId` owns — queued behind it, returned unbound
 * after a failed delivery, or orphaned by a run that ended while Redis was out
 * of reach — into a drained batch. Another live run on the surface keeps its
 * own. The queue is the run owner's (the scope carries their user id); a
 * foreign entry is never acted on under this user's authority if one got here.
 *
 * A drain whose response was lost is read back once with the same id; if that
 * fails too, the batch (if it was taken) goes back when its lease lapses.
 *
 * @throws when Redis is unavailable: the entries stay queued
 */
export const drainOwnFollowUps = async (
  ctx: Pick<ComposerRunContext, 'db' | 'userId' | 'workspaceId'>,
  scope: SteerQueueScope,
  operationId: string,
  /** Whether to take the join-only follow-ups this run holds (it can join them now). */
  { drainId: stableId, joinOnly = true }: { drainId?: string; joinOnly?: boolean } = {},
): Promise<DrainedFollowUps> => {
  const drainId = stableId ?? randomUUID();
  // Entries behind another run are left to it unless that run is confirmed ended.
  const { ended, total } = await readEndedRuns(ctx, scope, operationId);
  // A retry may own a leased batch even when the waiting list is empty.
  if (total === 0 && !stableId) return { drainId, entries: [] };

  const drain = () =>
    redisService.steerQueue.drain<QueuedFollowUp>(scope, operationId, ended, drainId, {
      joinOnly,
    });
  const drained = await drain().catch((error) => {
    log('[%s] Drain %s failed, reading it back once: %O', operationId, drainId, error);
    // The failed drain was sent and may have taken the batch. A read-back that
    // found the circuit open (that failure opened it) sent nothing and settles
    // nothing, so report the drain's own failure rather than a clean outage.
    return drain().catch((retryError) => {
      throw retryError instanceof SteerQueueUnavailableError ? error : retryError;
    });
  });

  const entries = drained
    .filter((entry) => entry.userId === ctx.userId)
    // Entries queued before `userMessage` existed (they live in Redis across a
    // deploy) still carry the top-level selection fields; read them as one shape.
    .map((entry) => ({ ...entry, request: foldLegacyUserMessageFields(entry.request) }));
  if (entries.length < drained.length) {
    // Acknowledged along with the rest of the batch; never sent.
    log('[%s] Dropped %d foreign queued follow-ups', operationId, drained.length - entries.length);
  }
  if (entries.length === 0 && drained.length > 0) await ackFollowUps(scope, { drainId });
  return { drainId, entries };
};

/**
 * `append` authorized a follow-up when it was queued; access can be revoked
 * while the run is still going. Re-check it the way `aiAgent.execAgent` checks
 * every run. `denied` means the follow-ups are no longer this user's to send —
 * putting them back would only retry a refused send; any other failure of the
 * check says nothing about access and is thrown.
 */
export const checkFollowUpAccess = async (
  ctx: Pick<ComposerRunContext, 'db' | 'userId' | 'workspaceId'>,
  request: QueuedFollowUpRequest,
  scope: SteerQueueScope,
): Promise<'allowed' | 'denied'> => {
  try {
    await assertCanUseWorkspaceAgent({
      agentId: request.agentId,
      db: ctx.db,
      groupId: request.appContext?.groupId,
      slug: request.slug,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    });
    await assertCanUseAgentRunConversation({
      db: ctx.db,
      topicId: scope.topicId,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    });
    return 'allowed';
  } catch (error) {
    if (error instanceof TRPCError && DENIED_CODES.has(error.code)) return 'denied';
    throw error;
  }
};

/**
 * The id of the user message a drained batch is sent as. A single follow-up
 * keeps the id its optimistic row was minted under; a merged batch gets one
 * derived from its entries, so every attempt at the same batch names the same
 * row and a later attempt can tell whether an earlier one already wrote it.
 */
export const queuedUserMessageId = (
  userId: string,
  entries: QueuedFollowUp[],
  request: QueuedFollowUpRequest,
): string =>
  request.clientIds?.userMessageId ??
  `msg_${createHash('sha256')
    .update(JSON.stringify([userId, ...entries.map((entry) => entry.id).sort()]))
    .digest('hex')
    .slice(0, 24)}`;

/**
 * Whether the batch's user message is already in the conversation. A start
 * that wrote it can still fail afterwards (a Task run lost to a concurrent
 * send, an abort, a failure past turn setup); sending the batch again would
 * then add the same message twice, or — with a fixed id — fail on it forever.
 * `undefined` when the lookup itself failed.
 */
const isUserMessageWritten = async (
  ctx: Pick<ComposerRunContext, 'db' | 'userId' | 'workspaceId'>,
  messageId: string,
): Promise<boolean | undefined> => {
  try {
    const messageModel = new MessageModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
    return !!(await messageModel.findById(messageId));
  } catch (error) {
    console.error('[startQueuedFollowUp] reading user message %s failed: %O', messageId, error);
    return undefined;
  }
};

/**
 * A top-level run just finished on `scope`: start the follow-ups still queued
 * behind it as the next turn, here on the server, instead of waiting for a
 * client to drain them. A native run takes most follow-ups into itself before
 * its next LLM call (`injectQueuedFollowUp`); this picks up the rest — those
 * that arrived after its last decision point or could not join a running turn —
 * and serves heterogeneous agents (Claude Code, Codex) when they finish.
 *
 * Drain is atomic, so exactly one finishing run takes a given follow-up. When
 * the next turn cannot start, the follow-ups go back to the head of the queue —
 * the next run that ends picks them up, and the client can still list them.
 * Only a start that never wrote the user message goes back: once it is in the
 * conversation the follow-ups are delivered, even if the run then failed.
 * When the user lost access to the agent or conversation meanwhile, they are
 * dropped instead.
 *
 * @returns the started operation, or `undefined` when nothing was queued or the
 * start failed
 */
export const startQueuedFollowUp = async (
  ctx: ComposerRunContext,
  params: { operationId: string; scope: SteerQueueScope },
): Promise<{ operationId: string } | undefined> => {
  const { scope } = params;

  // A join-only follow-up the run never took stays held by it, for whoever
  // queued it to take out: it is never started as a turn of its own.
  const go = isGoOperation(params.operationId);
  const drained = await drainOwnFollowUps(ctx, scope, params.operationId, {
    drainId: go ? 'next:' + params.operationId : undefined,
    joinOnly: false,
  });
  if (go) drained.entries = await unwrittenFollowUps(ctx.db, scope, drained.entries);
  if (drained.entries.length === 0) return;

  // One author per turn; the run this starts picks the others up when it ends.
  // A head sent in Queue mode starts alone, one follow-up per turn; Steer
  // ones go together, up to the first follow-up sent in Queue mode.
  const sameSender = takeSameSenderFollowUps(drained.entries);
  const { agentSender } = sameSender;
  const resolveMode = createFollowUpModeResolver(ctx.db, ctx.userId);
  const oneEach = (await resolveMode(entryFollowUpMode(sameSender.taken[0]))) === 'queue';
  const entries = oneEach
    ? sameSender.taken.slice(0, 1)
    : await takeLeadingSteers(sameSender.taken, resolveMode);
  const rest = drained.entries.filter((entry) => !entries.includes(entry));
  // The end of a Go turn is retried until its queue is settled, so a failure
  // to return entries reaches the caller there.
  const giveBack = async (returned: QueuedFollowUp[], reason: string) => {
    if (!go) return returnFollowUps(scope, drained, returned, reason);
    if (returned.length)
      await redisService.steerQueue.settle(
        scope,
        drained.drainId,
        returned.map((entry) => entry.id),
      );
  };
  await giveBack(rest, oneEach ? 'one turn each' : 'waits for its own turn');

  const merged = mergeQueuedFollowUps(entries);
  const userMessageId = queuedUserMessageId(ctx.userId, entries, merged);
  const request = { ...merged, clientIds: { ...merged.clientIds, userMessageId } };
  const audit = entries.at(-1)!.audit;

  try {
    if ((await checkFollowUpAccess(ctx, request, scope)) === 'denied') {
      console.error(
        '[startQueuedFollowUp] dropped %d queued follow-ups after %s: access revoked',
        entries.length,
        params.operationId,
      );
      await ackFollowUps(scope, drained);
      return;
    }

    // The topic was free for a moment between the finished run and this
    // start; a send the user made in that gap now owns the surface. Never
    // interrupt it: the follow-ups go back, unbound, and that run takes them.
    const others = (await findOwnLiveRuns(ctx, scope)).filter((id) => id !== params.operationId);
    if (others.length > 0) {
      await giveBack(entries, `left to live run ${others[0]}`);
      // If the winner completed between observation and restoration, its
      // own completion check may have missed this lease. Schedule a retry.
      if (go && (await completedNormally(ctx, ctx.userId, others[0])))
        throw new Error('Follow-up owner completed while restoring its queue');
      return;
    }

    // An earlier attempt wrote the message but was never acknowledged (its
    // process died, or its batch lapsed back): it is already delivered.
    if (await isUserMessageWritten(ctx, userMessageId)) {
      log('[%s] Queued follow-up %s was already written', params.operationId, userMessageId);
      await ackFollowUps(scope, drained);
      return;
    }
  } catch (error) {
    await returnFollowUps(scope, drained, entries, error);
    if (go) throw error;
    return;
  }

  try {
    const result = await startComposerRun(
      // Not superseding: should a send still win the surface before this start
      // claims it, the start fails and the follow-ups go back to the queue.
      {
        ...ctx,
        clientIp: audit?.clientIp,
        supersedeLiveRun: false,
        legacySteerDelivery: true,
        queuedEntryIds: entries.map(({ id }) => id),
        userAgent: audit?.userAgent,
      },
      {
        ...request,
        agentSender,
        appContext: { ...request.appContext, threadId: scope.threadId, topicId: scope.topicId },
        // A drained follow-up starts its own turn — it did not steer the run
        // it waited behind, so the user message stays unmarked.
        queuedSuccessor: true,
        // It was sent when queued, not when the run it waited behind ended.
        sentAt: followUpsSentAt(entries),
      },
    );
    log(
      '[%s] Started queued follow-up as %s (%d merged)',
      params.operationId,
      result.operationId,
      entries.length,
    );
    await ackFollowUps(scope, drained);
    return { operationId: result.operationId };
  } catch (error) {
    if (await isUserMessageWritten(ctx, userMessageId)) {
      console.error(
        '[startQueuedFollowUp] queued follow-up %s was written but its run failed to start: %O',
        userMessageId,
        error,
      );
      await ackFollowUps(scope, drained);
      return;
    }
    await returnFollowUps(scope, drained, entries, error);
    // A competing Go admission may win between the liveness read and
    // startup. Only follow the same actor's already-authorized surface.
    if (go && (await findOwnLiveRuns(ctx, scope)).some((id) => id !== params.operationId)) return;
    if (go) throw error;
    return;
  }
};
