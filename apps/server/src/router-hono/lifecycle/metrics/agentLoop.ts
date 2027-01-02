/**
 * Bridge to the agent loop observation (`apps/server/src/utils/agentLoopObservation`), reached
 * through two process-wide keys instead of an import, like the database pool registry: route
 * bundles and this lifecycle can live in different module contexts.
 *
 * - `Symbol.for('lobehub.agentLoopObservation')`: the OSS registry, created by the first agent step.
 *   Read at call time; absent before any step ran (or on an OSS build without it), when every
 *   call here is a no-op.
 * - `Symbol.for('lobehub.agentLoopObservers')`: observers this lifecycle owns. The OSS code hands
 *   them a summary of every step, delivery, run stop and step-lock heartbeat. The executing-runs
 *   gauge reads the registry's `active` phases at scrape time.
 *
 * Labels stay bounded: phase names come from code (tool phases collapse into `tool`), outcomes and
 * exits are fixed sets, and nothing carries an id, a user, a model or a tool name. A provider or
 * trigger that is not one of ours becomes `other`.
 *
 * Series the Go engine reports with the same meaning have `engine="legacy"` here and
 * `engine="go-v1"` there, so one panel compares both. `go/internal/agentruntime/metrics/shared.json` lists them and
 * `agentLoop.contract.test.ts` holds this file to it. What only this engine has (deliveries, queue
 * lag, the step lock, I/O by phase) keeps its own series without that label.
 */
import { RequestTrigger } from '@lobechat/types/agentRuntime';
import { Counter, Gauge, Histogram, type Registry } from '@prometheus-io/client';
import { ModelProvider } from 'model-bank/modelProvider';

const ENGINE = 'legacy';

const OBSERVATION_KEY = Symbol.for('lobehub.agentLoopObservation');
const OBSERVERS_KEY = Symbol.for('lobehub.agentLoopObservers');

type IoResource = 'db' | 'redis' | 's3';

/** The part of the OSS registry this side calls. */
interface AgentLoopObservationRegistry {
  /** Step phases executing now; an entry leaves the set when its phase ends. */
  active?: ReadonlySet<{ operationId: string }>;
  describeActive?: (sinceMs: number, limit?: number) => string[];
  recordIo?: (resource: IoResource, ms: number, bytes?: number) => void;
}

type Summary = Record<string, unknown>;

interface AgentLoopObservers {
  delivery?: (summary: Summary) => void;
  heartbeat?: (intervalMs: number) => void;
  io?: (resource: IoResource, ms: number) => void;
  modelWait?: (summary: Summary) => void;
  run?: (summary: Summary) => void;
  step?: (summary: Summary) => void;
}

type ObservationGlobal = typeof globalThis & {
  [OBSERVATION_KEY]?: AgentLoopObservationRegistry;
  [OBSERVERS_KEY]?: AgentLoopObservers;
};

const registry = () => (globalThis as ObservationGlobal)[OBSERVATION_KEY];

/** Adds one database statement to the agent step phase it ran in, if any. */
export const recordAgentLoopIo = (resource: IoResource, seconds: number) => {
  try {
    registry()?.recordIo?.(resource, seconds * 1000);
  } catch {
    // Observation never breaks a statement.
  }
};

/**
 * Runs with a step phase executing in this process now (distinct operation ids). A step between two
 * phases (a few ms) or waiting in the queue is not counted.
 */
export const countExecutingAgentRuns = (): number => {
  try {
    const active = registry()?.active;
    if (!active) return 0;
    const runs = new Set<string>();
    for (const entry of active) runs.add(entry.operationId);
    return runs.size;
  } catch {
    return 0;
  }
};

/** Agent step phases running now or ended at or after `sinceMs` (`performance.now()`). */
export const describeActiveAgentPhases = (sinceMs: number, limit?: number): string[] => {
  try {
    return registry()?.describeActive?.(sinceMs, limit) ?? [];
  } catch {
    return [];
  }
};

/** Step phase durations, from 10 ms up to a half-hour LLM step. */
export const AGENT_PHASE_BUCKETS = [
  0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1800,
];
/** Queue hand-off lag, from the publish (minus its delay) to the delivery arriving. */
export const AGENT_QUEUE_LAG_BUCKETS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 900, 1800];
/** Run wall time from creation to its end, waits for humans and tools included: 1 s to a day. */
export const AGENT_RUN_WALL_BUCKETS = [
  1, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 21_600, 86_400,
];
export const AGENT_RUN_COST_BUCKETS = [
  0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25,
];
export const AGENT_RUN_STEP_BUCKETS = [1, 2, 3, 5, 8, 13, 21, 34, 55, 100, 200, 500];
/** Step lock heartbeat interval: 30 s when the loop keeps up. */
export const AGENT_HEARTBEAT_BUCKETS = [25, 29, 30, 31, 35, 45, 60, 90, 120, 180];

const PHASE_NAME = /^[\w.]{1,48}$/;

/** A phase label: tool phases collapse into `tool`, anything unexpected into `other`. */
export const phaseLabel = (name: string) => {
  if (name.startsWith('tool.')) return 'tool';
  return PHASE_NAME.test(name) ? name : 'other';
};

const EXITS = new Set([
  'executed',
  'failed',
  'init-ended',
  'lock-free',
  'locked',
  'replayed',
  'skipped',
  'stale',
]);
const OUTCOMES = new Set([
  'error',
  'executed',
  'failed',
  'init-ended',
  'invalid',
  'lock-free',
  'locked-429',
  'locked-requeued',
  'missing-metadata',
  'none',
  'replayed',
  'skipped',
  'stale',
]);
const RESOURCES = new Set<string>(['db', 'redis', 's3']);
/** `AgentState.status` at a stop: the first three end the run, `waiting_*` park it. */
const RUN_STATUSES = new Set([
  'abandoned',
  'done',
  'error',
  'interrupted',
  'waiting_for_async_tool',
  'waiting_for_client',
  'waiting_for_human',
]);
const RUN_ENDED = new Set(['abandoned', 'done', 'error', 'interrupted']);
const RUN_FAILED = new Set(['abandoned', 'error']);
const RUN_REASONS = new Set([
  'cost_limit',
  'done',
  'error',
  'interrupted',
  'lease_expired',
  'max_steps',
  'tool_call_repeat_limit',
  'tool_name_unresolved',
  'waiting_for_async_tool',
  'waiting_for_client',
  'waiting_for_human',
]);
/** `ChatMessageErrorAttribution`: whose fault an error is. */
const ATTRIBUTIONS = new Set(['harness', 'none', 'provider', 'system', 'unknown', 'user']);
const TRIGGERS = new Set<string>(Object.values(RequestTrigger));
const PROVIDERS = new Set<string>(Object.values(ModelProvider));

const WAIT_STAGES = new Set(['first_chunk', 'stream_idle', 'too_slow']);

/** The values each shared label can have besides `other`, for the contract test. */
export const AGENT_LABEL_VALUES = {
  attribution: ATTRIBUTIONS,
  provider: PROVIDERS,
  reason: RUN_REASONS,
  stage: WAIT_STAGES,
  status: RUN_STATUSES,
  trigger: TRIGGERS,
};

const faultOf = (status: string, attribution: unknown) => {
  if (!RUN_FAILED.has(status)) return 'none';
  return attribution ? label(attribution, ATTRIBUTIONS) : 'unknown';
};

const label = (value: unknown, known: Set<string>) =>
  typeof value === 'string' && known.has(value) ? value : 'other';

const msEntries = (value: unknown): [string, number][] =>
  value && typeof value === 'object'
    ? Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] >= 0,
      )
    : [];

/**
 * Registers the agent loop metrics on `registers` and installs the observers that feed them.
 * Returns a function that uninstalls them. `onIo` hears of every call the process makes, in the
 * async context that made it, inside a step or not.
 */
export const installAgentLoopMetrics = (
  registers: Registry[],
  onIo?: (resource: IoResource, ms: number) => void,
) => {
  const phase = new Histogram({
    buckets: AGENT_PHASE_BUCKETS,
    help: 'Agent step phase duration per step (wall clock). `runStep` holds the LLM call and tool execution; `llm.*` and `tool` are parts of it; `untimed` is step time outside any phase.',
    labelNames: ['engine', 'phase'] as const,
    name: 'lobehub_agent_step_phase_seconds',
    registers,
  });
  const steps = new Counter({
    help: 'Agent steps by how they ended: executed ran the LLM or tools; the others returned before that.',
    labelNames: ['engine', 'exit'] as const,
    name: 'lobehub_agent_steps_total',
    registers,
  });
  const ioSeconds = new Counter({
    help: 'Time agent steps spent in database statements, Redis commands and S3 requests, by the step phase that issued them.',
    labelNames: ['phase', 'resource'] as const,
    name: 'lobehub_agent_step_io_seconds_total',
    registers,
  });
  const ioCalls = new Counter({
    help: 'Database statements, Redis commands and S3 requests issued by agent steps, by step phase.',
    labelNames: ['phase', 'resource'] as const,
    name: 'lobehub_agent_step_io_calls_total',
    registers,
  });
  const cpuSeconds = new Counter({
    help: 'Main-thread time of known synchronous stretches inside agent steps (trace encode, replay parse, message diff, ...).',
    labelNames: ['name'] as const,
    name: 'lobehub_agent_step_cpu_seconds_total',
    registers,
  });
  const ttft = new Histogram({
    buckets: AGENT_PHASE_BUCKETS,
    help: 'Time from the start of an agent LLM call to its first streamed chunk, attempts that failed before it included.',
    labelNames: ['engine'] as const,
    name: 'lobehub_agent_llm_ttft_seconds',
    registers,
  });
  const llmCalls = new Counter({
    help: 'Requests for a reply with all their attempts, by provider. Incomplete ones failed or were stopped.',
    labelNames: ['engine', 'outcome', 'provider'] as const,
    name: 'lobehub_agent_llm_calls_total',
    registers,
  });
  const llmRetries = new Counter({
    help: 'Attempts to get a reply after the first one.',
    labelNames: ['engine', 'provider'] as const,
    name: 'lobehub_agent_llm_retries_total',
    registers,
  });
  const modelWaits = new Counter({
    help: 'Times a model kept a run waiting so long that people were told: nothing arrived yet (first_chunk), nothing more came (stream_idle) or hardly any output did (too_slow). The request goes on.',
    labelNames: ['engine', 'provider', 'stage'] as const,
    name: 'lobehub_agent_model_waits_total',
    registers,
  });
  const deliveries = new Counter({
    help: 'Queue deliveries of the agent step endpoint by outcome: executed, re-queued or 429 on a held step lock, a stale or skipped step, ...',
    labelNames: ['outcome'] as const,
    name: 'lobehub_agent_deliveries_total',
    registers,
  });
  const queueLag = new Histogram({
    buckets: AGENT_QUEUE_LAG_BUCKETS,
    help: 'Agent step delivery lag: arrival minus the publish time and its requested delay. Includes queue retries (see lobehub_agent_delivery_retries_total).',
    name: 'lobehub_agent_delivery_queue_lag_seconds',
    registers,
  });
  const retries = new Counter({
    help: 'Agent step deliveries that were queue retries (Upstash-Retried > 0).',
    name: 'lobehub_agent_delivery_retries_total',
    registers,
  });
  const heartbeat = new Histogram({
    buckets: AGENT_HEARTBEAT_BUCKETS,
    help: 'Actual interval between agent step lock heartbeats (scheduled every 30 s); longer means the event loop was blocked.',
    name: 'lobehub_agent_step_lock_heartbeat_interval_seconds',
    registers,
  });

  new Gauge({
    collect() {
      this.set({ engine: ENGINE }, countExecutingAgentRuns());
    },
    help: 'Agent runs with a step executing on this Pod at scrape time (in an LLM call, a tool, a DB write, ...). Runs queued between steps or waiting for a human, an async tool or a client are not counted. Sum over Pods for the cluster.',
    labelNames: ['engine'] as const,
    name: 'lobehub_agent_runs_executing',
    registers,
  });
  const runsStopped = new Counter({
    help: 'Agent runs that stopped on this Pod, by state status: done, error and interrupted end the run; waiting_* park it until a human, an async tool or a client resumes it (a resumed run counts again when it stops). Attribution says whose fault an error is. Runs whose process died and that a sweep ended later are not here; the log line agent.stale_abandon names them.',
    labelNames: ['attribution', 'engine', 'reason', 'status', 'trigger'] as const,
    name: 'lobehub_agent_runs_stopped_total',
    registers,
  });
  const runWall = new Histogram({
    buckets: AGENT_RUN_WALL_BUCKETS,
    help: 'Wall time of agent runs that ended (done, error, interrupted), from creation to the end, waits included.',
    labelNames: ['engine', 'status'] as const,
    name: 'lobehub_agent_run_wall_seconds',
    registers,
  });
  const runSteps = new Histogram({
    buckets: AGENT_RUN_STEP_BUCKETS,
    help: 'Steps of a run that ended.',
    labelNames: ['engine'] as const,
    name: 'lobehub_agent_run_steps',
    registers,
  });
  const runCost = new Histogram({
    buckets: AGENT_RUN_COST_BUCKETS,
    help: 'What a run cost until its end, in US dollars.',
    labelNames: ['engine'] as const,
    name: 'lobehub_agent_run_cost_usd',
    registers,
  });

  const observers: AgentLoopObservers = {
    delivery: (summary) => {
      deliveries.inc({ outcome: label(summary.outcome, OUTCOMES) });
      if (typeof summary.queueLagMs === 'number') queueLag.observe(summary.queueLagMs / 1000);
      if (typeof summary.retried === 'number' && summary.retried > 0) retries.inc();
    },
    heartbeat: (intervalMs) => heartbeat.observe(intervalMs / 1000),
    io: onIo,
    modelWait: (summary) =>
      modelWaits.inc({
        engine: ENGINE,
        provider: label(summary.provider, PROVIDERS),
        stage: label(summary.stage, WAIT_STAGES),
      }),
    run: (summary) => {
      const status = label(summary.status, RUN_STATUSES);
      runsStopped.inc({
        attribution: faultOf(status, summary.attribution),
        engine: ENGINE,
        reason: label(summary.reason, RUN_REASONS),
        status,
        trigger: label(summary.trigger, TRIGGERS),
      });
      if (!RUN_ENDED.has(status)) return;
      if (typeof summary.wallMs === 'number' && summary.wallMs >= 0)
        runWall.observe({ engine: ENGINE, status }, summary.wallMs / 1000);
      runSteps.observe({ engine: ENGINE }, typeof summary.steps === 'number' ? summary.steps : 0);
      runCost.observe({ engine: ENGINE }, typeof summary.cost === 'number' ? summary.cost : 0);
    },
    step: (summary) => {
      steps.inc({ engine: ENGINE, exit: label(summary.exit, EXITS) });
      for (const [name, ms] of msEntries(summary.phasesMs)) {
        phase.observe({ engine: ENGINE, phase: phaseLabel(name) }, ms / 1000);
      }
      if (typeof summary.untimedMs === 'number') {
        phase.observe({ engine: ENGINE, phase: 'untimed' }, summary.untimedMs / 1000);
      }
      let toolMs = 0;
      for (const [name, ms] of msEntries(summary.subMs)) {
        if (name.startsWith('tool.')) toolMs += ms;
        else if (name.startsWith('llm.'))
          phase.observe({ engine: ENGINE, phase: phaseLabel(name) }, ms / 1000);
      }
      if (toolMs > 0) phase.observe({ engine: ENGINE, phase: 'tool' }, toolMs / 1000);

      const byPhase = summary.ioByPhase as
        Record<string, Record<string, [number, number]>> | undefined;
      for (const [name, byResource] of Object.entries(byPhase ?? {})) {
        for (const [resource, totals] of Object.entries(byResource ?? {})) {
          if (!RESOURCES.has(resource) || !Array.isArray(totals)) continue;
          const labels = { phase: phaseLabel(name), resource };
          ioCalls.inc(labels, totals[0]);
          ioSeconds.inc(labels, totals[1] / 1000);
        }
      }
      for (const [name, ms] of msEntries(summary.cpuMs)) {
        cpuSeconds.inc({ name: phaseLabel(name) }, ms / 1000);
      }
      for (const call of Array.isArray(summary.llm) ? summary.llm : []) {
        const { attempts, provider, streamMs, ttftMs } = (call ?? {}) as Record<string, unknown>;
        const from = label(provider, PROVIDERS);
        llmCalls.inc({
          engine: ENGINE,
          outcome: typeof streamMs === 'number' ? 'completed' : 'incomplete',
          provider: from,
        });
        if (typeof attempts === 'number' && attempts > 1)
          llmRetries.inc({ engine: ENGINE, provider: from }, attempts - 1);
        if (typeof ttftMs === 'number') ttft.observe({ engine: ENGINE }, ttftMs / 1000);
      }
    },
  };

  (globalThis as ObservationGlobal)[OBSERVERS_KEY] = observers;
  return () => {
    const global = globalThis as ObservationGlobal;
    if (global[OBSERVERS_KEY] === observers) delete global[OBSERVERS_KEY];
  };
};
