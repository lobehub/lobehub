import { getTopicAutoSummaryPick, TRACING_SCENARIOS } from '@lobechat/const';
import type { TracingOptions } from '@lobechat/llm-generation-tracing';
import {
  chainTopicAutoSummary,
  TOPIC_AUTO_SUMMARY_JSON_SCHEMA,
  TOPIC_AUTO_SUMMARY_PROMPT_VERSION,
} from '@lobechat/prompts';
import type { ChatTopicMetadata, SystemAgentItem, UserSystemAgentConfig } from '@lobechat/types';
import { AgentRuntimeErrorType, RequestTrigger } from '@lobechat/types';
import debug from 'debug';
import { and, eq, sql } from 'drizzle-orm';

import { hasBudgetForModelCall } from '@/business/server/modelBudget';
import { analyzeTopic, isTopicAnalysisEnabled } from '@/business/server/topicAnalysis';
import { TopicAnalysisModel } from '@/database/models/topicAnalysis';
import {
  messageUpdatedAtIso,
  newestMessageFirst,
  topicSummaryEligibleMessage,
  TopicSummaryModel,
} from '@/database/models/topicSummary';
import { UserModel } from '@/database/models/user';
import { messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { AiGenerationService } from '@/server/services/aiGeneration';
import { redisService } from '@/server/services/redis';
import type {
  TopicSummaryBreakerState,
  TopicSummaryBreakerTarget,
} from '@/server/services/redis/topicSummaryBreaker';
import { resolveSystemAgentModelConfig } from '@/server/services/systemAgent/modelConfig';
import { resolveWorkspaceModel } from '@/server/services/systemAgent/workspaceModel';

import { classifyTopicSummaryFailure, isBudgetRefusal, type TopicSummaryFailure } from './failure';
import { callWithinTimeLimit, createDeadline } from './timeLimit';

const log = debug('lobe-server:service:topic-auto-summary');

const MAX_MESSAGES = 80;
const MAX_MESSAGE_CHARS = 12_000;
const MAX_PREVIOUS_SUMMARY_CHARS = 20_000;
const MAX_TRANSCRIPT_CHARS = 60_000;

const MINUTE_MS = 60_000;
/**
 * Pause after the first and the second temporary failure of a topic; the third is final. Ten minutes
 * short of 1 h and 4 h, because the dispatch runs on the hour: a failure at 10:01 would otherwise miss
 * the 11:00 run.
 */
const RETRY_DELAYS_MS = [50 * MINUTE_MS, 230 * MINUTE_MS];

type SkipReason = 'disabled' | 'empty' | 'stale';

export interface TopicAutoSummaryResult {
  reason?:
    | SkipReason
    | 'breaker-open'
    | 'deferred'
    | 'inflight'
    | 'insufficient-budget'
    | 'invalid-output'
    | 'no-executor'
    | 'provider-rejected'
    | 'retries-exhausted'
    | 'up-to-date';
  summarized: boolean;
}

/**
 * Whether the dispatch should schedule topics of a payer: all of them (`ready`), a single one to test
 * a model that kept failing (`probe`), or none (`no-budget`, `paused`).
 */
export type TopicAutoSummaryPayerStatus = 'no-budget' | 'paused' | 'probe' | 'ready';

export interface TopicAnalysisOutcome {
  analyzed: boolean;
  reason?: SkipReason | 'deferred' | 'invalid-output' | 'no-executor' | 'provider-rejected';
}

interface TopicContext {
  config: Partial<SystemAgentItem> | undefined;
  historySummary: string | null;
  latest: { id: string; updatedAt: string };
  /** Temporary failures on `latest`; absent once a newer message arrived. */
  retry?: { attemptCount: number; nextAttemptAt: string };
  /** `updatedAt` of the message the stored summary, or settled failure, already covers. */
  summarizedUpTo: string | null;
  transcript: string;
}

const isClientOnlyModelError = (error: unknown) =>
  (error as { errorType?: unknown } | null)?.errorType ===
  AgentRuntimeErrorType.ClientLlmExecutorUnavailable;

type FailureStage = 'analyze' | 'summarize';

interface FailureContext {
  model: string;
  provider: string;
  stage: FailureStage;
  topicId: string;
  userId: string;
  workspaceId?: string;
}

/**
 * One structured line per failed model call, so production logs show which
 * topic, provider and model failed and whether the workflow will retry it.
 */
const logFailure = (context: FailureContext, failure: TopicSummaryFailure) => {
  const line = JSON.stringify({
    errorType: failure.errorType,
    event: `topic_auto_summary.${context.stage}_failed`,
    message: failure.message,
    model: context.model,
    provider: context.provider,
    retryable: failure.retryable,
    status: failure.status,
    topicId: context.topicId,
    userId: context.userId,
    workspaceId: context.workspaceId,
  });
  console.warn(`[topic-auto-summary] ${line}`);
};

export class TopicAutoSummaryService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /**
   * Whether this user, or the workspace they act in, has anything left to spend on a summary and a
   * model that answers. The dispatch asks once per payer; `summarize` then checks the price of the
   * actual conversation and asks the breaker again.
   */
  payerStatus = async (options: { force?: boolean } = {}): Promise<TopicAutoSummaryPayerStatus> => {
    const { model, provider } = await this.resolveModel(await this.loadConfig());
    const target = this.breakerTarget(model, provider);
    const breaker = options.force ? 'closed' : await redisService.topicSummaryBreaker.state(target);
    if (breaker === 'open') return 'paused';
    if (!(await hasBudgetForModelCall(target))) return 'no-budget';
    return breaker === 'half-open' ? 'probe' : 'ready';
  };

  /**
   * Summarize the topic unless another run is doing so right now. The lease comes before the topic is
   * read, so a run that gets it next already sees the summary the previous one saved.
   */
  summarize = async (
    topicId: string,
    options: { force?: boolean } = {},
  ): Promise<TopicAutoSummaryResult> => {
    const lease = await redisService.topicSummaryLease.acquire(topicId);
    if (!lease) {
      const line = JSON.stringify({
        event: 'topic_auto_summary.inflight_skipped',
        topicId,
        userId: this.userId,
        workspaceId: this.workspaceId,
      });
      console.info(`[topic-auto-summary] ${line}`);
      return { reason: 'inflight', summarized: false };
    }
    try {
      return await this.generateAndSave(topicId, options);
    } finally {
      await lease.release();
    }
  };

  private generateAndSave = async (
    topicId: string,
    options: { force?: boolean },
  ): Promise<TopicAutoSummaryResult> => {
    const loaded = await this.loadContext(topicId, options.force);
    if ('reason' in loaded) return { reason: loaded.reason, summarized: false };
    const { config, historySummary, latest, retry, summarizedUpTo, transcript } = loaded.context;
    // A user's queue runs two topics at a time, so a large batch can outlast the hour and be queued
    // again by the next dispatch. Without this the second job would pay for the same summary.
    if (!options.force && summarizedUpTo === latest.updatedAt)
      return { reason: 'up-to-date', summarized: false };
    // Same double queueing: the first job may just have failed on this topic.
    if (!options.force && retry && Date.parse(retry.nextAttemptAt) > Date.now())
      return { reason: 'deferred', summarized: false };

    const { model, provider } = await this.resolveModel(config);
    const failureContext = this.failureContext('summarize', topicId, model, provider);
    const { messages: prompt } = chainTopicAutoSummary({
      customPrompt: config?.customPrompt,
      previousSummary: historySummary?.slice(-MAX_PREVIOUS_SUMMARY_CHARS),
      transcript,
    });
    // Skipping leaves the watermark where it is, so the topic is picked up again once the budget is
    // back.
    const hasBudget = await hasBudgetForModelCall({
      messages: prompt,
      model,
      provider,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    if (!hasBudget) {
      log('skip topic %s: no budget left for %s/%s', topicId, provider, model);
      return { reason: 'insufficient-budget', summarized: false };
    }

    // Last check before the call: half-open lets one caller through, which must then make the call.
    const target = this.breakerTarget(model, provider);
    const breaker = options.force
      ? 'closed'
      : await redisService.topicSummaryBreaker.acquire(target);
    if (breaker === 'open') {
      log('skip topic %s: %s/%s keeps failing', topicId, provider, model);
      return { reason: 'breaker-open', summarized: false };
    }

    const ai = new AiGenerationService(this.db, this.userId, this.workspaceId);
    const deadline = createDeadline();
    let output: { description?: string; summary?: string };
    try {
      output = (await callWithinTimeLimit(
        (signal) =>
          ai.generateObject(
            {
              messages: prompt,
              model,
              provider,
              schema: TOPIC_AUTO_SUMMARY_JSON_SCHEMA,
            },
            {
              metadata: { trigger: RequestTrigger.TopicSummary },
              signal,
              tracing: {
                promptVersion: TOPIC_AUTO_SUMMARY_PROMPT_VERSION,
                scenario: TRACING_SCENARIOS.TopicAutoSummary,
                schemaName: TOPIC_AUTO_SUMMARY_JSON_SCHEMA.name,
                topicId,
              } satisfies TracingOptions,
            },
          ),
        deadline,
      )) as { description?: string; summary?: string };
    } catch (error) {
      // A device-only model (Ollama, LM Studio) runs in the user's open tab,
      // and this summary runs in a workflow with no tab attached. That is a
      // settled outcome, not a transient failure: skip the summary instead of
      // failing the step, which would only make the workflow retry in vain.
      if (isClientOnlyModelError(error)) {
        log('skip topic %s: %s has no executor outside a browser tab', topicId, provider);
        return { reason: 'no-executor', summarized: false };
      }
      const failure = classifyTopicSummaryFailure(error, deadline);
      logFailure(failureContext, failure);
      // The budget ran out between the check above and the call.
      if (isBudgetRefusal(error)) return { reason: 'insufficient-budget', summarized: false };
      // Throwing here would make the workflow endpoint answer 500 and have
      // QStash replay the run, so every transient provider error became a 5xx.
      // Return instead: the watermark stays put and a later dispatch run retries
      // the topic, a limited number of times. Settled failures are recorded so
      // the dispatch stops re-queueing the topic until a new message arrives.
      if (failure.retryable) {
        await this.recordBreakerFailure(target);
        return this.deferTopic(topicId, latest, (retry?.attemptCount ?? 0) + 1, failure.errorType);
      }
      // The provider answered, even if with a refusal.
      await this.resetBreaker(target, breaker);
      await this.markFailed(topicId, latest, failure.errorType);
      return {
        reason:
          failure.errorType === 'StructuredOutputError' ? 'invalid-output' : 'provider-rejected',
        summarized: false,
      };
    }

    await this.resetBreaker(target, breaker);

    const description = output.description?.trim();
    const summary = output.summary?.trim();
    if (!description || !summary) {
      // A schema-valid but empty answer is just as final as an unparsable one.
      logFailure(failureContext, { errorType: 'EmptySummary', retryable: false });
      await this.markFailed(topicId, latest, 'EmptySummary');
      return { reason: 'invalid-output', summarized: false };
    }

    const updated = await new TopicSummaryModel(this.db).updateSummaryIfCurrent({
      description,
      force: options.force,
      lastMessageId: latest.id,
      lastMessageUpdatedAt: latest.updatedAt,
      summary,
      topicId,
    });

    if (updated) return { summarized: true };
    // The call is paid for but its result is dropped, so say so: a topic that shows up here run after
    // run points at a broken fence, not at a busy conversation or at a run that saved first.
    this.logStale('summarize', topicId, latest);
    return { reason: 'stale', summarized: false };
  };

  /**
   * Classify the topic from its rolling summary plus the recent transcript, and
   * record the result. Runs as its own workflow step after a successful summary,
   * so a failure retries only the analysis, never the committed summary.
   */
  analyze = async (
    topicId: string,
    options: { force?: boolean } = {},
  ): Promise<TopicAnalysisOutcome> => {
    if (!isTopicAnalysisEnabled()) return { analyzed: false, reason: 'disabled' };

    const loaded = await this.loadContext(topicId, options.force);
    if ('reason' in loaded) return { analyzed: false, reason: loaded.reason };
    const { config, historySummary, latest, transcript } = loaded.context;

    const { model, provider } = await this.resolveModel(config);
    const deadline = createDeadline();
    let result: Awaited<ReturnType<typeof analyzeTopic>>;
    try {
      result = await callWithinTimeLimit(
        (signal) =>
          analyzeTopic({
            db: this.db,
            model,
            provider,
            signal,
            summary: historySummary?.slice(-MAX_PREVIOUS_SUMMARY_CHARS) || undefined,
            topicId,
            transcript,
            userId: this.userId,
            workspaceId: this.workspaceId,
          }),
        deadline,
      );
    } catch (error) {
      if (isClientOnlyModelError(error)) return { analyzed: false, reason: 'no-executor' };
      const failure = classifyTopicSummaryFailure(error, deadline);
      logFailure(this.failureContext('analyze', topicId, model, provider), failure);
      if (failure.retryable) return { analyzed: false, reason: 'deferred' };
      // The summary step already moved the watermark, so a settled analysis
      // failure only needs to end the step without a retry.
      return {
        analyzed: false,
        reason:
          failure.errorType === 'StructuredOutputError' ? 'invalid-output' : 'provider-rejected',
      };
    }
    if (!result) {
      log('topic %s: analysis by %s/%s returned no usable result', topicId, provider, model);
      return { analyzed: false, reason: 'invalid-output' };
    }

    const analysisModel = new TopicAnalysisModel(this.db, this.userId, this.workspaceId);
    const saved = await analysisModel.save({
      lastMessageId: latest.id,
      lastMessageUpdatedAt: latest.updatedAt,
      result,
      topicId,
      usage: await analysisModel.snapshotTopicUsage(topicId),
    });
    if (saved) return { analyzed: true };
    this.logStale('analyze', topicId, latest);
    return { analyzed: false, reason: 'stale' };
  };

  private loadConfig = async (): Promise<Partial<SystemAgentItem> | undefined> => {
    const settings = await new UserModel(this.db, this.userId).getUserSettings();
    const systemAgent = settings?.systemAgent as Partial<UserSystemAgentConfig> | undefined;
    return systemAgent?.topicAutoSummary as Partial<SystemAgentItem> | undefined;
  };

  private resolveModel = async (config: Partial<SystemAgentItem> | undefined) =>
    resolveWorkspaceModel({
      ...(await resolveSystemAgentModelConfig({
        taskConfig: getTopicAutoSummaryPick(config),
        taskKey: 'topicAutoSummary',
      })),
      db: this.db,
      taskKey: 'topicAutoSummary',
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

  private breakerTarget = (model: string, provider: string): TopicSummaryBreakerTarget => ({
    model,
    provider,
    userId: this.userId,
    workspaceId: this.workspaceId,
  });

  private recordBreakerFailure = async (target: TopicSummaryBreakerTarget) => {
    const cooldownMs = await redisService.topicSummaryBreaker.recordFailure(target);
    if (!cooldownMs) return;
    const line = JSON.stringify({
      coolingUntil: new Date(Date.now() + cooldownMs).toISOString(),
      event: 'topic_auto_summary.breaker_open',
      ...target,
    });
    console.warn(`[topic-auto-summary] ${line}`);
  };

  private resetBreaker = async (
    target: TopicSummaryBreakerTarget,
    before: TopicSummaryBreakerState,
  ) => {
    await redisService.topicSummaryBreaker.reset(target);
    if (before !== 'half-open') return;
    const line = JSON.stringify({ event: 'topic_auto_summary.breaker_closed', ...target });
    console.info(`[topic-auto-summary] ${line}`);
  };

  /** Schedule the next attempt after a temporary failure, or give up once the retries ran out. */
  private deferTopic = async (
    topicId: string,
    latest: TopicContext['latest'],
    attemptCount: number,
    reason: string,
  ): Promise<TopicAutoSummaryResult> => {
    const delay = RETRY_DELAYS_MS[attemptCount - 1];
    if (delay === undefined) {
      await this.markFailed(topicId, latest, reason, attemptCount);
      return { reason: 'retries-exhausted', summarized: false };
    }
    await new TopicSummaryModel(this.db).markSummaryRetry({
      attemptCount,
      lastMessageId: latest.id,
      lastMessageUpdatedAt: latest.updatedAt,
      nextAttemptAt: new Date(Date.now() + delay),
      reason,
      topicId,
    });
    return { reason: 'deferred', summarized: false };
  };

  private failureContext = (
    stage: FailureStage,
    topicId: string,
    model: string,
    provider: string,
  ): FailureContext => ({
    model,
    provider,
    stage,
    topicId,
    userId: this.userId,
    workspaceId: this.workspaceId,
  });

  private logStale = (stage: FailureStage, topicId: string, latest: TopicContext['latest']) => {
    const line = JSON.stringify({
      event: `topic_auto_summary.${stage}_stale`,
      lastMessageId: latest.id,
      lastMessageUpdatedAt: latest.updatedAt,
      topicId,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    console.warn(`[topic-auto-summary] ${line}`);
  };

  /** Advance the watermark past a snapshot the model cannot summarize. */
  private markFailed = (
    topicId: string,
    latest: TopicContext['latest'],
    reason: string,
    attemptCount?: number,
  ) =>
    new TopicSummaryModel(this.db).markSummaryFailed({
      ...(attemptCount && { attemptCount }),
      lastMessageId: latest.id,
      lastMessageUpdatedAt: latest.updatedAt,
      reason,
      topicId,
    });

  /** Shared default-on opt-out, ownership and visitor guards, then the bounded recent transcript. */
  private loadContext = async (
    topicId: string,
    force?: boolean,
  ): Promise<{ reason: SkipReason } | { context: TopicContext }> => {
    const config = await this.loadConfig();
    // Default-on: only an explicit `enabled: false` opts out — the dispatch query
    // filters on the same default, and this guard also covers replays that skip dispatch.
    if (!force && config?.enabled === false) return { reason: 'disabled' };

    const ownership = this.workspaceId
      ? eq(messages.workspaceId, this.workspaceId)
      : eq(messages.userId, this.userId);
    const topicOwnership = this.workspaceId
      ? eq(topics.workspaceId, this.workspaceId)
      : eq(topics.userId, this.userId);
    const [topic] = await this.db
      .select({
        autoSummary: sql<
          ChatTopicMetadata['autoSummary'] | null
        >`${topics.metadata}->'autoSummary'`,
        historySummary: topics.historySummary,
        senderId: topics.senderId,
      })
      .from(topics)
      .where(and(eq(topics.id, topicId), topicOwnership, notTrashed(topics.isDeleted)))
      .limit(1);
    // The job may have been queued before the topic was moved to trash. Stop
    // before loading child messages or resolving a billable model when the
    // live-topic fence no longer finds it.
    if (!topic) {
      log('skipping missing or trashed topic %s', topicId);
      return { reason: 'stale' };
    }
    // Share-visitor topics are creator-billed only through the share spend
    // gate. Reject them defensively before any LLM call — the dispatch query
    // and TopicSummaryModel.updateSummaryIfCurrent both filter them out, this
    // guard covers replays / direct callers that skip the dispatch path.
    if (topic.senderId) {
      log(
        'skipping share-visitor topic %s: visitor turns are outside the auto-summary scope',
        topicId,
      );
      return { reason: 'disabled' };
    }
    const recent = await this.db
      .select({
        content: messages.content,
        id: messages.id,
        role: messages.role,
        updatedAt: messageUpdatedAtIso,
      })
      .from(messages)
      .where(and(ownership, eq(messages.topicId, topicId), topicSummaryEligibleMessage))
      .orderBy(...newestMessageFirst)
      .limit(MAX_MESSAGES);

    const latest = recent[0];
    if (!latest) return { reason: 'empty' };

    const transcript = recent
      .reverse()
      .map(
        ({ content, role }) =>
          `${role.toUpperCase()}: ${(content ?? '').slice(0, MAX_MESSAGE_CHARS)}`,
      )
      .join('\n\n')
      .slice(-MAX_TRANSCRIPT_CHARS);

    const retry = topic.autoSummary?.retry;
    return {
      context: {
        config,
        historySummary: topic.historySummary ?? null,
        latest,
        retry: retry?.lastMessageUpdatedAt === latest.updatedAt ? retry : undefined,
        summarizedUpTo: topic.autoSummary?.lastMessageUpdatedAt ?? null,
        transcript,
      },
    };
  };
}
