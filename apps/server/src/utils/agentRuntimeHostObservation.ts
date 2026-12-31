import {
  currentObservationScope,
  getAgentLoopObservation,
  type IoResource,
  type StepSink,
} from './agentLoopObservation/registry';

// Route bundles and the metrics lifecycle can execute in different module
// instances. The only shared data is a bounded-phase observer, with no IDs.
export const AGENT_RUNTIME_HOST_OBSERVER = Symbol.for('lobehub.agentRuntimeHostObserver');
const HOST_PHASE = Symbol.for('lobehub.agentRuntimeHostPhase');

type StreamPhase = 'model.relay' | 'tool.stream';

type HostPhase =
  | StreamPhase
  | 'trace.decompress'
  | 'trace.download'
  | 'trace.export'
  | 'trace.read_index'
  | 'trace.read_step'
  | 'trace.read_timing';

type HostStep = StepSink & { [HOST_PHASE]: HostPhase };

/**
 * What became of a new topic whose agent is set to the Go engine, or that a share of the rollout
 * brings there. `chosen` and `rollout` run there. The others run on the previous engine. The first
 * reason that applies is counted, in this order. What the Go engine cannot run comes before the
 * switch, so that `switch_off` are the topics that only the switch keeps off it.
 */
export const newTopicOutcomes = [
  'chosen',
  /** Nobody chose an engine for the agent. The share of new topics brought the topic. */
  'rollout',
  /** This server has no Go engine. */
  'not_deployed',
  /** The visitor of a shared agent pays, or is kept apart from its owner. */
  'visitor',
  'group',
  /** Neither the agent nor the caller names a model and its provider. */
  'no_model',
  /** The agent is one such as Claude Code, which runs its own engine. */
  'external_agent',
  /** The caller starts the turn with a second call. */
  'no_auto_start',
  'caller_tools',
  'graph_agent',
  /** Somebody closed the emergency switch. */
  'switch_off',
  /** Nobody could read the emergency switch, which counts as closed. */
  'switch_unreadable',
  /** Only a device of the user reaches the model, and nothing passes the calls of Go on to it. */
  'client_relay',
] as const;

export type NewTopicOutcome = (typeof newTopicOutcomes)[number];

/**
 * Why a round of a topic that is on the Go engine ran on the previous one. A client may run a round
 * of every topic itself. The other reasons are for topics that the rollout brought: what the Go
 * engine cannot do has to be built before the previous one can go. Groups, visitors and agents that
 * run themselves are no matter of the rollout.
 */
export const rolloutFallbacks = [
  'not_deployed',
  'no_model',
  'no_auto_start',
  'caller_tools',
  'graph_agent',
  'switch_off',
  'switch_unreadable',
  'client_relay',
  /** The public API started the round. */
  'api',
  /** The client runs the round itself. */
  'client_run',
] as const satisfies readonly ('api' | 'client_run' | NewTopicOutcome)[];

export type RolloutFallback = (typeof rolloutFallbacks)[number];

/**
 * Why a turn ended that this server accepted and the Go engine never had, so the engine reports
 * nothing of it: it could not be prepared or sent (`failed`), the engine said no (`refused`), its
 * context is too large to send (`too_large`), or somebody ended it first (`stopped`).
 */
export type UnstartedOutcome = 'failed' | 'refused' | 'stopped' | 'too_large';

export interface HostObserver {
  /** A call of this server to the Go worker. `code` is `ok` or the name of a Connect code. */
  call?: (method: string, ms: number, code: string) => void;
  duration: (phase: HostPhase, ms: number, outcome: 'ok' | 'error' | 'cancelled') => void;
  io: (phase: HostPhase, resource: IoResource, ms: number, bytes?: number) => void;
  newTopic?: (outcome: NewTopicOutcome) => void;
  rolloutFallback?: (reason: RolloutFallback) => void;
  unstarted?: (outcome: UnstartedOutcome) => void;
  volume: (kind: 'trace.download', size: number) => void;
}
export const hostBridge = globalThis as typeof globalThis & {
  [AGENT_RUNTIME_HOST_OBSERVER]?: HostObserver;
};

function report(observe: (observer: HostObserver) => void) {
  const sink = hostBridge[AGENT_RUNTIME_HOST_OBSERVER];
  if (!sink) return;
  try {
    observe(sink);
  } catch {
    // Observation must not change the result of a call or authorize a retry.
  }
}

export function hostVolume(kind: Parameters<HostObserver['volume']>[0], count: number) {
  if (Number.isSafeInteger(count) && count >= 0) report((o) => o.volume(kind, count));
}

export const hostCall = (method: string, ms: number, code: string) =>
  report((o) => o.call?.(method, ms, code));

/**
 * Counts a new topic once it is stored. Only for agents that are set to the Go engine and for
 * topics of the rollout: any other was never meant to use it, has no outcome, and is no fallback.
 */
export const countNewTopic = (outcome: NewTopicOutcome | undefined) => {
  if (outcome) report((o) => o.newTopic?.(outcome));
};

/** Counts a round that the previous engine begins in a topic of the Go engine. */
export const countRolloutFallback = (reason: RolloutFallback) =>
  report((o) => o.rolloutFallback?.(reason));

export const countUnstarted = (outcome: UnstartedOutcome) => report((o) => o.unstarted?.(outcome));

function observeObjectIo(ms: number, bytes?: number) {
  const phase = (currentObservationScope()?.step as HostStep | undefined)?.[HOST_PHASE];
  if (phase && ms >= 0 && Number.isFinite(ms)) report((o) => o.io(phase, 's3', ms, bytes));
}

// Reuse the existing pool and Redis hooks. These are deliberately separate
// from the legacy step counters. Nested work reports I/O to its innermost
// scope while the parent interval still measures wall time.
function contextFor(phase: HostPhase) {
  const step: HostStep = {
    [HOST_PHASE]: phase,
    operationId: '',
    stepIndex: 0,
    addCpu: () => {},
    addIo: (_phase, resource, ms, bytes) => {
      if (Number.isFinite(ms) && ms >= 0) report((o) => o.io(phase, resource, ms, bytes));
    },
  };
  return { phase, step };
}

export async function hostPhase<T>(phase: HostPhase, run: () => Promise<T>): Promise<T> {
  if (!hostBridge[AGENT_RUNTIME_HOST_OBSERVER]) return run();
  const start = performance.now();
  try {
    const value = await getAgentLoopObservation().als.run(contextFor(phase), run);
    report((o) => o.duration(phase, performance.now() - start, 'ok'));
    return value;
  } catch (error) {
    report((o) => o.duration(phase, performance.now() - start, 'error'));
    throw error;
  }
}

export function objectIo<T>(
  phase: 'trace.download',
  run: () => Promise<T>,
  size: (value: T) => number,
) {
  if (!hostBridge[AGENT_RUNTIME_HOST_OBSERVER]) return run();
  return hostPhase(phase, async () => {
    const start = performance.now();
    let bytes: number | undefined;
    try {
      const value = await run();
      try {
        const measured = size(value);
        if (Number.isSafeInteger(measured) && measured >= 0) bytes = measured;
      } catch {
        // A failed size probe is missing telemetry. The storage operation
        // itself has completed and must not be retried or exposed in logs.
      }
      return value;
    } finally {
      observeObjectIo(performance.now() - start, bytes);
    }
  });
}

// The Connect handler returns an iterator before performing the work. Observe
// iteration itself, including cancellation and producer cleanup.
export async function* hostStream<T>(phase: StreamPhase, source: AsyncGenerator<T>) {
  if (!hostBridge[AGENT_RUNTIME_HOST_OBSERVER]) {
    yield* source;
    return;
  }
  const start = performance.now();
  const context = contextFor(phase);
  const { als } = getAgentLoopObservation();
  let result: 'ok' | 'error' | 'cancelled' = 'cancelled';
  try {
    while (true) {
      const value = await als.run(context, () => source.next());
      if (value.done) {
        result = 'ok';
        return;
      }
      yield value.value;
    }
  } catch (error) {
    result = 'error';
    throw error;
  } finally {
    try {
      if (result === 'cancelled') await als.run(context, () => source.return(undefined));
    } finally {
      report((o) => o.duration(phase, performance.now() - start, result));
    }
  }
}
