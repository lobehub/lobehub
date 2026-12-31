import type { RuntimeProcessorResult } from '@lobechat/agent-signal';
import { AGENT_SIGNAL_SOURCE_TYPES } from '@lobechat/agent-signal/source';
import { DEFAULT_MINI_SYSTEM_AGENT_ITEM, TRACING_SCENARIOS } from '@lobechat/const';
import type { TracingOptions } from '@lobechat/llm-generation-tracing';
import {
  AGENT_SIGNAL_FEEDBACK_SATISFACTION_JSON_SCHEMA,
  AGENT_SIGNAL_FEEDBACK_SATISFACTION_PROMPT_VERSION,
  chainAgentSignalAnalyzeIntentFeedbackSatisfaction,
} from '@lobechat/prompts';
import { RequestTrigger } from '@lobechat/types';
import debug from 'debug';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import type { AgentSignalBudgetDecision } from '../../budget';
import { classifySatisfaction, transitionToSignals } from '../../processors';
import { defineSourceHandler } from '../../runtime/middleware';
import type { ClassifierDiagnosticsService, SatisfactionClassifierService } from '../../services';
import {
  FeedbackLabelOutputSchema,
  FeedbackLabelsSchema,
  toFeedbackLabels,
  toLearningResult,
} from '../../services/feedbackLabels';
import {
  type JudgedTurn,
  resolveJudgedTurn,
  saveJudgedTurnFeedback,
} from '../../services/judgedTurn';
import type { AgentSignalFeedbackSatisfactionStagePayload } from '../types';

const log = debug('lobe-server:agent-signal:feedback-satisfaction:agent');

const FeedbackEvidenceSchema = z.object({
  cue: z.string(),
  excerpt: z.string(),
});

const FeedbackJudgeOutputSchema = FeedbackLabelOutputSchema.extend({
  confidence: z.number().min(0).max(1),
  evidence: z.array(FeedbackEvidenceSchema),
  reason: z.string(),
});

const FeedbackSatisfactionStagePayloadSchema = z.object({
  confidence: z.number().min(0).max(1),
  evidence: z.array(FeedbackEvidenceSchema),
  labels: FeedbackLabelsSchema,
  reason: z.string(),
  result: z.enum(['neutral', 'not_satisfied', 'satisfied']),
});

/**
 * One normalized satisfaction-judge input.
 */
export interface JudgeFeedbackSatisfactionParams {
  message: string;
  /** The assistant reply the message responds to, and whether that turn failed. */
  priorTurn?: { fault: JudgedTurn['fault']; reply: string };
  serializedContext?: string;
}

/**
 * Where the judge reads the judged turn from and writes its result to.
 *
 * The default reads the message's parent chain and writes `operation_analyses`; tests and
 * store-isolated runs inject their own.
 */
export interface FeedbackSatisfactionTurnStore {
  /** Resolves the turn a user message responds to; `null` when there is none. */
  resolve: (userMessageId: string) => Promise<JudgedTurn | null>;
  /** Records the judgement on the judged turn's operation. */
  save: (input: {
    payload: AgentSignalFeedbackSatisfactionStagePayload;
    triggerMessageId: string;
    turn: JudgedTurn & { operationId: string };
  }) => Promise<void>;
}

/**
 * Minimal interface for one satisfaction-judge agent.
 */
export interface FeedbackSatisfactionJudge {
  /**
   * Reads one feedback message as a reaction to the previous turn.
   *
   * Use when:
   * - One normalized feedback message needs a stage-local satisfaction result
   *
   * Expects:
   * - `message` is the raw feedback text
   * - `serializedContext` is the optional serialized execution context for the same event
   *
   * Returns:
   * - The reading, the learning result derived from it, confidence, evidence, and reason
   */
  judgeSatisfaction: (
    params: JudgeFeedbackSatisfactionParams,
  ) => Promise<AgentSignalFeedbackSatisfactionStagePayload>;
}

/**
 * Model configuration for the default satisfaction judge agent.
 */
export interface FeedbackSatisfactionJudgeAgentModelConfig {
  model: string;
  provider: string;
}

/**
 * Options for constructing the feedback satisfaction source handler.
 */
export interface CreateFeedbackSatisfactionJudgePolicyOptions {
  /**
   * Per-user daily cap checked before each classifier call.
   *
   * @default No cap. The server orchestrator wires the Redis-backed daily budget.
   */
  classifierBudget?: () => Promise<AgentSignalBudgetDecision>;
  /** Optional diagnostics sink for malformed structured classifier output. */
  classifierDiagnostics?: ClassifierDiagnosticsService;
  db?: LobeChatDatabase;
  judge?: FeedbackSatisfactionJudge;
  model?: string;
  provider?: string;
  /**
   * Reads the judged turn and stores the result.
   *
   * @default Built from `db` / `userId` / `workspaceId`; absent without them.
   */
  turnStore?: FeedbackSatisfactionTurnStore;
  userId?: string;
  workspaceId?: string;
}

/**
 * Model-backed satisfaction judge for Agent Signal feedback analysis.
 *
 * Use when:
 * - The satisfaction stage should rely on one structured model decision
 * - The caller needs stage-local output without domain routing or action planning
 *
 * Expects:
 * - `db` and `userId` point at the same user context as the surrounding Agent Signal runtime
 *
 * Returns:
 * - One validated satisfaction result parsed from structured model output
 */
export class FeedbackSatisfactionJudgeAgentService implements FeedbackSatisfactionJudge {
  private readonly db: LobeChatDatabase;
  private readonly modelConfig: FeedbackSatisfactionJudgeAgentModelConfig;
  private readonly userId: string;
  private readonly workspaceId?: string;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    modelConfig: Partial<FeedbackSatisfactionJudgeAgentModelConfig> = {},
    workspaceId?: string,
  ) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.modelConfig = {
      model: modelConfig.model ?? DEFAULT_MINI_SYSTEM_AGENT_ITEM.model,
      provider: modelConfig.provider ?? DEFAULT_MINI_SYSTEM_AGENT_ITEM.provider,
    };
  }

  /**
   * Reads one feedback message as a reaction to the previous turn.
   *
   * Use when:
   * - Agent Signal needs semantic satisfaction analysis before domain routing
   *
   * Expects:
   * - The payload contains only the feedback message and serialized context
   *
   * Returns:
   * - One validated reading with the learning result derived from it
   */
  async judgeSatisfaction(
    params: JudgeFeedbackSatisfactionParams,
  ): Promise<AgentSignalFeedbackSatisfactionStagePayload> {
    const payload = chainAgentSignalAnalyzeIntentFeedbackSatisfaction(params);
    const modelRuntime = await initModelRuntimeFromDB(
      this.db,
      this.userId,
      this.modelConfig.provider,
      this.workspaceId,
    );

    log(
      'judgeSatisfaction model=%s provider=%s',
      this.modelConfig.model,
      this.modelConfig.provider,
    );

    const result = await modelRuntime.generateObject(
      {
        messages: payload.messages,
        model: this.modelConfig.model,
        schema: AGENT_SIGNAL_FEEDBACK_SATISFACTION_JSON_SCHEMA,
      },
      {
        metadata: { trigger: RequestTrigger.AgentSignal },
        tracing: {
          promptVersion: AGENT_SIGNAL_FEEDBACK_SATISFACTION_PROMPT_VERSION,
          scenario: TRACING_SCENARIOS.SignalFeedbackSatisfaction,
          schemaName: AGENT_SIGNAL_FEEDBACK_SATISFACTION_JSON_SCHEMA.name,
        } satisfies TracingOptions,
      },
    );

    const { confidence, evidence, reason, ...output } = FeedbackJudgeOutputSchema.parse(result);
    const labels = toFeedbackLabels(output, params.message);
    return { confidence, evidence, labels, reason, result: toLearningResult(labels) };
  }
}

const resolveTurnStore = (
  options: CreateFeedbackSatisfactionJudgePolicyOptions,
): FeedbackSatisfactionTurnStore | undefined => {
  if (options.turnStore) return options.turnStore;
  if (!options.db || !options.userId) return;

  const scope = { db: options.db, userId: options.userId, workspaceId: options.workspaceId };
  return {
    resolve: (userMessageId) => resolveJudgedTurn(scope, userMessageId),
    save: (input) => saveJudgedTurnFeedback(scope, input),
  };
};

const resolveJudge = (
  options: CreateFeedbackSatisfactionJudgePolicyOptions = {},
): FeedbackSatisfactionJudge => {
  if (options.judge) {
    return options.judge;
  }

  if (!options.db || !options.userId) {
    throw new TypeError(
      'Feedback satisfaction judge requires either an injected judge or both db and userId.',
    );
  }

  return new FeedbackSatisfactionJudgeAgentService(
    options.db,
    options.userId,
    {
      model: options.model,
      provider: options.provider,
    },
    options.workspaceId,
  );
};

/** A failed read only costs the judge its context; the judgement still runs. */
const readTurn = async (
  turnStore: FeedbackSatisfactionTurnStore | undefined,
  userMessageId: string | undefined,
) => {
  if (!turnStore || !userMessageId) return null;
  try {
    return await turnStore.resolve(userMessageId);
  } catch (error) {
    log('resolve judged turn failed for %s: %O', userMessageId, error);
    return null;
  }
};

/** Storing the judgement is a side record; a failure must not drop the feedback signal. */
const writeFeedback = async (
  turnStore: FeedbackSatisfactionTurnStore,
  input: Parameters<FeedbackSatisfactionTurnStore['save']>[0],
) => {
  try {
    await turnStore.save(input);
  } catch (error) {
    log('save operation feedback failed for %s: %O', input.turn.operationId, error);
  }
};

/**
 * Creates the source handler for the feedback satisfaction judge.
 *
 * Triggering workflow:
 *
 * `agent.user.message`
 *   -> {@link createFeedbackSatisfactionJudgeProcessor}
 *     -> `signal.feedback.satisfaction`
 *
 * Upstream:
 * - `agent.user.message`
 *
 * Downstream:
 * - configured {@link FeedbackSatisfactionJudge}
 */
export const createFeedbackSatisfactionJudgeProcessor = (
  options: CreateFeedbackSatisfactionJudgePolicyOptions = {},
) => {
  const judge = resolveJudge(options);
  const turnStore = resolveTurnStore(options);

  return defineSourceHandler(
    AGENT_SIGNAL_SOURCE_TYPES.agentUserMessage,
    `${AGENT_SIGNAL_SOURCE_TYPES.agentUserMessage}:feedback-satisfaction-judge`,
    async (source, ctx): Promise<RuntimeProcessorResult | void> => {
      const triggerMessageId = source.payload.messageId;
      let turn: JudgedTurn | null = null;
      let judgement: AgentSignalFeedbackSatisfactionStagePayload | null = null;
      const classifier: SatisfactionClassifierService = {
        // Resolved here, not up front: classify only runs after the free skips (first message,
        // daily budget), so a skipped message costs no parent-chain read.
        async classify(input) {
          turn = await readTurn(turnStore, triggerMessageId);
          const payload = await judge.judgeSatisfaction({
            ...input,
            ...(turn && { priorTurn: { fault: turn.fault, reply: turn.reply } }),
          });

          judgement = FeedbackSatisfactionStagePayloadSchema.parse(payload);
          return judgement;
        },
      };
      const result = await classifySatisfaction(source, ctx, {
        diagnostics: options.classifierDiagnostics,
        satisfactionBudget: options.classifierBudget,
        satisfactionClassifier: classifier,
      });

      if (result.type === 'continue') {
        // Assigned inside `classify`, which control-flow narrowing cannot see.
        const judged = turn as JudgedTurn | null;
        const payload = judgement as AgentSignalFeedbackSatisfactionStagePayload | null;
        if (turnStore && judged?.operationId && triggerMessageId && payload) {
          await writeFeedback(turnStore, {
            payload,
            triggerMessageId,
            turn: { ...judged, operationId: judged.operationId },
          });
        }

        return transitionToSignals(result.value).result;
      }

      return result.result;
    },
  );
};
