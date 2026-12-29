import { performance as nodePerformance } from 'node:perf_hooks';

import { createPhaseTimer, type PhaseTimer } from '@/server/utils/phaseTimer';

import {
  currentObservationScope,
  getAgentLoopObservation,
  getAgentLoopObservers,
  type IoResource,
  type IoTotals,
  notifyObserver,
  runInPhase,
  type StepSink,
} from './registry';
import { emitStepLog } from './stepLog';

/**
 * How a step ended. `executed` ran the LLM or tools; the rest returned before that:
 * - `lock-free`: a watchdog delivery or a terminal durable operation, which claims no lock;
 * - `locked`: another delivery holds the lock and this one is retried or re-queued;
 * - `stale`: the step already ran (a duplicate or late redelivery), ACKed;
 * - `skipped`: the run is terminal, parked for a client, revoked or banned;
 * - `init-ended`, `replayed`: deferred init or an intervention replay settled the step;
 * - `failed`: the step threw and `failStep` handled it.
 */
export type StepExit =
  'executed' | 'failed' | 'init-ended' | 'lock-free' | 'locked' | 'replayed' | 'skipped' | 'stale';

/** One LLM call of the step, without any content. */
export interface LlmCallNote {
  /** How often it was tried; absent when the first attempt was the only one. */
  attempts?: number;
  finishReason?: string;
  inputTokens?: number;
  model?: string;
  outputTokens?: number;
  provider?: string;
  /** Call start to the end of the stream (result recorded). */
  streamMs?: number;
  /** Call start to the trace closing, finalisation included. */
  totalMs?: number;
  /** Call start to the first chunk. */
  ttftMs?: number;
}

export interface StepHandoffNote {
  /** Queue delay the next step was scheduled with, in ms. */
  delayMs?: number;
  /**
   * `queue`: this step published the next one. `inline`: it handed the next step back to the
   * delivery's inline loop, which runs it in the same invocation or, past its budget, queues it
   * after all (the delivery line's `requeued`).
   */
  mode: 'inline' | 'queue';
}

const emptyTotals = (): IoTotals => ({ bytes: 0, ms: 0, n: 0 });

const round = (ms: number) => Math.round(ms);

/**
 * Measurements that complete after their step was logged, such as a trace upload an inline step
 * left running in the background. They wait here, per operation, for the operation's next step in
 * this process, which reports them as `late.<phase>` / `late.<name>`. Bounded: the oldest
 * operations are dropped first (a run that ends or leaves the process flushes before its last step
 * finishes, so little ever waits here for long).
 */
type LateMeasurement =
  | { bytes: number; kind: 'io'; ms: number; phase: string; resource: IoResource }
  | { kind: 'cpu'; ms: number; name: string };
const LATE_KEY = Symbol.for('lobehub.agentLoopObservation.late');
const LATE_OPERATION_LIMIT = 500;
const LATE_PER_OPERATION_LIMIT = 100;
const lateMeasurements = (): Map<string, LateMeasurement[]> =>
  ((globalThis as Record<symbol, any>)[LATE_KEY] ??= new Map<string, LateMeasurement[]>());

const holdLate = (operationId: string, measurement: LateMeasurement) => {
  const late = lateMeasurements();
  let pending = late.get(operationId);
  if (!pending) {
    if (late.size >= LATE_OPERATION_LIMIT) late.delete(late.keys().next().value!);
    pending = [];
    late.set(operationId, pending);
  }
  if (pending.length < LATE_PER_OPERATION_LIMIT) pending.push(measurement);
};

export class StepObservation implements StepSink {
  readonly cpu: Record<string, { ms: number; n: number }> = Object.create(null);
  exit: StepExit = 'executed';
  handoff?: StepHandoffNote;
  readonly heartbeat = { beats: 0, maxIntervalMs: 0, notRefreshed: 0 };
  readonly io: Record<string, Partial<Record<IoResource, IoTotals>>> = Object.create(null);
  readonly llm: LlmCallNote[] = [];
  /** Sub-phases inside a phase, such as `context.*` or `tool.<identifier>`, in ms. */
  readonly sub: Record<string, number> = Object.create(null);
  readonly timer: PhaseTimer;

  private readonly eventLoop = nodePerformance.eventLoopUtilization();
  private finished = false;
  private readonly startedAt = performance.now();

  constructor(
    readonly operationId: string,
    readonly stepIndex: number,
  ) {
    const base = createPhaseTimer();
    this.timer = {
      ...base,
      time: (name, fn) => base.time(name, () => runInPhase(this, name, fn)),
    };

    const late = lateMeasurements();
    const pending = late.get(operationId);
    if (pending) {
      late.delete(operationId);
      for (const measurement of pending) {
        if (measurement.kind === 'io') {
          this.addIo(
            `late.${measurement.phase}`,
            measurement.resource,
            measurement.ms,
            measurement.bytes,
          );
        } else {
          this.addCpu(`late.${measurement.name}`, measurement.ms);
        }
      }
    }
  }

  /** Whether {@link finish} already ran. */
  get isFinished() {
    return this.finished;
  }

  addCpu(name: string, ms: number) {
    if (this.finished) {
      holdLate(this.operationId, { kind: 'cpu', ms, name });
      return;
    }
    const entry = (this.cpu[name] ??= { ms: 0, n: 0 });
    entry.ms += ms;
    entry.n += 1;
  }

  addIo(phase: string, resource: IoResource, ms: number, bytes: number) {
    if (this.finished) {
      holdLate(this.operationId, { bytes, kind: 'io', ms, phase, resource });
      return;
    }
    const byResource = (this.io[phase] ??= {});
    const totals = (byResource[resource] ??= emptyTotals());
    totals.n += 1;
    totals.ms += ms;
    totals.bytes += bytes;
  }

  addSub(name: string, ms: number) {
    this.sub[name] = (this.sub[name] ?? 0) + Math.max(0, round(ms));
  }

  /** Records how the step ended and passes `result` through, for a `return` inside the step. */
  markExit<T>(exit: StepExit, result: T): T {
    this.exit = exit;
    return result;
  }

  /** {@link markExit} plus {@link finish}, for a `return` ahead of the step's own `finally`. */
  finishWith<T>(exit: StepExit, result: T): T {
    this.exit = exit;
    this.finish();
    return result;
  }

  /** Runs `fn` with this step as the current one, outside any phase (timers, heartbeats). */
  bind<T>(phase: string, fn: () => T): T {
    const registry = getAgentLoopObservation();
    const parent = registry.als.getStore();
    return registry.als.run({ delivery: parent?.delivery, phase, step: this }, fn);
  }

  /**
   * Logs the step once and hands it to the observers. Wall time not covered by a timed phase is
   * reported as `untimedMs`.
   */
  finish(): void {
    if (this.finished) return;
    this.finished = true;

    const totalMs = round(performance.now() - this.startedAt);
    const phases = this.timer.phases;
    const ownMs = this.timer.total() - (phases.runStep ?? 0);
    const elu = nodePerformance.eventLoopUtilization(this.eventLoop).utilization;
    const summary = this.summarize({ elu, ownMs, totalMs });

    currentObservationScope()?.delivery?.addStep({
      exit: this.exit,
      ownMs,
      phases,
      stepIndex: this.stepIndex,
      totalMs,
    });
    emitStepLog(summary, { ownMs });
    notifyObserver(getAgentLoopObservers().step, summary);
  }

  summarize({ elu, ownMs, totalMs }: { elu: number; ownMs: number; totalMs: number }) {
    const phases = this.timer.phases;
    const io: Partial<Record<IoResource, IoTotals>> = {};
    const ioByPhase: Record<string, Partial<Record<IoResource, [n: number, ms: number]>>> = {};
    for (const [phase, byResource] of Object.entries(this.io)) {
      for (const [resource, totals] of Object.entries(byResource) as [IoResource, IoTotals][]) {
        const sum = (io[resource] ??= emptyTotals());
        sum.n += totals.n;
        sum.ms += totals.ms;
        sum.bytes += totals.bytes;
        (ioByPhase[phase] ??= {})[resource] = [totals.n, round(totals.ms)];
      }
    }
    for (const totals of Object.values(io)) totals.ms = round(totals.ms);

    const cpuMs = Object.fromEntries(
      Object.entries(this.cpu).map(([name, { ms }]) => [name, round(ms)]),
    );

    return {
      elu: Math.round(elu * 100) / 100,
      event: 'agent.step',
      exit: this.exit,
      operationId: this.operationId,
      ownMs,
      phasesMs: { ...phases },
      stepIndex: this.stepIndex,
      totalMs,
      untimedMs: Math.max(0, totalMs - this.timer.total()),
      ...(Object.keys(this.sub).length > 0 && { subMs: { ...this.sub } }),
      ...(Object.keys(io).length > 0 && { io, ioByPhase }),
      ...(Object.keys(cpuMs).length > 0 && { cpuMs }),
      ...(this.llm.length > 0 && { llm: this.llm }),
      ...(this.handoff && { handoff: this.handoff }),
      ...(this.heartbeat.beats > 0 && { heartbeat: { ...this.heartbeat } }),
    };
  }
}

export const createStepObservation = (operationId: string, stepIndex: number) =>
  new StepObservation(operationId, stepIndex);

/** The step the calling async context runs in, if it runs in one. */
export const currentStep = (): StepObservation | undefined => {
  const step = currentObservationScope()?.step;
  return step instanceof StepObservation ? step : undefined;
};

/**
 * Times a synchronous stretch (serialisation, parsing, diffing) and adds it to the current step's
 * `cpuMs[name]`: the main-thread time the step spent itself, which the process-wide ELU cannot
 * separate from neighbouring work.
 */
export const timeCpu = <T>(name: string, fn: () => T): T => {
  const step = currentObservationScope()?.step;
  if (!step) return fn();
  const startedAt = performance.now();
  try {
    return fn();
  } finally {
    step.addCpu(name, performance.now() - startedAt);
  }
};

/** Adds one I/O call to the current phase; a no-op outside a step. */
export const recordIo = (resource: IoResource, ms: number, bytes?: number) =>
  getAgentLoopObservation().recordIo(resource, ms, bytes);

/** Times `fn` as one I/O call of `resource`; `bytesOf` reads the transferred size off the result. */
export const timeIo = async <T>(
  resource: IoResource,
  fn: () => Promise<T>,
  bytesOf?: (result: T) => number,
): Promise<T> => {
  if (!currentObservationScope()?.step) return fn();
  const startedAt = performance.now();
  let bytes = 0;
  try {
    const result = await fn();
    if (bytesOf) {
      try {
        bytes = bytesOf(result);
      } catch {
        bytes = 0;
      }
    }
    return result;
  } finally {
    recordIo(resource, performance.now() - startedAt, bytes);
  }
};

/** Records how the current step hands over to the next one. */
export const noteStepHandoff = (note: StepHandoffNote) => {
  const step = currentStep();
  if (step) step.handoff = note;
};

/** Adds sub-phase durations (e.g. a context build's own phases) to the current step. */
export const recordStepSubPhases = (prefix: string, phases: Readonly<Record<string, number>>) => {
  const step = currentStep();
  if (!step) return;
  for (const [name, ms] of Object.entries(phases)) step.addSub(`${prefix}.${name}`, ms);
};
