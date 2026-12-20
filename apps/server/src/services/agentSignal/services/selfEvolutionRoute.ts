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

/**
 * A runner-up this likely is also acted on: one feedback message can teach a memory and a skill
 * at once, and a single choice only names one of them.
 */
export const SELF_EVOLUTION_ROUTE_SECOND_PROBABILITY = 0.3;

/**
 * Where each routed asset lands in the same-turn feedback lane. Only memory and skill have a
 * writer there today; `prompt` is the lane's own name for the system role (a no-op lane for now),
 * and expertise / knowledge have no same-turn writer yet, so they stop here.
 */
export const SELF_EVOLUTION_FEEDBACK_DOMAIN: Record<
  SelfEvolutionRouteTarget,
  'memory' | 'none' | 'prompt' | 'skill'
> = {
  expertise: 'none',
  knowledge: 'none',
  memory: 'memory',
  none: 'none',
  skill: 'skill',
  system_role: 'prompt',
};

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
  /**
   * The router's choice took effect and the existing pipeline only ran alongside it. Unset: shadow,
   * the existing pipeline decided.
   */
  enforced?: boolean;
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
 * The single router of the unified self-evolution pipeline.
 *
 * Asks the decision model which asset one learning candidate belongs to and records the answer next
 * to what the existing pipeline judged, in `signal_decisions`, so either side can be reviewed by
 * hand (`signal_decision_labels`, `misrouted` / `correct`). Same-turn feedback acts on the router's
 * choice ({@link SelfEvolutionRouteService.feedbackEnforced}); expertise ingestion only records.
 *
 * Never throws: a failed decision or record is logged and the caller's pipeline carries on.
 */
export class SelfEvolutionRouteService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /** Off with `AGENT_SIGNAL_ROUTE_SHADOW=0`: no router call at all, every lane on its old judge. */
  static get enabled() {
    return process.env.AGENT_SIGNAL_ROUTE_SHADOW !== '0';
  }

  /**
   * Whether same-turn feedback goes where the router says. Back to the old domain judge with
   * `AGENT_SIGNAL_FEEDBACK_ROUTE=legacy`, which keeps the router recording in shadow.
   */
  static get feedbackEnforced() {
    return (
      SelfEvolutionRouteService.enabled && process.env.AGENT_SIGNAL_FEEDBACK_ROUTE !== 'legacy'
    );
  }

  /**
   * The feedback-lane targets a decision acts on, or `undefined` when it is too unsure to act and
   * the old judge should decide. The top choice, plus a runner-up the model also gave real weight
   * to when it lands in a different lane.
   */
  static toFeedbackTargets = (
    decision: SelfEvolutionRouteDecision | undefined,
  ):
    | {
        confidence: number;
        domain: 'memory' | 'none' | 'prompt' | 'skill';
        target: SelfEvolutionRouteTarget;
      }[]
    | undefined => {
    if (!decision || decision.probability < SELF_EVOLUTION_ROUTE_MIN_PROBABILITY) return;
    const top = {
      confidence: decision.probability,
      domain: SELF_EVOLUTION_FEEDBACK_DOMAIN[decision.target],
      target: decision.target,
    };
    const runnerUp = (
      Object.entries(decision.probabilities) as [SelfEvolutionRouteTarget, number][]
    )
      .filter(([target]) => target !== decision.target && isTarget(target))
      .sort((a, b) => b[1] - a[1])[0];
    if (
      runnerUp &&
      runnerUp[1] >= SELF_EVOLUTION_ROUTE_SECOND_PROBABILITY &&
      SELF_EVOLUTION_FEEDBACK_DOMAIN[runnerUp[0]] !== 'none' &&
      SELF_EVOLUTION_FEEDBACK_DOMAIN[runnerUp[0]] !== top.domain
    ) {
      return [
        top,
        {
          confidence: runnerUp[1],
          domain: SELF_EVOLUTION_FEEDBACK_DOMAIN[runnerUp[0]],
          target: runnerUp[0],
        },
      ];
    }
    return [top];
  };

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
    const enforced = Boolean(input.enforced);
    // The feedback lane names the system role `prompt`; compare in its vocabulary.
    const comparable =
      input.origin === 'feedback'
        ? SELF_EVOLUTION_FEEDBACK_DOMAIN[decision.target]
        : decision.target;
    const verdicts: SignalDecisionVerdict[] = [
      {
        confidence: decision.probability,
        latencyMs: decision.latencyMs,
        mode: enforced ? 'enforce' : 'shadow',
        policyId: 'self-evolution-route',
        reason: decision.target,
        verdict: confident ? 'allow' : 'abstain',
        version: 1,
      },
      {
        confidence: input.legacyConfidence ?? 1,
        latencyMs: 0,
        mode: enforced ? 'shadow' : 'enforce',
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
          finalReason: enforced ? 'enforce' : confident ? 'shadow' : 'shadow-unsure',
          metadata: {
            configRevision: SELF_EVOLUTION_ROUTE_PROMPT_VERSION,
            extra: {
              agrees: input.legacyTarget.split('+').includes(comparable),
              legacyTarget: input.legacyTarget,
              model: decision.model,
              origin: input.origin,
              probabilities: decision.probabilities,
            },
          },
          // `wake`: the router's choice was acted on; `skip`: it only recorded.
          outcome: enforced ? 'wake' : 'skip',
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
