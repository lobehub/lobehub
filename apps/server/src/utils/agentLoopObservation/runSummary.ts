import type { RunEngineNote } from '@lobechat/types';

import { DeliveryObservation } from './delivery';
import { currentObservationScope, getAgentLoopObservers, notifyObserver } from './registry';
import { currentStep } from './step';
import { emitOperationLog } from './stepLog';

/** The parts of an agent state the run summary reads; all optional, a partial state still logs. */
export interface RunSummaryState {
  cost?: { total?: number } | null;
  createdAt?: string;
  error?: { attribution?: unknown; type?: unknown } | null;
  origin?: { engineNote?: RunEngineNote; trigger?: string } | null;
  status?: string;
  stepCount?: number;
  usage?: {
    compression?: { count?: number; totalTimeMs?: number };
    humanInteraction?: { totalWaitingTimeMs?: number };
    llm?: {
      apiCalls?: number;
      processingTimeMs?: number;
      tokens?: { input?: number; output?: number };
    };
    tools?: {
      byTool?: Array<{ calls?: number; name?: string; totalTimeMs?: number }>;
      totalCalls?: number;
      totalTimeMs?: number;
    };
  } | null;
}

const TOP_TOOLS = 5;

/** Why a run has its engine, in the fields both engines log it with. */
export const engineNoteFields = (note: RunEngineNote | undefined) =>
  note && {
    engineBy: note.by,
    engineFallback: note.fallback,
    enginePercent: note.percent,
    engineShare: note.share,
  };

/**
 * One `agent.run` line when a run stops (finished, failed or parked): the totals the state keeps
 * across every delivery and Pod (steps, LLM and tool calls and time, tokens, time waiting for a
 * human, cost, wall time since creation), plus what this delivery saw itself (its steps and phase
 * totals). Phase totals of the whole run are the sum of its `agent.step` lines, which the
 * per-operation sampling keeps complete; deliveries per run (Pod hand-offs) are its
 * `agent.delivery` lines.
 */
export const logAgentRunSummary = ({
  operationId,
  reason,
  state,
}: {
  operationId: string;
  reason?: string;
  state: RunSummaryState | undefined;
}) => {
  const createdAt = state?.createdAt ? Date.parse(state.createdAt) : Number.NaN;
  const usage = state?.usage ?? undefined;
  const topTools = [...(usage?.tools?.byTool ?? [])]
    .sort((a, b) => (b.totalTimeMs ?? 0) - (a.totalTimeMs ?? 0))
    .slice(0, TOP_TOOLS)
    .map((tool) => ({ calls: tool.calls ?? 0, ms: tool.totalTimeMs ?? 0, name: tool.name }));

  const delivery = currentObservationScope()?.delivery;
  const thisDelivery =
    delivery instanceof DeliveryObservation
      ? (() => {
          const { phasesMs, steps } = delivery.summarize(200);
          // The step that ends the run is still running (this is its `finishOperation` or
          // `failStep`) and joins the delivery only when it finishes: add its phases so far.
          const ending = currentStep();
          if (!ending || ending.isFinished) return { phasesMs, steps: steps.length };
          for (const [phase, ms] of Object.entries(ending.timer.phases)) {
            phasesMs[phase] = (phasesMs[phase] ?? 0) + ms;
          }
          return { phasesMs, steps: steps.length + 1 };
        })()
      : undefined;

  const summary = {
    event: 'agent.run',
    operationId,
    reason,
    status: state?.status,
    trigger: state?.origin?.trigger,
    // Never the message, which can quote what somebody wrote.
    ...(state?.status === 'error' &&
      state.error && { attribution: state.error.attribution, errorType: state.error.type }),
    steps: state?.stepCount,
    ...(Number.isFinite(createdAt) && { wallMs: Math.max(0, Date.now() - createdAt) }),
    ...(usage?.compression && {
      compression: { calls: usage.compression.count, ms: usage.compression.totalTimeMs },
    }),
    humanWaitMs: usage?.humanInteraction?.totalWaitingTimeMs,
    llm: {
      calls: usage?.llm?.apiCalls,
      inputTokens: usage?.llm?.tokens?.input,
      ms: usage?.llm?.processingTimeMs,
      outputTokens: usage?.llm?.tokens?.output,
    },
    tools: { calls: usage?.tools?.totalCalls, ms: usage?.tools?.totalTimeMs, top: topTools },
    ...(typeof state?.cost?.total === 'number' && { cost: state.cost.total }),
    ...engineNoteFields(state?.origin?.engineNote),
    ...(thisDelivery && { thisDelivery }),
  };

  try {
    emitOperationLog(summary);
    notifyObserver(getAgentLoopObservers().run, summary);
  } catch {
    // Observation never fails the run.
  }
};
