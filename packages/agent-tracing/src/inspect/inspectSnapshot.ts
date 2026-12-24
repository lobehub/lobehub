import type { ExecutionSnapshot, StepSnapshot } from '../types';
import { resolvedContext, shownTools } from '../utils/modelPayload';
import {
  analyzeAgentSignal,
  renderAgentSignal,
  renderDiff,
  renderEnvContext,
  renderMemory,
  renderMessageDetail,
  renderPayload,
  renderPayloadTools,
  renderSnapshot,
  renderStepDetail,
  renderSystemRole,
  resolveCeSnapshot,
} from '../viewer';

export interface InspectOptions {
  agentSignal?: boolean;
  context?: boolean;
  diff?: string;
  env?: boolean;
  events?: boolean;
  json?: boolean;
  memory?: boolean;
  messages?: boolean;
  msg?: string;
  msgInput?: string;
  payload?: boolean;
  payloadTools?: boolean;
  step?: string;
  systemRole?: boolean;
  tools?: boolean;
}

/** A bad flag combination or an out-of-range step — the caller decides how to report it. */
export class InspectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InspectError';
  }
}

const findStep = (steps: StepSnapshot[], stepIndex: number): StepSnapshot => {
  const step = steps.find((s) => s.stepIndex === stepIndex);
  if (!step) {
    throw new InspectError(
      `Step ${stepIndex} not found. Available: ${steps.map((s) => s.stepIndex).join(', ')}`,
    );
  }
  return step;
};

const getSystemRole = (step: StepSnapshot, allSteps?: StepSnapshot[]): string | undefined => {
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;
  const inputRole = ceEvent?.input?.systemRole;
  if (inputRole) return inputRole;
  const outputMsgs = ceEvent?.output as any[] | undefined;
  const systemMsg = outputMsgs?.find((m: any) => m.role === 'system');
  if (!systemMsg) return undefined;
  return typeof systemMsg.content === 'string'
    ? systemMsg.content
    : JSON.stringify(systemMsg.content, null, 2);
};

const getEnvContent = (step: StepSnapshot, allSteps?: StepSnapshot[]): string | undefined => {
  const ceEvent = resolveCeSnapshot(step, allSteps) as any;
  const outputMsgs = ceEvent?.output as any[] | undefined;
  const envMsg = outputMsgs?.find((m: any) => m.role === 'user');
  if (!envMsg) return undefined;
  return typeof envMsg.content === 'string'
    ? envMsg.content
    : JSON.stringify(envMsg.content, null, 2);
};

const json = (value: unknown) => JSON.stringify(value ?? null, null, 2);

/**
 * Render one view of a snapshot. Resolution (local store / remote cache /
 * download / server) belongs to the caller, so `agent-tracing inspect` and
 * `lh trace op inspect` render identically off whatever they managed to load.
 */
export function inspectSnapshot(snapshot: ExecutionSnapshot, opts: InspectOptions = {}): string {
  if (opts.agentSignal) {
    return opts.json ? json(analyzeAgentSignal(snapshot)) : renderAgentSignal(snapshot);
  }

  const selection = inspectStepQuery(opts, snapshot.loop ? stepIndexOf : Number.parseInt);
  if (!selection) return opts.json ? json(snapshot) : renderSnapshot(snapshot);
  return inspectSteps(snapshot.steps, opts, selection);
}

function stepIndexOf(value: string) {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed > 2_147_483_647)
    throw new InspectError('Expected a non-negative step index.');
  return parsed;
}

/** A single-step view needs only these steps of a single publication. */
export function inspectStepQuery(
  opts: InspectOptions,
  indexOf: (value: string) => number = stepIndexOf,
) {
  if (opts.agentSignal) return;
  if (opts.diff !== undefined && !opts.systemRole && !opts.env) {
    throw new InspectError('--diff requires -r or --env.');
  }
  const step =
    opts.step ??
    (opts.systemRole || opts.env || opts.payloadTools || opts.payload || opts.memory
      ? '0'
      : undefined);
  if (step === undefined) return;
  return {
    stepIndex: indexOf(step),
    compareTo: opts.diff === undefined ? undefined : indexOf(opts.diff),
  };
}

/** Takes a resolved step, or the two resolved steps of a comparison.
 * No operation summary is needed for these views. */
export function inspectSteps(
  steps: StepSnapshot[],
  opts: InspectOptions,
  selection: NonNullable<ReturnType<typeof inspectStepQuery>>,
): string {
  const { stepIndex, compareTo: diffStepIndex } = selection;
  if (diffStepIndex !== undefined) {
    const stepA = findStep(steps, stepIndex);
    const stepB = findStep(steps, diffStepIndex);
    const read = (step: StepSnapshot) =>
      opts.systemRole ? getSystemRole(step, steps) : getEnvContent(step, steps);

    return renderDiff(read(stepA) ?? '', read(stepB) ?? '', {
      labelA: `Step ${stepIndex}`,
      labelB: `Step ${diffStepIndex}`,
      title: opts.systemRole ? 'System Role' : 'Environment Context',
    });
  }

  if (opts.systemRole || opts.env) {
    const step = findStep(steps, stepIndex);
    if (opts.json) {
      if (opts.systemRole) return json(getSystemRole(step, steps));
      const ceEvent = resolveCeSnapshot(step, steps) as any;
      return json((ceEvent?.output as any[])?.find((m: any) => m.role === 'user'));
    }
    return opts.systemRole ? renderSystemRole(step, steps) : renderEnvContext(step, steps);
  }

  if (opts.payloadTools) {
    const step = findStep(steps, stepIndex);
    if (opts.json) {
      const ceEvent = resolveCeSnapshot(step, steps) as any;
      return json({
        payloadTools: shownTools(step, steps),
        toolsConfig: ceEvent?.input?.toolsConfig,
      });
    }
    return renderPayloadTools(step, steps);
  }

  if (opts.payload) {
    const step = findStep(steps, stepIndex);
    if (opts.json) return json((resolveCeSnapshot(step, steps) as any)?.input);
    return renderPayload(step, steps);
  }

  if (opts.memory) {
    const step = findStep(steps, stepIndex);
    if (opts.json) {
      return json((resolveCeSnapshot(step, steps) as any)?.input?.userMemory);
    }
    return renderMemory(step, steps);
  }

  if (opts.json) {
    // A step is read on its own, so give it the resolved CE rather than the
    // stored refs / omitted fields that only make sense against other steps.
    const step = findStep(steps, stepIndex);
    if (step.contextEngine === undefined) return json(step);
    return json({
      ...step,
      context: resolvedContext(step, steps),
      contextEngine: resolveCeSnapshot(step, steps),
    });
  }

  const step = findStep(steps, stepIndex);

  const msgIndex =
    opts.msg === undefined
      ? opts.msgInput === undefined
        ? undefined
        : Number.parseInt(opts.msgInput, 10)
      : Number.parseInt(opts.msg, 10);

  if (msgIndex !== undefined) {
    const source: 'input' | 'output' = opts.msgInput === undefined ? 'output' : 'input';
    return renderMessageDetail(step, msgIndex, source, steps);
  }

  return renderStepDetail(step, {
    allSteps: steps,
    context: opts.context,
    events: opts.events,
    messages: opts.messages,
    tools: opts.tools,
  });
}
