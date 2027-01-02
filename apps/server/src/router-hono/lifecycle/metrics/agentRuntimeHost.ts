import { Counter, Histogram, type Registry } from '@prometheus-io/client';

import {
  AGENT_RUNTIME_HOST_OBSERVER,
  hostBridge,
  type HostObserver,
  type NewTopicOutcome,
  newTopicOutcomes,
  rolloutFallbacks,
  type UnstartedOutcome,
} from '../../../utils/agentRuntimeHostObservation';

const buckets = [
  0.00005, 0.0001, 0.00025, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5,
  10, 20, 30, 60, 120, 300, 600, 1800, 3600, 7200,
];

const unstartedOutcomes: UnstartedOutcome[] = ['failed', 'refused', 'stopped', 'too_large'];
const engineOf = (outcome: NewTopicOutcome) =>
  outcome === 'chosen' || outcome === 'rollout' ? 'go-v1' : 'legacy';

export function installAgentRuntimeHostMetrics(registers: Registry[]) {
  const phaseDuration = new Histogram({
    name: 'lobehub_agent_runtime_host_phase_seconds',
    help: 'Go turn host durations. Phases overlap and represent distinct intervals.',
    buckets,
    registers,
    labelNames: ['phase', 'outcome'] as const,
  });
  const ioDuration = new Histogram({
    name: 'lobehub_agent_runtime_host_io_seconds',
    help: 'Individual I/O durations within the innermost Go turn host phase.',
    buckets: buckets.slice(0, 21),
    registers,
    labelNames: ['phase', 'resource'] as const,
  });
  const ioBytes = new Counter({
    name: 'lobehub_agent_runtime_host_io_bytes_total',
    help: 'Observed byte counts where available, including estimated Redis string sizes.',
    registers,
    labelNames: ['phase', 'resource'] as const,
  });
  const ioWithoutSize = new Counter({
    name: 'lobehub_agent_runtime_host_io_without_size_total',
    help: 'I/O calls without a byte measurement.',
    registers,
    labelNames: ['phase', 'resource'] as const,
  });
  const traceBytes = new Counter({
    name: 'lobehub_agent_runtime_host_trace_bytes_total',
    help: 'Compressed bytes read from the diagnostic archive.',
    registers,
    labelNames: ['stage'] as const,
  });
  const calls = new Histogram({
    name: 'lobehub_agent_runtime_host_worker_rpc_seconds',
    help: 'Calls of this server to the Go worker, by method and Connect code. The worker measures the other direction as agent_runtime_worker_host_rpc_seconds.',
    buckets: buckets.slice(4, 19),
    registers,
    labelNames: ['method', 'code'] as const,
  });
  const newTopics = new Counter({
    name: 'lobehub_agent_runtime_new_topics_total',
    help: 'New topics of agents that are set to the Go engine, and those that the rollout brings there: the engine that they got, and why. Counted for the topics that a turn opens, not for copies, imports and those a client creates ahead of a turn.',
    registers,
    labelNames: ['engine', 'reason'] as const,
  });
  const fallbacks = new Counter({
    name: 'lobehub_agent_runtime_rollout_fallbacks_total',
    help: 'Rounds of topics on the Go engine that ran on the previous one: a client ran the round itself, or the rollout brought the topic and the Go engine cannot do what the round asks for. What is counted here has to be built before the previous engine can go. A client that runs a round itself is counted when it stores the message and when it starts to answer.',
    registers,
    labelNames: ['reason'] as const,
  });
  const unstarted = new Counter({
    name: 'lobehub_agent_runtime_runs_not_started_total',
    help: 'Runs that this server accepted and that ended before the Go engine had them. lobehub_agent_runs_stopped_total has none of these, for either engine.',
    registers,
    labelNames: ['outcome'] as const,
  });
  // Rates and alerts need the zero before the first one.
  for (const reason of newTopicOutcomes) newTopics.inc({ engine: engineOf(reason), reason }, 0);
  for (const reason of rolloutFallbacks) fallbacks.inc({ reason }, 0);
  for (const outcome of unstartedOutcomes) unstarted.inc({ outcome }, 0);
  const observe: HostObserver = {
    call: (method, ms, code) => calls.observe({ method, code }, ms / 1000),
    duration: (phase, ms, outcome) => phaseDuration.observe({ phase, outcome }, ms / 1000),
    io: (phase, resource, ms, bytes) => {
      ioDuration.observe({ phase, resource }, ms / 1000);
      // The shared DB/Redis hooks use zero when no size was recorded.
      // Object I/O preserves measured zero separately from a missing value.
      if (bytes !== undefined && bytes > 0 && Number.isSafeInteger(bytes)) {
        ioBytes.inc({ phase, resource }, bytes);
      } else if (resource !== 's3' || bytes !== 0) {
        ioWithoutSize.inc({ phase, resource });
      }
    },
    newTopic: (reason) => newTopics.inc({ engine: engineOf(reason), reason }),
    rolloutFallback: (reason) => fallbacks.inc({ reason }),
    unstarted: (outcome) => unstarted.inc({ outcome }),
    volume: (stage, n) => traceBytes.inc({ stage }, n),
  };
  hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = observe;
  return () => {
    if (hostBridge[AGENT_RUNTIME_HOST_OBSERVER] === observe)
      delete hostBridge[AGENT_RUNTIME_HOST_OBSERVER];
  };
}
