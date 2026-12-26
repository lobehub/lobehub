import type { StepSnapshot } from '../types';
import { missingModelEvidence, resolveContextEngineSteps } from './contextEngine';

/** Only generation controls may be copied into a replay. Routing, headers,
 * credentials and debugging fields are never forwarded to another model. */
export const MODEL_GENERATION_KEYS = [
  'effort',
  'frequency_penalty',
  'max_tokens',
  'max_completion_tokens',
  'parallel_tool_calls',
  'presence_penalty',
  'reasoning',
  'reasoning_effort',
  'response_format',
  'seed',
  'stop',
  'temperature',
  'thinking',
  'thinkingBudget',
  'thinkingLevel',
  'tool_choice',
  'top_k',
  'top_p',
] as const;

/** The controls the previous engine may record on `context.payload`. */
const RUNTIME_PARAM_KEYS = [
  'frequency_penalty',
  'max_tokens',
  'presence_penalty',
  'reasoning',
  'reasoning_effort',
  'stop',
  'temperature',
  'top_k',
  'top_p',
] as const;

type ModelPayload = {
  /** Definitions actually present on this step, before legacy inheritance. */
  currentTools?: unknown[];
  params?: Record<string, unknown>;
  tools?: unknown[];
};

const cache = new WeakMap<
  readonly StepSnapshot[],
  { length: number; payloads: Map<number, ModelPayload> }
>();
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Go records the complete model request (minus messages) as CE input.
 * Older runtime traces keep a partial request on context.payload and may
 * record an unchanged toolset once. Resolve refs once per immutable snapshot,
 * including when inspecting all calls of a long trajectory. */
export function modelPayloadAt(steps: readonly StepSnapshot[], stepIndex: number): ModelPayload {
  const cached = cache.get(steps);
  if (cached?.length === steps.length) return cached.payloads.get(stepIndex) ?? {};
  const engines = resolveContextEngineSteps(steps);
  const payloads = new Map<number, ModelPayload>();
  let tools: unknown[] | undefined;
  for (const step of [...steps].sort((a, b) => a.stepIndex - b.stepIndex)) {
    if (missingModelEvidence(step)) {
      tools = undefined;
      continue;
    }
    const input = step.loop ? record(engines.get(step)?.input) : {};
    const runtime = record(step.context?.payload);
    const complete =
      !!step.loop && step.stepType === 'call_llm' && engines.get(step)?.input !== undefined;
    const params: Record<string, unknown> = {};
    for (const key of step.loop ? MODEL_GENERATION_KEYS : RUNTIME_PARAM_KEYS) {
      const source = complete || runtime[key] === undefined ? input : runtime;
      if (source[key] !== undefined) params[key] = source[key];
    }
    // An omitted toolset in a complete model request means this call has
    // no tools. Do not re-enable a tool removed by a model switch.
    const raw = complete ? input.tools : (runtime.tools ?? input.tools);
    const currentTools = Array.isArray(raw) ? raw : complete ? [] : undefined;
    if (currentTools !== undefined) tools = currentTools;
    payloads.set(step.stepIndex, {
      currentTools,
      params: Object.keys(params).length ? params : undefined,
      tools,
    });
  }
  cache.set(steps, { length: steps.length, payloads });
  return payloads.get(stepIndex) ?? {};
}

/** The function definitions to show for one step. The previous engine records
 * them only on the steps that rebuilt them, and only those steps show them. */
export const shownTools = (step: StepSnapshot, steps: readonly StepSnapshot[]) =>
  step.loop
    ? modelPayloadAt(steps, step.stepIndex).tools
    : (step.context?.payload as { tools?: unknown[] } | undefined)?.tools;

/** A detached Go step has no preceding pool. Materialize its model parameters
 * without expanding or editing the archived snapshot. */
export function resolvedContext(step: StepSnapshot, steps: readonly StepSnapshot[]) {
  if (!step.loop || step.stepType !== 'call_llm') return step.context;
  const { params, tools } = modelPayloadAt(steps, step.stepIndex);
  if (!params && !tools) return step.context;
  return {
    phase: 'call_llm',
    ...step.context,
    payload: { ...record(step.context?.payload), ...params, ...(tools && { tools }) },
  };
}
