import { resolvePayloads } from '../analysis/contextLint';
import type { ExecutionSnapshot, StepSnapshot } from '../types';
import { missingModelEvidence } from '../utils/contextEngine';
import { MODEL_GENERATION_KEYS, modelPayloadAt } from '../utils/modelPayload';

type CallSteps = Pick<ExecutionSnapshot, 'steps'>;

/** One `call_llm` step frozen out of a snapshot, ready to be re-issued. */
export interface FrozenCall {
  /** Recorded by the Go engine, which keeps the complete model request. */
  loop?: true;
  messages: unknown[];
  /** Recorded sampling and reasoning controls, when available. */
  params?: Record<string, unknown>;
  stepIndex: number;
  /** LLM function definitions visible to the model at this step, if recorded. */
  tools?: unknown[];
}

export interface ModelTarget {
  /** `provider/model` as the user typed it, used for display. */
  label: string;
  model: string;
  provider: string;
}

export function requireFrozenRequest(step: StepSnapshot) {
  const missing = missingModelEvidence(step);
  if (missing)
    throw new Error(`Step ${step.stepIndex} is missing its ${missing}. Cannot replay this step.`);
}

/**
 * Pick the `call_llm` step to replay. Defaults to the LAST one: a bad answer is
 * almost always the final assistant turn, and earlier steps are usually tool
 * plumbing. `stepIndex` addresses the snapshot's own step numbering, not the
 * position within the `call_llm` subset, so it lines up with `agent-tracing
 * inspect -s <n>`.
 */
export const selectFrozenCall = (
  snapshot: CallSteps,
  stepIndex?: number,
): FrozenCall | undefined => {
  const requested =
    stepIndex === undefined
      ? snapshot.steps.findLast((step) => step.stepType === 'call_llm')
      : snapshot.steps.find((step) => step.stepIndex === stepIndex);
  if (requested) requireFrozenRequest(requested);
  const { payloads } = resolvePayloads(snapshot);
  if (payloads.length === 0) return undefined;

  const picked =
    stepIndex === undefined
      ? payloads.at(-1)
      : payloads.find((payload) => payload.stepIndex === stepIndex);
  if (!picked) return undefined;

  return {
    ...recordedByGo(snapshot, picked.stepIndex),
    messages: picked.messages,
    params: resolveStepParams(snapshot, picked.stepIndex),
    stepIndex: picked.stepIndex,
    tools: resolveStepTools(snapshot, picked.stepIndex),
  };
};

/** The provider controls used by this call, when the recorder captured them. */
export const resolveStepParams = (
  snapshot: CallSteps,
  stepIndex: number,
): Record<string, unknown> | undefined => modelPayloadAt(snapshot.steps, stepIndex).params;

export const resolveStepTools = (snapshot: CallSteps, stepIndex: number): unknown[] | undefined =>
  modelPayloadAt(snapshot.steps, stepIndex).tools;

/** List the `call_llm` step indexes a snapshot can replay, for error messages. */
export const listReplayableSteps = (snapshot: CallSteps): number[] =>
  resolvePayloads(snapshot).payloads.map((payload) => payload.stepIndex);

/**
 * Parse `--model a/b,c/d` into provider/model pairs. A bare model name inherits
 * the provider the snapshot ran on, so `--model gpt-5` works when replaying an
 * op that already targeted a provider.
 */
export const parseModelTargets = (spec: string, fallbackProvider?: string): ModelTarget[] => {
  const targets: ModelTarget[] = [];

  for (const raw of spec.split(',')) {
    const entry = raw.trim();
    if (!entry) continue;

    const slash = entry.indexOf('/');
    const provider = slash > 0 ? entry.slice(0, slash) : fallbackProvider;
    const model = slash > 0 ? entry.slice(slash + 1) : entry;

    if (!provider) {
      throw new Error(
        `Cannot resolve a provider for "${entry}" — pass it as "provider/model" ` +
          `(the snapshot does not record one).`,
      );
    }
    if (!model) throw new Error(`Invalid model target: "${entry}"`);

    targets.push({ label: `${provider}/${model}`, model, provider });
  }

  if (targets.length === 0) throw new Error('No model targets provided');
  return targets;
};

export interface BuildReplayRequestParams {
  call: FrozenCall;
  maxTokens?: number;
  target: ModelTarget;
  temperature?: number;
  withTools?: boolean;
}

/** Marks a call of a Go step. */
export const recordedByGo = (snapshot: CallSteps, stepIndex: number): Pick<FrozenCall, 'loop'> =>
  snapshot.steps.find((step) => step.stepIndex === stepIndex)?.loop ? { loop: true } : {};

/** Only inert function declarations belong in a model-only replay. Native
 * provider tools or execution descriptors could cause real external effects. */
function replayTool(tool: unknown) {
  const def = tool as { type?: unknown; function?: Record<string, unknown> } | null;
  const fn = def?.function;
  if (def?.type !== 'function' || typeof fn?.name !== 'string' || !fn.name) {
    throw new Error('Only function declarations can be replayed. Use --no-tools to omit tools.');
  }
  const { name, description, parameters, strict } = fn;
  return {
    type: 'function',
    function: {
      name,
      ...(typeof description === 'string' && { description }),
      ...(parameters && typeof parameters === 'object' && !Array.isArray(parameters)
        ? { parameters }
        : {}),
      ...(typeof strict === 'boolean' && { strict }),
    },
  };
}

/**
 * Rebuild the chat request from a frozen call: messages, tools and whatever
 * generation parameters the trace recorded are carried over, then explicit
 * overrides are applied on top, so the model is the only variable.
 *
 * Older traces may omit generation parameters, so those calls still use
 * the replay target's current defaults.
 */
export const buildReplayRequest = ({
  call,
  maxTokens,
  target,
  temperature,
  withTools = true,
}: BuildReplayRequestParams): Record<string, unknown> => {
  const request: Record<string, unknown> = {
    messages: call.messages,
    model: target.model,
    responseMode: 'json',
    stream: false,
  };

  const includeTools = withTools && !!call.tools?.length;
  for (const key of MODEL_GENERATION_KEYS) {
    if (!includeTools && (key === 'tool_choice' || key === 'parallel_tool_calls')) continue;
    if (call.params?.[key] !== undefined) request[key] = call.params[key];
  }
  if (includeTools) request.tools = call.loop ? call.tools?.map(replayTool) : call.tools;
  if (temperature !== undefined) request.temperature = temperature;
  if (maxTokens !== undefined) {
    if (request.max_completion_tokens !== undefined) {
      delete request.max_tokens;
      request.max_completion_tokens = maxTokens;
    } else request.max_tokens = maxTokens;
  }

  return request;
};

/** Assistant text out of an OpenAI- or Anthropic-shaped completion body. */
export const extractCompletionText = (body: unknown): string => {
  const shaped = body as {
    choices?: Array<{ message?: { content?: unknown } }>;
    content?: Array<{ text?: unknown }>;
  };

  const openai = shaped?.choices?.[0]?.message?.content;
  if (typeof openai === 'string') return openai;

  const anthropic = shaped?.content
    ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('');
  if (anthropic) return anthropic;

  return '';
};

/** Tool calls requested by the replayed completion, normalized for display. */
export const extractToolCalls = (body: unknown): Array<{ arguments?: string; name: string }> => {
  const calls = (
    body as {
      choices?: Array<{
        message?: { tool_calls?: Array<{ function?: { arguments?: string; name?: string } }> };
      }>;
    }
  )?.choices?.[0]?.message?.tool_calls;

  if (!Array.isArray(calls)) return [];

  return calls
    .map((call) => ({ arguments: call.function?.arguments, name: call.function?.name ?? '' }))
    .filter((call) => call.name);
};
