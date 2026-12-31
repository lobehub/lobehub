import { Registry } from '@prometheus-io/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  describeActiveAgentPhases,
  installAgentLoopMetrics,
  phaseLabel,
  recordAgentLoopIo,
} from './agentLoop';

const OBSERVATION_KEY = Symbol.for('lobehub.agentLoopObservation');
const OBSERVERS_KEY = Symbol.for('lobehub.agentLoopObservers');
const global = globalThis as Record<symbol, any>;

const value = (body: string, sample: string) => {
  const line = body.split('\n').find((candidate) => candidate.startsWith(`${sample} `));
  return line === undefined ? undefined : Number(line.slice(sample.length + 1));
};

afterEach(() => {
  delete global[OBSERVATION_KEY];
  delete global[OBSERVERS_KEY];
});

describe('agent loop bridge', () => {
  it('is a no-op before the OSS registry exists', () => {
    expect(() => recordAgentLoopIo('db', 0.01)).not.toThrow();
    expect(describeActiveAgentPhases(0)).toEqual([]);
  });

  it('forwards statement timings and stall windows to the OSS registry', () => {
    const recordIo = vi.fn();
    const describeActive = vi.fn(() => ['op_1#2 appendTrace 900ms running']);
    global[OBSERVATION_KEY] = { describeActive, recordIo };

    recordAgentLoopIo('db', 0.025);
    expect(recordIo).toHaveBeenCalledWith('db', 25);
    expect(describeActiveAgentPhases(123)).toEqual(['op_1#2 appendTrace 900ms running']);
    expect(describeActive).toHaveBeenCalledWith(123, undefined);
  });

  it('swallows a failing registry', () => {
    global[OBSERVATION_KEY] = {
      describeActive: () => {
        throw new Error('boom');
      },
      recordIo: () => {
        throw new Error('boom');
      },
    };
    expect(() => recordAgentLoopIo('db', 1)).not.toThrow();
    expect(describeActiveAgentPhases(0)).toEqual([]);
  });

  it('keeps phase labels bounded', () => {
    expect(phaseLabel('appendTrace')).toBe('appendTrace');
    expect(phaseLabel('llm.ttft')).toBe('llm.ttft');
    expect(phaseLabel('tool.lobe-web-browsing____search')).toBe('tool');
    expect(phaseLabel('weird name')).toBe('other');
  });

  it('turns step, delivery and heartbeat summaries into metrics', async () => {
    const registry = new Registry();
    const uninstall = installAgentLoopMetrics([registry]);
    const observers = global[OBSERVERS_KEY];

    observers.step({
      cpuMs: { 'trace.encode': 120 },
      exit: 'executed',
      ioByPhase: { queryMessages: { db: [3, 45] }, runStep: { redis: [2, 10] } },
      llm: [{ model: 'm', provider: 'p', ttftMs: 1500 }],
      phasesMs: { queryMessages: 300, runStep: 9000 },
      subMs: { 'llm.ttft': 1500, 'tool.a': 200, 'tool.b': 300 },
      untimedMs: 40,
    });
    observers.step({ exit: 'mystery', phasesMs: {} });
    observers.delivery({ outcome: 'locked-requeued', queueLagMs: 2500, retried: 1 });
    observers.heartbeat(45_000);

    const body = await registry.metrics();
    expect(value(body, 'lobehub_agent_steps_total{engine="legacy",exit="executed"}')).toBe(1);
    expect(value(body, 'lobehub_agent_steps_total{engine="legacy",exit="other"}')).toBe(1);
    expect(
      value(body, 'lobehub_agent_step_phase_seconds_sum{engine="legacy",phase="runStep"}'),
    ).toBe(9);
    expect(value(body, 'lobehub_agent_step_phase_seconds_sum{engine="legacy",phase="tool"}')).toBe(
      0.5,
    );
    expect(
      value(body, 'lobehub_agent_step_phase_seconds_sum{engine="legacy",phase="llm.ttft"}'),
    ).toBe(1.5);
    expect(
      value(body, 'lobehub_agent_step_phase_seconds_sum{engine="legacy",phase="untimed"}'),
    ).toBe(0.04);
    expect(
      value(body, 'lobehub_agent_step_io_calls_total{phase="queryMessages",resource="db"}'),
    ).toBe(3);
    expect(
      value(body, 'lobehub_agent_step_io_seconds_total{phase="queryMessages",resource="db"}'),
    ).toBe(0.045);
    expect(value(body, 'lobehub_agent_step_cpu_seconds_total{name="trace.encode"}')).toBe(0.12);
    expect(value(body, 'lobehub_agent_llm_ttft_seconds_count{engine="legacy"}')).toBe(1);
    expect(value(body, 'lobehub_agent_deliveries_total{outcome="locked-requeued"}')).toBe(1);
    expect(value(body, 'lobehub_agent_delivery_queue_lag_seconds_sum')).toBe(2.5);
    expect(value(body, 'lobehub_agent_delivery_retries_total')).toBe(1);
    expect(value(body, 'lobehub_agent_step_lock_heartbeat_interval_seconds_sum')).toBe(45);
    // No id, model or tool name ever becomes a label.
    expect(body).not.toMatch(/model=|operation|tool\.a/);

    uninstall();
    expect(global[OBSERVERS_KEY]).toBeUndefined();
  });

  it('counts the runs with a step phase executing on this Pod at scrape time', async () => {
    const registry = new Registry();
    const uninstall = installAgentLoopMetrics([registry]);

    // No OSS registry yet (no step ran in this process).
    expect(value(await registry.metrics(), 'lobehub_agent_runs_executing{engine="legacy"}')).toBe(
      0,
    );

    const active = new Set([
      { operationId: 'op_a', phase: 'runStep', startedAt: 1, stepIndex: 3 },
      // A nested phase of the same run counts once.
      { operationId: 'op_a', phase: 'appendTrace', startedAt: 2, stepIndex: 3 },
      { operationId: 'op_b', phase: 'queryMessages', startedAt: 3, stepIndex: 0 },
    ]);
    global[OBSERVATION_KEY] = { active };
    expect(value(await registry.metrics(), 'lobehub_agent_runs_executing{engine="legacy"}')).toBe(
      2,
    );

    active.clear();
    expect(value(await registry.metrics(), 'lobehub_agent_runs_executing{engine="legacy"}')).toBe(
      0,
    );

    // A registry without the set (an older OSS build) reads as none, not as a scrape error.
    global[OBSERVATION_KEY] = {};
    expect(value(await registry.metrics(), 'lobehub_agent_runs_executing{engine="legacy"}')).toBe(
      0,
    );

    uninstall();
  });

  it('counts run stops by status and times the runs that ended', async () => {
    const registry = new Registry();
    const uninstall = installAgentLoopMetrics([registry]);
    const observers = global[OBSERVERS_KEY];

    observers.run({ operationId: 'op_1', status: 'done', wallMs: 120_000 });
    observers.run({ operationId: 'op_2', status: 'error', wallMs: 3000 });
    // Parked: counted, but its wall time is not final, so it is not timed.
    observers.run({ operationId: 'op_3', status: 'waiting_for_human', wallMs: 50_000 });
    observers.run({ operationId: 'op_4', status: 'mystery' });

    const body = await registry.metrics();
    expect(
      value(
        body,
        'lobehub_agent_runs_stopped_total{attribution="none",engine="legacy",reason="other",status="done",trigger="other"}',
      ),
    ).toBe(1);
    expect(
      value(
        body,
        'lobehub_agent_runs_stopped_total{attribution="unknown",engine="legacy",reason="other",status="error",trigger="other"}',
      ),
    ).toBe(1);
    expect(
      value(
        body,
        'lobehub_agent_runs_stopped_total{attribution="none",engine="legacy",reason="other",status="waiting_for_human",trigger="other"}',
      ),
    ).toBe(1);
    expect(
      value(
        body,
        'lobehub_agent_runs_stopped_total{attribution="none",engine="legacy",reason="other",status="other",trigger="other"}',
      ),
    ).toBe(1);
    expect(value(body, 'lobehub_agent_run_wall_seconds_sum{engine="legacy",status="done"}')).toBe(
      120,
    );
    expect(
      value(body, 'lobehub_agent_run_wall_seconds_count{engine="legacy",status="error"}'),
    ).toBe(1);
    expect(body).not.toMatch(
      /lobehub_agent_run_wall_seconds_count\{engine="legacy",status="waiting_for_human"\}/,
    );
    expect(body).not.toMatch(/op_\d/);

    uninstall();
  });
});
