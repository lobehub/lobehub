import type { ChatTopicMetadata, ConversationMode, HarnessChange } from '@lobechat/types';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { translateLegacyReasoningConfig } from 'model-bank/aiModel';

import { agents, messages, type TopicItem, topics } from '../../schemas';
import { lacksGo, runsExternally } from '../../utils/agentEngine';
import { type BranchHead, withoutBranch } from '../../utils/loopBranch';
import { joinTopicAgentsToProjects } from '../../utils/projectTopicAgents';
import { recomputeTopicUsage } from '../topicUsage';
import type { TopicModelContext } from './context';
import { carriedOwnedWorktrees, withOwnedWorktreeClaim } from './ownedWorktree';
import { withChildOperation } from './runningOperation';
import type { TopicMetadataPatch, TopicUpdateOptions } from './types';
import { topicWriteTime } from './writeTime';

/** Empty topics stay selectable; legacy transcripts snapshot their mode once under the topic lock. */
export const resolveConversationMode = async (
  ctx: TopicModelContext,
  id: string,
  _fallback: ConversationMode,
  validate?: (metadata: ChatTopicMetadata | null) => void,
): Promise<ConversationMode> =>
  ctx.db.transaction(async (tx): Promise<ConversationMode> => {
    const scope = and(eq(topics.id, id), ctx.ownership());
    const [topic] = await tx
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(scope)
      .for('update');
    if (!topic) throw new Error('Conversation topic is unavailable');
    validate?.(topic.metadata ?? null);
    if (topic.metadata?.conversationMode === 'agent') return 'agent';
    if (topic.metadata?.conversationMode === 'chat') {
      await tx
        .update(topics)
        .set({
          updatedAt: topicWriteTime(),
          metadata: { ...topic.metadata, conversationMode: 'agent' },
        })
        .where(scope);
      return 'agent';
    }
    const [firstUser] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.topicId, id), eq(messages.role, 'user'), ctx.messageOwnership()))
      .orderBy(messages.createdAt, messages.id)
      .limit(1);
    if (!firstUser) return 'agent';
    await tx
      .update(topics)
      .set({
        updatedAt: topicWriteTime(),
        metadata: { ...topic.metadata, conversationMode: 'agent' },
      })
      .where(scope);
    return 'agent';
  });

/**
 * An explicit metadata snapshot replaces the row's metadata, except for
 * `ownedWorktrees`: that record is server-owned (which worktrees the app made
 * for the topic, and their cleanup state), so a snapshot built from an older
 * read must not erase it. The persisted list wins; a snapshot only seeds one
 * where none exists yet. `lastSettledOperationId` is carried over the same way:
 * it is the marker the run-status write guard in {@link update} compares, so a
 * client snapshot taken before the run settled must not erase it and let a later
 * stale `running` write through.
 */
const replaceMetadataKeepingOwnedWorktrees = (
  next: ChatTopicMetadata | null | undefined,
  existing: ChatTopicMetadata | null | undefined,
) => {
  // Compare against the current row, not the preceding read. A stale client
  // snapshot must not detach a topic from its engine or erase the live turn.
  // Without that engine only the marker of a turn it left is worth keeping.
  const holds = lacksGo()
    ? sql`${topics.metadata}->'runningOperation'->>'engine' = 'go-v1'`
    : sql`true`;
  const loopOwnership = sql`case when ${topics.metadata}->>'harness' = 'go-v1'
    then '{"harness":"go-v1"}'::jsonb
      || case when ${holds} then jsonb_build_object('runningOperation', ${topics.metadata}->'runningOperation') else '{}'::jsonb end
      || case when jsonb_exists(${topics.metadata},'harnessUpgrade') then jsonb_build_object('harnessUpgrade',${topics.metadata}->'harnessUpgrade') else '{}'::jsonb end
      || case when jsonb_exists(${topics.metadata},'loopBranch') then jsonb_build_object('loopBranch',${topics.metadata}->'loopBranch') else '{}'::jsonb end
    else null end`;
  if (!next && !existing?.conversationMode && !existing?.lastSettledOperationId)
    return loopOwnership;
  const {
    conversationMode: _ignoredMode,
    harness: _ignoredHarness,
    harnessUpgrade: _ignoredUpgrade,
    ...writable
  } = withoutBranch(next) ?? {};
  // A legacy topic's claim lives only in the markers this snapshot replaces.
  const claimed = withOwnedWorktreeClaim({ ...writable, ...carriedOwnedWorktrees(existing) });
  return sql`${JSON.stringify(claimed)}::jsonb || case when coalesce(jsonb_exists(${topics.metadata}, 'ownedWorktrees'), false) then jsonb_build_object('ownedWorktrees', ${topics.metadata} -> 'ownedWorktrees') else '{}'::jsonb end || case when coalesce(jsonb_exists(${topics.metadata}, 'conversationMode'), false) then jsonb_build_object('conversationMode', ${topics.metadata} -> 'conversationMode') else '{}'::jsonb end || case when coalesce(jsonb_exists(${topics.metadata}, 'lastSettledOperationId'), false) then jsonb_build_object('lastSettledOperationId', ${topics.metadata} -> 'lastSettledOperationId') else '{}'::jsonb end || coalesce(${loopOwnership}, '{}'::jsonb)`;
};

const readMetadata = async (ctx: TopicModelContext, id: string) => {
  const [row] = await ctx.db
    .select({ metadata: topics.metadata })
    .from(topics)
    .where(and(eq(topics.id, id), ctx.ownership()));
  return row?.metadata;
};

/**
 * Moves the legacy effort keys a released client still writes in a topic's
 * reasoning pin to `reasoningEffort`, reading the key the topic's model used.
 */
export const withCurrentReasoningPin = <T extends { reasoningConfig?: unknown } | undefined>(
  metadata: T,
  model: { model?: string | null; provider?: string | null },
): T => {
  const reasoningConfig = metadata?.reasoningConfig;
  if (!reasoningConfig || typeof reasoningConfig !== 'object') return metadata;
  const next = translateLegacyReasoningConfig(reasoningConfig, model);
  return next === reasoningConfig ? metadata : { ...metadata, reasoningConfig: next };
};

export const update = async (
  ctx: TopicModelContext,
  id: string,
  data: Partial<TopicItem>,
  options: TopicUpdateOptions = {},
) => {
  /**
   * Older clients switch models through the general update endpoint. Clear
   * the old model's reasoning pin in the same statement, comparing against
   * the persisted row so partial writes and concurrent switches stay safe.
   * Explicit metadata remains the caller's replacement snapshot.
   */
  const modelChanged = or(
    data.model !== undefined ? sql`${topics.model} is distinct from ${data.model}` : undefined,
    data.provider !== undefined
      ? sql`${topics.provider} is distinct from ${data.provider}`
      : undefined,
  );
  const persistedMetadata = modelChanged
    ? sql`case when ${modelChanged} then coalesce(${topics.metadata}, '{}'::jsonb) - 'reasoningConfig' else coalesce(${topics.metadata}, '{}'::jsonb) end`
    : sql`coalesce(${topics.metadata}, '{}'::jsonb)`;

  /**
   * A locally executed run — desktop heterogeneous CLI, in-browser runtime —
   * has no `agent_operations` row: its runtime lives in the client, and the
   * only thing it tells the server is this status write. Stamp when the run
   * claimed the topic in the same statement, so a list can show a live
   * elapsed clock for those runs the same way it does for server-side ones
   * (see `runStartedAtColumn` in {@link TopicModel.queryTopics}).
   *
   * Compared against the PERSISTED status so a resume out of
   * `waitingForHuman` — the same run, continuing after an approval — keeps
   * its original start instead of restarting the clock. The stamp is left
   * behind on terminal statuses: every reader gates on `status = 'running'`,
   * and the next run overwrites it.
   */
  let metadata;
  if (data.metadata !== undefined) {
    metadata = replaceMetadataKeepingOwnedWorktrees(data.metadata, await readMetadata(ctx, id));
  } else if (data.status === 'running') {
    const run = sql`case when ${topics.status} in ('running', 'waitingForHuman') then ${persistedMetadata} else jsonb_set(${persistedMetadata}, '{runStartedAt}', to_jsonb(now())) end`;
    metadata = options.clientRunId
      ? sql`jsonb_set(${run}, '{clientRun}', jsonb_build_object('id', ${options.clientRunId}::text, 'heartbeatAt', now()))`
      : sql`(${run}) - 'clientRun'`;
  } else if (data.status !== undefined) {
    metadata = sql`${modelChanged ? persistedMetadata : topics.metadata} - 'clientRun'`;
  } else if (modelChanged) {
    metadata = persistedMetadata;
  }

  const owner = sql`${topics.metadata}->'clientRun'->>'id'`;
  const clientGuard =
    options.clientRunId && data.status !== undefined
      ? data.status === 'running'
        ? or(
            sql`${owner} is null`,
            sql`${owner} = ${options.clientRunId}`,
            options.previousClientRunId
              ? sql`${owner} = ${options.previousClientRunId}`
              : undefined,
          )
        : sql`${owner} = ${options.clientRunId}`
      : undefined;

  const updated = await ctx.db
    .update(topics)
    .set({ ...data, metadata, updatedAt: topicWriteTime() })
    .where(
      and(
        eq(topics.id, id),
        ctx.ownership(),
        // A late renderer (including clients without runOperationId) cannot
        // bring a sealed Go conversation back to running. A new admission
        // writes the live pointer and status atomically via updateMetadata.
        // An external agent runs on the previous engine, and on a desktop
        // without a pointer at all.
        data.status === 'running' && !lacksGo()
          ? sql`(coalesce(${topics.metadata}->>'harness', '') <> 'go-v1'
              or (coalesce(${topics.metadata}->'runningOperation'->>'operationId', '') <> ''
                and ${
                  options.runOperationId
                    ? sql`${topics.metadata}->'runningOperation'->>'operationId' = ${options.runOperationId}`
                    : sql`true`
                })
              or exists (select 1 from ${agents} where ${agents.id} = ${topics.agentId} and ${runsExternally}))`
          : undefined,
        options.runOperationId
          ? sql`coalesce(${topics.metadata}->>'lastSettledOperationId', '') <> ${options.runOperationId}`
          : undefined,
        clientGuard,
        // The approval reset can arrive after the resumed turn claims its lease.
        data.status === 'active' && !options.clientRunId
          ? sql`(${topics.status} is distinct from 'running' or ${owner} is null)`
          : undefined,
      ),
    )
    .returning();

  // Moving a topic into a project, or handing it to another agent, makes that
  // agent a project member.
  if ((data.projectId || data.agentId) && updated.some((topic) => topic.projectId && topic.agentId))
    await joinTopicAgentsToProjects(ctx.db, { topicIds: updated.map((topic) => topic.id) });

  return updated;
};

/**
 * Settle a topic out of `running` once its run has terminated server-side.
 *
 * Guarded on `status = 'running'` so it is race-tolerant with clients: an
 * attached renderer writes 'active' (focused) or 'unread' (backgrounded) on
 * the terminal stream event, and whichever write lands first wins — this one
 * degrades to a no-op instead of clobbering it. Without a server-side settle,
 * a run with no client attached (cron-dispatched scheduled resume, app closed
 * mid-run) leaves the topic at `running` forever.
 *
 * Returns the settled row, or nothing when the guard didn't match.
 */
export const settleRunningStatus = async (
  ctx: TopicModelContext,
  id: string,
  status: TopicItem['status'] = 'unread',
) => {
  return ctx.db
    .update(topics)
    .set({ status, updatedAt: topicWriteTime() })
    .where(and(eq(topics.id, id), eq(topics.status, 'running'), ctx.ownership()))
    .returning({ id: topics.id, status: topics.status });
};

/**
 * Clear a topic's unread mark: `unread` → `active`.
 *
 * Guarded on `status = 'unread'` like `settleRunningStatus`, so a reader acting
 * on a stale copy of the row (a persisted list, another tab) degrades to a no-op
 * instead of overwriting a status that has moved on — a run started since, or
 * one now waiting for a human.
 *
 * Returns the cleared row, or nothing when the topic was not unread.
 */
export const markRead = async (ctx: TopicModelContext, id: string) => {
  return ctx.db
    .update(topics)
    .set({ status: 'active', updatedAt: topicWriteTime() })
    .where(and(eq(topics.id, id), eq(topics.status, 'unread'), ctx.ownership()))
    .returning({ id: topics.id, status: topics.status });
};

/**
 * Recompute this topic's denormalized usage/cost rollup from its assistant
 * messages. The canonical aggregation lives in `recomputeTopicUsage`; the
 * live path (MessageModel) calls it inline within its own transaction, while
 * external callers use this wrapper. Runs in a transaction for consistency.
 */
export const recomputeUsage = async (ctx: TopicModelContext, id: string) =>
  ctx.db.transaction((trx) => recomputeTopicUsage(trx, ctx.userId, id, ctx.workspaceId));

/**
 * Update topic metadata with merge logic
 * This method merges new metadata with existing metadata instead of replacing it
 */
export interface UpdateMetadataOptions {
  /**
   * Internal run startup: the branch snapshot reserved for the run. A patch can
   * never carry it, and the caller must hold the row lock it was read under.
   */
  loopBranch?: BranchHead;
  /**
   * Checked against the row's current metadata under the row lock; the write is
   * skipped (and `[]` returned) when it fails. Lets a caller undo its own
   * earlier write without clobbering one that landed after it.
   */
  onlyIf?: (metadata: ChatTopicMetadata | null | undefined) => boolean;
  /** Internal run startup: install its marker and running state in the same row-locked write. */
  status?: 'running';
}

export const updateMetadata = async (
  ctx: TopicModelContext,
  id: string,
  patch: TopicMetadataPatch,
  options?: UpdateMetadataOptions,
) => {
  // Merge into the existing metadata under a row lock so concurrent writers
  // can't lose each other's keys. The old read-then-write was a non-atomic
  // read-modify-write: a hetero run seeds `metadata.runningOperation` while
  // heteroIngest concurrently writes `metadata.heteroCurrentMsgId`, and a write
  // built on a stale snapshot (interleaved read, or a read-replica that hadn't
  // caught up) silently dropped `runningOperation` — stranding the finished
  // task at `task_topics.status = 'running'` because heteroFinish then had no
  // hooks to deliver. `SELECT … FOR UPDATE` forces a primary read + serializes
  // writers on the row, killing both the interleave and replica-lag variants
  // while preserving the exact (shallow + nested onboardingSession) merge.
  return ctx.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ metadata: topics.metadata, model: topics.model, provider: topics.provider })
      .from(topics)
      .where(and(eq(topics.id, id), ctx.ownership()))
      .for('update');

    // No row (missing or not owned) — nothing to update, mirror the old no-op.
    if (!existing) return [];
    if (options?.onlyIf && !options.onlyIf(existing.metadata)) return [];

    const metadata = withCurrentReasoningPin(patch, existing);

    const mergedOnboardingSession =
      existing.metadata?.onboardingSession && metadata.onboardingSession
        ? {
            ...existing.metadata.onboardingSession,
            ...metadata.onboardingSession,
          }
        : metadata.onboardingSession;

    const { conversationMode: _ignoredMode, ...writable } = withoutBranch(metadata);
    const live = existing.metadata?.runningOperation;
    const claim = writable.runningOperation;
    // A run of the previous engine that takes over a topic adds to its history,
    // so the Go engine starts from the stored messages again once it is back.
    const takesOver = !!claim && !options?.loopBranch && lacksGo();
    const mergedMetadata = withOwnedWorktreeClaim({
      ...(takesOver ? withoutBranch(existing.metadata) : existing.metadata),
      ...writable,
      // Both are written by `upgradeHarness` only.
      harness: existing.metadata?.harness,
      harnessUpgrade: existing.metadata?.harnessUpgrade,
      // Only the turn that takes the branch may take over the mark of another. A
      // run of the previous engine in a thread is named next to it, or its output is dropped.
      ...(live?.engine === 'go-v1' &&
        !options?.loopBranch &&
        !takesOver && {
          runningOperation:
            claim?.threadId && claim.operationId !== live.operationId
              ? withChildOperation(live, claim)
              : live,
        }),
      ...(mergedOnboardingSession && { onboardingSession: mergedOnboardingSession }),
      // Server-owned: a patch never replaces it (see `./ownedWorktree`), and a
      // legacy topic's claim is resolved from its old markers first.
      ...carriedOwnedWorktrees(existing.metadata),
      ...(options?.loopBranch && { loopBranch: options.loopBranch }),
    } as ChatTopicMetadata);

    return tx
      .update(topics)
      .set({
        updatedAt: topicWriteTime(),
        metadata: mergedMetadata,
        ...(options?.status ? { status: options.status } : {}),
      })
      .where(and(eq(topics.id, id), ctx.ownership()))
      .returning();
  });
};

/**
 * Move a topic of the previous engine to the Go engine, for good. A run that is going on
 * keeps its engine. Returns nothing when the topic is bound already or belongs to a group.
 */
export const upgradeHarness = async (ctx: TopicModelContext, id: string, upgrade: HarnessChange) =>
  ctx.db
    .update(topics)
    .set({
      metadata: sql`coalesce(nullif(${topics.metadata}, 'null'::jsonb), '{}'::jsonb) || ${JSON.stringify(
        { harness: 'go-v1', harnessUpgrade: upgrade },
      )}::jsonb`,
      updatedAt: topicWriteTime(),
    })
    .where(
      and(
        eq(topics.id, id),
        ctx.ownership(),
        isNull(topics.groupId),
        sql`coalesce(${topics.metadata}->>'harness', '') <> 'go-v1'`,
      ),
    )
    .returning();

/**
 * Give a topic that was bound when it was created, and in which nothing has been said yet,
 * back to the previous engine. Returns nothing when the topic is in use.
 */
export const releaseUnusedHarness = async (ctx: TopicModelContext, id: string) =>
  ctx.db
    .update(topics)
    .set({ metadata: sql`${topics.metadata} - 'harness'`, updatedAt: topicWriteTime() })
    .where(
      and(
        eq(topics.id, id),
        ctx.ownership(),
        sql`coalesce(${topics.metadata}->>'harness', '') = 'go-v1'`,
        sql`not coalesce(jsonb_exists_any(${topics.metadata}, array['harnessUpgrade', 'loopBranch']), false)`,
        sql`coalesce(${topics.metadata}->'runningOperation'->>'operationId', '') = ''`,
        sql`not exists (select 1 from ${messages} where ${messages.topicId} = ${topics.id})`,
      ),
    )
    .returning();

/**
 * Switch a topic's pinned model together with its model-scoped effort pin
 * (`metadata.reasoningConfig` / `metadata.heteroEffort`) in one row-locked
 * statement, so neither a concurrent switch nor an in-flight run can observe
 * the new model paired with the previous model's pin. `reasoningConfig` is
 * model-keyed and therefore always replaced (dropped when not provided);
 * `heteroEffort` and `heteroSpeed` are only touched when given.
 */
export const updateModelPin = async (
  ctx: TopicModelContext,
  id: string,
  {
    metadata: pin,
    model,
    provider,
  }: {
    metadata?: Pick<ChatTopicMetadata, 'heteroEffort' | 'heteroSpeed' | 'reasoningConfig'>;
    model: string;
    provider: string;
  },
) =>
  ctx.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(and(eq(topics.id, id), ctx.ownership()))
      .for('update');

    if (!existing) return [];

    const metadata = withCurrentReasoningPin(pin, { model, provider });
    const { reasoningConfig: _stale, ...rest } = existing.metadata ?? {};
    const mergedMetadata: ChatTopicMetadata = {
      ...rest,
      ...(metadata?.heteroEffort !== undefined && { heteroEffort: metadata.heteroEffort }),
      ...(metadata?.heteroSpeed !== undefined && { heteroSpeed: metadata.heteroSpeed }),
      ...(metadata?.reasoningConfig !== undefined && {
        reasoningConfig: metadata.reasoningConfig,
      }),
    };

    return tx
      .update(topics)
      .set({ metadata: mergedMetadata, model, provider, updatedAt: topicWriteTime() })
      .where(and(eq(topics.id, id), ctx.ownership()))
      .returning();
  });
