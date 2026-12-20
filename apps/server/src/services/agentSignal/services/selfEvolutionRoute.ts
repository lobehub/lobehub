import {
  DEFAULT_CHANNEL_ROUTING_MODEL,
  DEFAULT_CHANNEL_ROUTING_PROVIDER,
} from '@lobechat/business-const';
import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  chainSelfEvolutionRouteDecision,
  SELF_EVOLUTION_ROUTE_PROMPT_VERSION,
  SELF_EVOLUTION_ROUTE_TARGETS,
  type SelfEvolutionRouteTarget,
} from '@lobechat/prompts';
import { RequestTrigger, type SignalDecisionVerdict } from '@lobechat/types';
import debug from 'debug';

import type { LobeChatDatabase } from '@/database/type';
import { AiGenerationService } from '@/server/services/aiGeneration';

import { recordSignalDecision } from '../persistence/recordDecision';

const log = debug('lobe-server:agent-signal:self-evolution-route');

/** `signals.source` / persistence key of every routing decision. */
export const SELF_EVOLUTION_ROUTE_SOURCE = 'self-evolution-route';
export const SELF_EVOLUTION_ROUTE_PIPELINE_VERSION = `self-evolution-route@${SELF_EVOLUTION_ROUTE_PROMPT_VERSION}`;

/**
 * Below this, the router would not act on its own choice once it leaves shadow mode. Read off the
 * chosen option's probability, never the answer's `confidence` (a concentration, not a chance).
 */
export const SELF_EVOLUTION_ROUTE_MIN_PROBABILITY = 0.7;

/** Candidate text is cut here: a routing decision needs the statement, not the whole topic. */
const MAX_CANDIDATE_CHARS = 600;

export type SelfEvolutionRouteOrigin = 'expertise' | 'feedback';

export interface SelfEvolutionRouteDecision {
  latencyMs: number;
  model: string;
  probabilities: Partial<Record<SelfEvolutionRouteTarget, number>>;
  probability: number;
  target: SelfEvolutionRouteTarget;
}

export interface SelfEvolutionRouteRecordInput {
  agentId: string;
  /** Stable per candidate, so a replayed ingestion records the same decision once. */
  externalId: string;
  /** How sure the existing pipeline was, when it says. */
  legacyConfidence?: number;
  /** Where the existing pipeline sent it, e.g. `skill`, `memory+skill`, `expertise`. */
  legacyTarget: string;
  origin: SelfEvolutionRouteOrigin;
  text: string;
  topicId?: string;
}

const isTarget = (value: string): value is SelfEvolutionRouteTarget =>
  (SELF_EVOLUTION_ROUTE_TARGETS as readonly string[]).includes(value);

/**
 * The single router of the unified self-evolution pipeline, in shadow mode.
 *
 * Asks the decision model which asset one learning candidate belongs to and records the answer next
 * to where the existing pipeline actually sent it, in `signal_decisions`. Nothing is written to any
 * asset: the existing pipelines keep deciding until the recorded decisions are reviewed by hand
 * (`signal_decision_labels`, `misrouted` / `correct`) and the misroute rate is known.
 *
 * Never throws: a failed decision or record is logged and the caller's pipeline carries on.
 */
export class SelfEvolutionRouteService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /** Off with `AGENT_SIGNAL_ROUTE_SHADOW=0`; on by default, since it only records. */
  static get enabled() {
    return process.env.AGENT_SIGNAL_ROUTE_SHADOW !== '0';
  }

  /** Asks the decision model; `undefined` when it fails or refuses. */
  decide = async (
    text: string,
    tracing: { agentId?: string; topicId?: string } = {},
  ): Promise<SelfEvolutionRouteDecision | undefined> => {
    if (!SelfEvolutionRouteService.enabled || !text.trim()) return;
    const started = Date.now();
    try {
      const { questions, state } = chainSelfEvolutionRouteDecision({
        text: text.slice(0, MAX_CANDIDATE_CHARS),
      });
      const response = await new AiGenerationService(this.db, this.userId, this.workspaceId).decide(
        {
          model: DEFAULT_CHANNEL_ROUTING_MODEL,
          provider: DEFAULT_CHANNEL_ROUTING_PROVIDER,
          questions,
          state,
        },
        {
          metadata: { trigger: RequestTrigger.AgentSignal },
          tracing: {
            ...tracing,
            promptVersion: SELF_EVOLUTION_ROUTE_PROMPT_VERSION,
            scenario: TRACING_SCENARIOS.SelfEvolutionRoute,
            schemaName: 'self_evolution_route_decision',
          },
        },
      );
      const answer = response.answers.target;
      if (answer.type !== 'choice' || !isTarget(answer.choice)) return;

      const probabilities = (answer.probabilities ??
        {}) as SelfEvolutionRouteDecision['probabilities'];
      return {
        latencyMs: Date.now() - started,
        model: response.model,
        probabilities,
        // A provider without a distribution reports only the choice: treat it as unsure.
        probability: probabilities[answer.choice] ?? 0,
        target: answer.choice,
      };
    } catch (error) {
      log('decide failed: %O', error);
      return;
    }
  };

  /** Records a decision next to where the existing pipeline sent the same candidate. */
  record = async (
    decision: SelfEvolutionRouteDecision | undefined,
    input: SelfEvolutionRouteRecordInput,
  ) => {
    if (!decision) return;
    const confident = decision.probability >= SELF_EVOLUTION_ROUTE_MIN_PROBABILITY;
    const verdicts: SignalDecisionVerdict[] = [
      {
        confidence: decision.probability,
        latencyMs: decision.latencyMs,
        mode: 'shadow',
        policyId: 'self-evolution-route',
        reason: decision.target,
        verdict: confident ? 'allow' : 'abstain',
        version: 1,
      },
      {
        confidence: input.legacyConfidence ?? 1,
        latencyMs: 0,
        mode: 'enforce',
        policyId: `legacy-${input.origin}`,
        reason: input.legacyTarget,
        verdict: 'allow',
        version: 1,
      },
    ];

    try {
      await recordSignalDecision(this.db, {
        agentId: input.agentId,
        decision: {
          finalReason: confident ? 'shadow' : 'shadow-unsure',
          metadata: {
            configRevision: SELF_EVOLUTION_ROUTE_PROMPT_VERSION,
            extra: {
              agrees: input.legacyTarget.split('+').includes(decision.target),
              legacyTarget: input.legacyTarget,
              model: decision.model,
              origin: input.origin,
              probabilities: decision.probabilities,
            },
          },
          // Shadow: the router acted on nothing.
          outcome: 'skip',
          pipelineVersion: SELF_EVOLUTION_ROUTE_PIPELINE_VERSION,
          toTag: decision.target,
          topicId: input.topicId,
          verdicts,
        },
        scopeKey: `self-evolution:${input.agentId}`,
        signal: {
          externalId: input.externalId,
          payload: { origin: input.origin, text: input.text.slice(0, MAX_CANDIDATE_CHARS) },
          source: SELF_EVOLUTION_ROUTE_SOURCE,
          sourceType: SELF_EVOLUTION_ROUTE_SOURCE,
          type: `candidate.${input.origin}`,
        },
        userId: this.userId,
        workspaceId: this.workspaceId,
      });
    } catch (error) {
      log('record failed for %s: %O', input.externalId, error);
    }
  };

  /** {@link decide} then {@link record}, for callers with nothing to run in between. */
  route = async (input: SelfEvolutionRouteRecordInput) =>
    this.record(
      await this.decide(input.text, { agentId: input.agentId, topicId: input.topicId }),
      input,
    );
}
