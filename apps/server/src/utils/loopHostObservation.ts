import type { LoopAttemptTiming } from '@lobechat/types';

import {
  currentObservationScope,
  getAgentLoopObservation,
  type IoResource,
  type StepSink,
} from './agentLoopObservation/registry';

// Route bundles and the metrics lifecycle can execute in different module
// instances. The only shared data is a bounded-phase observer, with no IDs.
export const LOOP_HOST_OBSERVER = Symbol.for('lobehub.loopHostObserver');
const HOST_PHASE = Symbol.for('lobehub.loopHostPhase');

type HostPhase =
  | 'turn.acquire'
  | 'turn.sync'
  | 'turn.commit'
  | 'turn.park'
  | 'turn.wake'
  | 'history.load'
  | 'plan.refresh'
  | 'recovery.load'
  | 'turn.transaction'
  | 'action.register'
  | 'action.claim'
  | 'action.receipt'
  | 'tool.stream'
  | 'adapter.stream'
  | 'adapter.compaction'
  | 'adapter.reserve'
  | 'adapter.finalize'
  | 'adapter.render'
  | 'adapter.prepare'
  | 'adapter.evidence'
  | 'adapter.notify'
  | 'result.upload'
  | 'result.download'
  | 'result.verify'
  | 'result.delete'
  | 'result.archive'
  | 'result.restore'
  | 'trace.append'
  | 'trace.encode'
  | 'trace.compress'
  | 'trace.upload'
  | 'trace.download'
  | 'trace.verify'
  | 'trace.decompress'
  | 'trace.index'
  | 'trace.integrity'
  | 'trace.seal'
  | 'trace.read_index'
  | 'trace.read_step'
  | 'trace.export'
  | 'trace.read_timing'
  | 'model.runtime_send'
  | 'model.response'
  | 'model.first_event'
  | 'model.first_output'
  | 'model.first_text'
  | 'model.provider'
  | 'model.tail'
  | 'model.stream'
  | 'turn.accept_claim'
  | 'turn.wall'
  | 'turn.wait';

type Resource = IoResource | 'pool';
type HostStep = StepSink & { [HOST_PHASE]: HostPhase };
export interface HostObserver {
  duration: (phase: HostPhase, ms: number, outcome: 'ok' | 'error' | 'cancelled') => void;
  io: (phase: HostPhase, resource: Resource, ms: number, bytes?: number) => void;
  volume: (
    kind: 'trace.raw' | 'trace.compressed' | 'trace.download' | 'trace.steps',
    size: number,
  ) => void;
}
export const hostBridge = globalThis as typeof globalThis & { [LOOP_HOST_OBSERVER]?: HostObserver };

function report(observe: (observer: HostObserver) => void) {
  const sink = hostBridge[LOOP_HOST_OBSERVER];
  if (!sink) return;
  try {
    observe(sink);
  } catch {
    // Observation must not change an attempt's result or authorize a retry.
  }
}

export function hostSpan(phase: HostPhase, from?: number, to?: number) {
  if (from === undefined || to === undefined || !Number.isFinite(to - from) || to < from) return;
  report((o) => o.duration(phase, to - from, 'ok'));
}
export function hostVolume(kind: Parameters<HostObserver['volume']>[0], count: number) {
  if (Number.isSafeInteger(count) && count >= 0) report((o) => o.volume(kind, count));
}

export function observeAttemptTiming(t: LoopAttemptTiming) {
  hostSpan('model.runtime_send', t.runtimeCalledAtMs, t.providerSentAtMs);
  hostSpan('model.response', t.providerSentAtMs, t.providerResponseAtMs);
  hostSpan('model.first_event', t.providerSentAtMs, t.providerFirstEventAtMs);
  hostSpan('model.first_output', t.providerSentAtMs, t.providerFirstOutputAtMs);
  hostSpan('model.first_text', t.providerSentAtMs, t.firstTextAtMs);
  hostSpan('model.provider', t.providerSentAtMs, t.providerCompletedAtMs);
  hostSpan('model.tail', t.lastUsefulAtMs, t.streamEndedAtMs);
  hostSpan('model.stream', t.runtimeCalledAtMs, t.streamEndedAtMs);
}

export function observeHostIo(resource: Resource, ms: number, bytes?: number) {
  if (!hostBridge[LOOP_HOST_OBSERVER]) return;
  const phase = (currentObservationScope()?.step as HostStep | undefined)?.[HOST_PHASE];
  if (phase && ms >= 0 && Number.isFinite(ms)) report((o) => o.io(phase, resource, ms, bytes));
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
  if (!hostBridge[LOOP_HOST_OBSERVER]) return run();
  const start = performance.now();
  try {
    // A lock is nested in its caller. Keep SQL labels attributable to
    // Acquire / Commit rather than merging them all into "transaction".
    const value = await (phase === 'turn.transaction'
      ? run()
      : getAgentLoopObservation().als.run(contextFor(phase), run));
    report((o) => o.duration(phase, performance.now() - start, 'ok'));
    return value;
  } catch (error) {
    report((o) => o.duration(phase, performance.now() - start, 'error'));
    throw error;
  }
}

export function objectIo<T>(
  phase:
    | 'trace.upload'
    | 'trace.download'
    | 'result.upload'
    | 'result.verify'
    | 'result.download'
    | 'result.delete',
  run: () => Promise<T>,
  size: (value: T) => number,
) {
  if (!hostBridge[LOOP_HOST_OBSERVER]) return run();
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
      observeHostIo('s3', performance.now() - start, bytes);
    }
  });
}

export function hostEncode<T>(phase: 'adapter.evidence' | 'trace.encode', run: () => T): T {
  if (!hostBridge[LOOP_HOST_OBSERVER]) return run();
  const start = performance.now();
  try {
    const result = run();
    report((o) => o.duration(phase, performance.now() - start, 'ok'));
    return result;
  } catch (error) {
    report((o) => o.duration(phase, performance.now() - start, 'error'));
    throw error;
  }
}

// The Connect handler returns an iterator before performing the work. Observe
// iteration itself, including cancellation and producer cleanup.
export async function* hostStream<T>(
  phase: 'adapter.stream' | 'tool.stream',
  source: AsyncGenerator<T>,
) {
  if (!hostBridge[LOOP_HOST_OBSERVER]) {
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
