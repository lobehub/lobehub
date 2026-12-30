import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Process-wide state of the agent loop observation: which delivery, step and phase the current
 * async context belongs to, and which phases are running right now.
 *
 * It lives on `globalThis` under a `Symbol.for` key for the same reason as the database pool
 * registry (`packages/database/src/core/poolMetrics.ts`): Next can evaluate a module in more than
 * one module context, and a host such as a metrics endpoint may live in another one. The registry
 * object is the only thing they share, so its shape is a contract:
 *
 * - `recordIo(resource, ms, bytes?)`: a host's timing hook (for example a database query
 *   observer) adds one I/O call to the phase the calling async context runs in. No-op outside a
 *   step.
 * - `describeActive(sinceMs)`: the phases running now or ended at or after `sinceMs`
 *   (`performance.now()` milliseconds), for an event loop stall log.
 * Observers live under their own key, {@link AGENT_LOOP_OBSERVERS_KEY}, because the host sets them
 * up before any agent code has loaded: an object of {@link AgentLoopObservers} there receives every
 * step, delivery, run and heartbeat summary, for metrics. Called synchronously; a throwing
 * observer is caught.
 *
 * Nothing here does I/O, and nothing records message content.
 */

export type IoResource = 'db' | 'redis' | 's3';

export interface IoTotals {
  bytes: number;
  ms: number;
  n: number;
}

/** What an async context running inside a step can report into. */
export interface StepSink {
  addCpu: (name: string, ms: number) => void;
  addIo: (phase: string, resource: IoResource, ms: number, bytes: number) => void;
  readonly operationId: string;
  readonly stepIndex: number;
}

export interface DeliverySink {
  /** Steps this delivery ran, in order. */
  addStep: (step: StepExitNote) => void;
}

export interface StepExitNote {
  exit: string;
  ownMs: number;
  phases: Readonly<Record<string, number>>;
  stepIndex: number;
  totalMs: number;
}

export interface ObservationScope {
  delivery?: DeliverySink;
  /** The phase the context runs in; `undefined` between phases. */
  phase?: string;
  step?: StepSink;
}

export interface ActivePhase {
  endedAt?: number;
  operationId: string;
  phase: string;
  startedAt: number;
  stepIndex: number;
}

export interface AgentLoopObservers {
  delivery?: (summary: Record<string, unknown>) => void;
  /** Actual interval between two step lock heartbeats, in ms. */
  heartbeat?: (intervalMs: number) => void;
  /** One I/O call, in the async context that made it, inside a step or not. */
  io?: (resource: IoResource, ms: number) => void;
  /** A model keeps a run waiting. Once for each kind of wait that begins. */
  modelWait?: (summary: Record<string, unknown>) => void;
  run?: (summary: Record<string, unknown>) => void;
  step?: (summary: Record<string, unknown>) => void;
}

export interface AgentLoopObservationRegistry {
  readonly active: Set<ActivePhase>;
  readonly als: AsyncLocalStorage<ObservationScope>;
  describeActive: (sinceMs: number, limit?: number) => string[];
  /** Ended phases, newest last, kept for {@link RECENT_PHASE_WINDOW_MS}. */
  readonly recent: ActivePhase[];
  recordIo: (resource: IoResource, ms: number, bytes?: number) => void;
  readonly version: 1;
}

export const AGENT_LOOP_OBSERVATION_KEY = Symbol.for('lobehub.agentLoopObservation');
/** Where a host puts its {@link AgentLoopObservers}. */
export const AGENT_LOOP_OBSERVERS_KEY = Symbol.for('lobehub.agentLoopObservers');

/** How long an ended phase stays listed for a stall that overlapped it. */
export const RECENT_PHASE_WINDOW_MS = 60_000;
const RECENT_PHASE_LIMIT = 64;
const DESCRIBE_LIMIT = 10;

type RegistryGlobal = typeof globalThis & {
  [AGENT_LOOP_OBSERVATION_KEY]?: AgentLoopObservationRegistry;
  [AGENT_LOOP_OBSERVERS_KEY]?: AgentLoopObservers;
};

const pruneRecent = (recent: ActivePhase[], now: number) => {
  let drop = 0;
  while (
    drop < recent.length &&
    (recent.length - drop > RECENT_PHASE_LIMIT ||
      now - (recent[drop].endedAt ?? now) > RECENT_PHASE_WINDOW_MS)
  ) {
    drop += 1;
  }
  if (drop) recent.splice(0, drop);
};

const createRegistry = (): AgentLoopObservationRegistry => {
  const als = new AsyncLocalStorage<ObservationScope>();
  const active = new Set<ActivePhase>();
  const recent: ActivePhase[] = [];

  return {
    active,
    als,
    describeActive: (sinceMs, limit = DESCRIBE_LIMIT) => {
      const now = performance.now();
      pruneRecent(recent, now);
      const overlapping = [
        ...active,
        ...recent.filter((entry) => (entry.endedAt ?? now) >= sinceMs),
      ].sort((a, b) => a.startedAt - b.startedAt);
      return overlapping.slice(0, limit).map((entry) => {
        const ms = Math.round((entry.endedAt ?? now) - entry.startedAt);
        const state = entry.endedAt === undefined ? 'running' : 'ended';
        return `${entry.operationId}#${entry.stepIndex} ${entry.phase} ${ms}ms ${state}`;
      });
    },
    recent,
    recordIo: (resource, ms, bytes = 0) => {
      const { io } = getAgentLoopObservers();
      if (io) notifyObserver(() => io(resource, ms), undefined);
      const scope = als.getStore();
      if (!scope?.step) return;
      scope.step.addIo(scope.phase ?? 'unphased', resource, ms, bytes);
    },
    version: 1,
  };
};

export const getAgentLoopObservation = (): AgentLoopObservationRegistry =>
  ((globalThis as RegistryGlobal)[AGENT_LOOP_OBSERVATION_KEY] ??= createRegistry());

/** The host's observers, or none. */
export const getAgentLoopObservers = (): AgentLoopObservers =>
  (globalThis as RegistryGlobal)[AGENT_LOOP_OBSERVERS_KEY] ?? {};

export const currentObservationScope = (): ObservationScope | undefined =>
  getAgentLoopObservation().als.getStore();

/** Calls a host observer; a failing one never breaks the step. */
export const notifyObserver = <T>(observe: ((value: T) => void) | undefined, value: T) => {
  if (!observe) return;
  try {
    observe(value);
  } catch (error) {
    console.error('[agentLoopObservation] observer failed:', (error as Error)?.message ?? error);
  }
};

/**
 * Runs `fn` as phase `phase` of `step`: the async work it starts reports into that phase, and the
 * phase is listed by `describeActive` while it runs.
 */
export const runInPhase = <T>(step: StepSink, phase: string, fn: () => T): T => {
  const registry = getAgentLoopObservation();
  const parent = registry.als.getStore();
  const entry: ActivePhase = {
    operationId: step.operationId,
    phase,
    startedAt: performance.now(),
    stepIndex: step.stepIndex,
  };
  registry.active.add(entry);
  const end = () => {
    if (!registry.active.delete(entry)) return;
    entry.endedAt = performance.now();
    registry.recent.push(entry);
    pruneRecent(registry.recent, entry.endedAt);
  };

  try {
    const result = registry.als.run({ delivery: parent?.delivery, phase, step }, fn);
    if (result instanceof Promise) {
      return result.finally(end) as T;
    }
    end();
    return result;
  } catch (error) {
    end();
    throw error;
  }
};
