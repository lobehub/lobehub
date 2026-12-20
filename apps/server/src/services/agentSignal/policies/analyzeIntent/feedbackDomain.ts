import type { RuntimeProcessorResult } from '@lobechat/agent-signal';

import type { LobeChatDatabase } from '@/database/type';

import { classifyDomain, transitionToSignals } from '../../processors';
import { defineSignalHandler } from '../../runtime/middleware';
import type {
  ClassifierDiagnosticsService,
  DomainClassifierService,
  SkillIntentClassifierService,
} from '../../services';
import { SelfEvolutionRouteService } from '../../services/selfEvolutionRoute';
import { AGENT_SIGNAL_POLICY_SIGNAL_TYPES, type SignalFeedbackSatisfaction } from '../types';
import {
  type FeedbackDomainJudgeAgentModelConfig,
  type FeedbackDomainJudgeAgentResult,
  FeedbackDomainJudgeAgentService,
} from './feedbackDomainAgent';
import { classifySkillIntent, SkillIntentClassifierAgentService } from './skillIntent';

interface FeedbackDomainJudgeResolverInput {
  agentId?: SignalFeedbackSatisfaction['payload']['agentId'];
  chain: SignalFeedbackSatisfaction['chain'];
  feedback: Pick<
    SignalFeedbackSatisfaction['payload'],
    'confidence' | 'evidence' | 'message' | 'messageId' | 'reason' | 'result' | 'serializedContext'
  >;
  source: SignalFeedbackSatisfaction['source'];
  sourceHints: SignalFeedbackSatisfaction['payload']['sourceHints'];
  topicId: SignalFeedbackSatisfaction['payload']['topicId'];
}

/**
 * Dependencies for the feedback-domain judge signal handler.
 */
export interface CreateFeedbackDomainJudgeSignalHandlerOptions {
  /** Optional diagnostics sink for malformed structured classifier output. */
  classifierDiagnostics?: ClassifierDiagnosticsService;
  resolveDomains?: (
    input: FeedbackDomainJudgeResolverInput,
  ) => Promise<FeedbackDomainJudgeAgentResult['targets']>;
  /** Optional skill-intent classifier used after skill-domain routing. */
  skillIntentClassifier?: SkillIntentClassifierService;
}

/**
 * Factory options for the feedback-domain task agent.
 */
export interface CreateFeedbackDomainJudgePolicyOptions {
  feedbackDomainJudge?: Partial<FeedbackDomainJudgeAgentModelConfig> & {
    db: LobeChatDatabase;
    userId: string;
    workspaceId?: string;
  };
  skillIntentClassifier?: Partial<FeedbackDomainJudgeAgentModelConfig> & {
    db: LobeChatDatabase;
    userId: string;
    workspaceId?: string;
  };
}

const createDomainResolver = (
  options: CreateFeedbackDomainJudgePolicyOptions = {},
): CreateFeedbackDomainJudgeSignalHandlerOptions['resolveDomains'] => {
  const runtimeDeps = options.feedbackDomainJudge;

  if (!runtimeDeps) return undefined;

  return async (signal) => {
    const agent = new FeedbackDomainJudgeAgentService(
      runtimeDeps.db,
      runtimeDeps.userId,
      runtimeDeps,
      runtimeDeps.workspaceId,
    );
    // The unified router decides this lane: it runs alongside the old domain judge, and the
    // judge's answer is kept as the fallback when the router is unsure or unavailable and as the
    // comparison recorded next to every decision.
    const router = new SelfEvolutionRouteService(
      runtimeDeps.db,
      runtimeDeps.userId,
      runtimeDeps.workspaceId,
    );
    const { agentId } = signal;
    const pendingDecision = agentId
      ? router.decide(signal.feedback.message, { agentId, topicId: signal.topicId })
      : undefined;

    const { targets: judged } = await agent.judgeDomains({
      evidence: signal.feedback.evidence,
      message: signal.feedback.message,
      reason: signal.feedback.reason,
      result: signal.feedback.result,
      serializedContext: signal.feedback.serializedContext,
    });
    if (!agentId || !pendingDecision) return judged;

    const decision = await pendingDecision;
    const routed = SelfEvolutionRouteService.feedbackEnforced
      ? SelfEvolutionRouteService.toFeedbackTargets(decision)
      : undefined;
    await router.record(decision, {
      agentId,
      enforced: Boolean(routed),
      externalId: `feedback:${signal.feedback.messageId}`,
      legacyConfidence: Math.max(0, ...judged.map((target) => target.confidence)),
      legacyTarget: judged.map((target) => target.target).join('+'),
      origin: 'feedback',
      text: signal.feedback.message,
      topicId: signal.topicId,
    });
    if (!routed) return judged;

    const targets = routed.map((item) => ({
      confidence: item.confidence,
      evidence: signal.feedback.evidence,
      reason: `self-evolution-route: ${item.target} p=${item.confidence.toFixed(2)}`,
      target: item.domain,
    }));
    return targets;
  };
};

export const createSkillIntentClassifier = (
  options: CreateFeedbackDomainJudgePolicyOptions = {},
): SkillIntentClassifierService | undefined => {
  const runtimeDeps = options.skillIntentClassifier;

  if (!runtimeDeps) return undefined;

  return new SkillIntentClassifierAgentService(
    runtimeDeps.db,
    runtimeDeps.userId,
    runtimeDeps,
    runtimeDeps.workspaceId,
  );
};

/**
 * Creates the signal handler for routing satisfaction signals into domain signals.
 *
 * Triggering workflow:
 *
 * {@link createFeedbackSatisfactionJudgeProcessor}
 *   -> `signal.feedback.satisfaction`
 *     -> {@link createFeedbackDomainJudgeSignalHandler}
 *
 * Upstream:
 * - {@link createFeedbackSatisfactionJudgeProcessor}
 *
 * Downstream:
 * - `signal.feedback.domain.memory`
 * - `signal.feedback.domain.prompt`
 * - `signal.feedback.domain.skill`
 * - `signal.feedback.domain.none`
 */
export const createFeedbackDomainJudgeSignalHandler = (
  options: CreateFeedbackDomainJudgeSignalHandlerOptions = {},
) => {
  const resolveDomains = options.resolveDomains;
  const skillIntentClassifier = options.skillIntentClassifier;

  return defineSignalHandler(
    AGENT_SIGNAL_POLICY_SIGNAL_TYPES.feedbackSatisfaction,
    'signal.feedback-domain-judge',
    async (signal, ctx): Promise<RuntimeProcessorResult | void> => {
      const enrichSkillTargets = async (
        targets: FeedbackDomainJudgeAgentResult['targets'],
      ): Promise<FeedbackDomainJudgeAgentResult['targets']> => {
        return Promise.all(
          targets.map(async (target) => {
            if (target.target !== 'skill') return target;

            const classification = await classifySkillIntent(
              {
                message: signal.payload.message,
                serializedContext: signal.payload.serializedContext,
              },
              {
                diagnostics: options.classifierDiagnostics,
                fallback: skillIntentClassifier,
                scopeKey: ctx.scopeKey,
                sourceId: signal.source?.sourceId,
              },
            );

            return {
              ...target,
              skillActionIntent: classification.actionIntent,
              skillIntentError: classification.classifierError,
              skillIntentConfidence: classification.confidence,
              skillIntentExplicitness: classification.explicitness,
              skillIntentReason: classification.reason,
              skillRoute: classification.route,
            };
          }),
        );
      };
      const classifier: DomainClassifierService | undefined = resolveDomains
        ? {
            async classify(input) {
              const targets = await resolveDomains({
                agentId: input.payload.agentId,
                chain: input.chain,
                feedback: {
                  confidence: input.payload.confidence,
                  evidence: input.payload.evidence,
                  message: input.payload.message,
                  messageId: input.payload.messageId,
                  reason: input.payload.reason,
                  result: input.payload.result,
                  serializedContext: input.payload.serializedContext,
                },
                source: input.source,
                sourceHints: input.payload.sourceHints,
                topicId: input.payload.topicId,
              });

              return enrichSkillTargets(targets);
            },
          }
        : undefined;
      const result = await classifyDomain(signal, ctx, {
        diagnostics: options.classifierDiagnostics,
        domainClassifier: classifier,
      });

      if (result.type === 'continue') {
        return transitionToSignals(result.value, {
          maxSignals: 4,
          reason: result.reason,
        }).result;
      }

      if (result.reason === 'neutral feedback satisfaction') {
        return;
      }

      if (result.reason === 'domain classifier unavailable') {
        return;
      }

      return result.result;
    },
  );
};

export const createFeedbackDomainResolver = (
  options: CreateFeedbackDomainJudgePolicyOptions = {},
) => {
  return createDomainResolver(options);
};
