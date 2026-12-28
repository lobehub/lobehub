import { getTopicAutoSummaryPick, TRACING_SCENARIOS } from '@lobechat/const';
import type { TracingOptions } from '@lobechat/llm-generation-tracing';
import {
  chainTopicAutoSummary,
  TOPIC_AUTO_SUMMARY_JSON_SCHEMA,
  TOPIC_AUTO_SUMMARY_PROMPT_VERSION,
} from '@lobechat/prompts';
import type { SystemAgentItem, UserSystemAgentConfig } from '@lobechat/types';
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
import { resolveSystemAgentModelConfig } from '@/server/services/systemAgent/modelConfig';

import { classifyTopicSummaryFailure, isBudgetRefusal, type TopicSummaryFailure } from './failure';

const log = debug('lobe-server:service:topic-auto-summary');

const MAX_MESSAGES = 80;
const MAX_MESSAGE_CHARS = 12_000;
const MAX_PREVIOUS_SUMMARY_CHARS = 20_000;
const MAX_TRANSCRIPT_CHARS = 60_000;

/**
 * A workflow step has to answer within 120 seconds: CloudFront gives up on the origin then, and QStash
 * delivers the step again while this one is still waiting. A longer QStash timeout would not help.
 * Without a limit here a provider that never answers holds the call for 300 seconds per SDK attempt.
 * The rest of the 120 seconds is for loading the topic and saving the result.
 */
const MODEL_CALL_TIMEOUT_MS = 90_000;

type SkipReason = 'disabled' | 'empty' | 'stale';

export interface TopicAutoSummaryResult {
  reason?:
    | SkipReason
    | 'deferred'
    | 'inflight'
    | 'insufficient-budget'
    | 'invalid-output'
    | 'no-executor'
    | 'provider-rejected'
    | 'up-to-date';
  summarized: boolean;
}

export interface TopicAnalysisOutcome {
  analyzed: boolean;
  reason?: SkipReason | 'deferred' | 'invalid-output' | 'no-executor' | 'provider-rejected';
}

interface TopicContext {
  config: Partial<SystemAgentItem> | undefined;
  historySummary: string | null;
  latest: { id: string; updatedAt: string };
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
   * Whether this user, or the workspace they act in, has anything left to spend on a summary. The
   * dispatch asks once per payer; `summarize` then checks the price of the actual conversation.
   */
  hasBudget = async (): Promise<boolean> => {
    const { model, provider } = await this.resolveModel(await this.loadConfig());
    return hasBudgetForModelCall({
      model,
      provider,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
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
    const { config, historySummary, latest, summarizedUpTo, transcript } = loaded.context;
    // A user's queue runs two topics at a time, so a large batch can outlast the hour and be queued
    // again by the next dispatch. Without this the second job would pay for the same summary.
    if (!options.force && summarizedUpTo === latest.updatedAt)
      return { reason: 'up-to-date', summarized: false };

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

    const ai = new AiGenerationService(this.db, this.userId, this.workspaceId);
    const signal = AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS);
    let output: { description?: string; summary?: string };
    try {
      output = (await ai.generateObject(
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
      const failure = classifyTopicSummaryFailure(error, signal);
      logFailure(failureContext, failure);
      // The budget ran out between the check above and the call.
      if (isBudgetRefusal(error)) return { reason: 'insufficient-budget', summarized: false };
      // Throwing here would make the workflow endpoint answer 500 and have
      // QStash replay the run, so every transient provider error became a 5xx.
      // Return instead: the watermark stays put and the next dispatch run
      // retries the topic. Settled failures are recorded so the dispatch stops
      // re-queueing the topic until a new message arrives.
      if (failure.retryable) return { reason: 'deferred', summarized: false };
      await this.markFailed(topicId, latest, failure.errorType);
      return {
        reason:
          failure.errorType === 'StructuredOutputError' ? 'invalid-output' : 'provider-rejected',
        summarized: false,
      };
    }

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
    const signal = AbortSignal.timeout(MODEL_CALL_TIMEOUT_MS);
    let result: Awaited<ReturnType<typeof analyzeTopic>>;
    try {
      result = await analyzeTopic({
        db: this.db,
        model,
        provider,
        signal,
        summary: historySummary?.slice(-MAX_PREVIOUS_SUMMARY_CHARS) || undefined,
        topicId,
        transcript,
        userId: this.userId,
        workspaceId: this.workspaceId,
      });
    } catch (error) {
      if (isClientOnlyModelError(error)) return { analyzed: false, reason: 'no-executor' };
      const failure = classifyTopicSummaryFailure(error, signal);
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

  private resolveModel = (config: Partial<SystemAgentItem> | undefined) =>
    resolveSystemAgentModelConfig({
      taskConfig: getTopicAutoSummaryPick(config),
      taskKey: 'topicAutoSummary',
    });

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
  private markFailed = (topicId: string, latest: TopicContext['latest'], reason: string) =>
    new TopicSummaryModel(this.db).markSummaryFailed({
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
        historySummary: topics.historySummary,
        senderId: topics.senderId,
        summarizedUpTo: sql<
          string | null
        >`${topics.metadata}->'autoSummary'->>'lastMessageUpdatedAt'`,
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

    return {
      context: {
        config,
        historySummary: topic.historySummary ?? null,
        latest,
        summarizedUpTo: topic.summarizedUpTo,
        transcript,
      },
    };
  };
}
