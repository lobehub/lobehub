import { Registry } from '@prometheus-io/client';
import { describe, expect, it, vi } from 'vitest';

import { getAgentLoopObservation } from '../../../utils/agentLoopObservation/registry';
import {
  AGENT_RUNTIME_HOST_OBSERVER,
  countNewTopic,
  countRolloutFallback,
  countUnstarted,
  hostBridge,
  hostCall,
  hostPhase,
  hostStream,
  hostVolume,
  objectIo,
} from '../../../utils/agentRuntimeHostObservation';
import { countExecutingAgentRuns, recordAgentLoopIo } from './agentLoop';
import { installAgentRuntimeHostMetrics } from './agentRuntimeHost';

describe('Go turn host observation', () => {
  it('tells why a new topic did not get the Go engine', async () => {
    const registry = new Registry();
    const uninstall = installAgentRuntimeHostMetrics([registry]);
    try {
      countNewTopic('chosen');
      countNewTopic('switch_off');
      countNewTopic('switch_off');
      const metrics = await registry.metrics();
      for (const line of [
        '{engine="go-v1",reason="chosen"} 1',
        '{engine="legacy",reason="switch_off"} 2',
        '{engine="legacy",reason="switch_unreadable"} 0',
        '{engine="legacy",reason="not_deployed"} 0',
        '{engine="legacy",reason="old_client"} 0',
      ])
        expect(metrics).toContain(`lobehub_agent_runtime_new_topics_total${line}`);
    } finally {
      uninstall();
    }
    expect(() => countNewTopic('chosen')).not.toThrow();
  });

  it('counts what the rollout brought, and the rounds it cannot keep on the Go engine', async () => {
    const registry = new Registry();
    const uninstall = installAgentRuntimeHostMetrics([registry]);
    try {
      countNewTopic('rollout');
      countRolloutFallback('caller_tools');
      const metrics = await registry.metrics();
      expect(metrics).toContain(
        'lobehub_agent_runtime_new_topics_total{engine="go-v1",reason="rollout"} 1',
      );
      for (const [reason, count] of [
        ['caller_tools', 1],
        ['client_run', 0],
        ['switch_off', 0],
      ])
        expect(metrics).toContain(
          `lobehub_agent_runtime_rollout_fallbacks_total{reason="${reason}"} ${count}`,
        );
      // The labels are fixed lists: no topic and no user.
      expect(metrics.match(/rollout_fallbacks_total\{[^}]*\}/g)).toHaveLength(9);
    } finally {
      uninstall();
    }
    expect(() => countRolloutFallback('client_run')).not.toThrow();
  });

  it('counts turns that end before the Go engine has them', async () => {
    const registry = new Registry();
    const uninstall = installAgentRuntimeHostMetrics([registry]);
    try {
      countUnstarted('failed');
      const metrics = await registry.metrics();
      expect(metrics).toContain('lobehub_agent_runtime_runs_not_started_total{outcome="failed"} 1');
      for (const outcome of ['refused', 'stopped', 'too_large'])
        expect(metrics).toContain(
          `lobehub_agent_runtime_runs_not_started_total{outcome="${outcome}"} 0`,
        );
    } finally {
      uninstall();
    }
  });

  it('attributes concurrent SQL, Redis and object timings to the innermost scope', async () => {
    const registry = new Registry();
    const uninstall = installAgentRuntimeHostMetrics([registry]);
    try {
      const before = countExecutingAgentRuns();
      await Promise.all([
        hostPhase('trace.export', async () => {
          recordAgentLoopIo('db', 0.02);
          await hostPhase('trace.read_index', async () => {
            await Promise.resolve();
            expect(countExecutingAgentRuns()).toBe(before);
            recordAgentLoopIo('db', 0.035);
            getAgentLoopObservation().recordIo('redis', 12, 400);
          });
          recordAgentLoopIo('db', 0.01);
        }),
        hostPhase('trace.read_step', async () => {
          await objectIo(
            'trace.download',
            async () => 42,
            (n) => n,
          );
          await expect(
            objectIo(
              'trace.download',
              async () => {
                throw new Error('fail');
              },
              () => 55,
            ),
          ).rejects.toThrow('fail');
          hostVolume('trace.download', 128);
          recordAgentLoopIo('db', 0.01);
        }),
      ]);
      recordAgentLoopIo('db', 1);
      const metrics = await registry.metrics();
      for (const [phase, resource, seconds] of [
        ['trace.export', 'db', 0.03],
        ['trace.read_index', 'db', 0.035],
        ['trace.read_index', 'redis', 0.012],
        ['trace.read_step', 'db', 0.01],
      ])
        expect(metrics).toContain(
          `lobehub_agent_runtime_host_io_seconds_sum{phase="${phase}",resource="${resource}"} ${seconds}`,
        );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_phase_seconds_count{phase="trace.download",outcome="error"} 1',
      );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_io_seconds_count{phase="trace.download",resource="s3"} 2',
      );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_io_without_size_total{phase="trace.download",resource="s3"} 1',
      );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_io_without_size_total{phase="trace.export",resource="db"} 2',
      );
      expect(metrics).not.toMatch(/io_bytes_total\{[^}]*resource="db"/);
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_io_bytes_total{phase="trace.download",resource="s3"} 42',
      );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_io_bytes_total{phase="trace.read_index",resource="redis"} 400',
      );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_trace_bytes_total{stage="trace.download"} 128',
      );
      expect(metrics).not.toContain('lobehub_agent_step');
    } finally {
      uninstall();
    }
  });
  it('keeps completed I/O successful when sizing fails and distinguishes a measured empty body', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const observed = async (size: (value: string) => number) => {
      const registry = new Registry();
      const uninstall = installAgentRuntimeHostMetrics([registry]);
      try {
        const read = vi.fn(async () => 'content');
        await expect(objectIo('trace.download', read, size)).resolves.toBe('content');
        expect(read).toHaveBeenCalledOnce();
        return await registry.metrics();
      } finally {
        uninstall();
      }
    };
    const unsized =
      'lobehub_agent_runtime_host_io_without_size_total{phase="trace.download",resource="s3"} 1';
    try {
      const failed = await observed(() => {
        throw new Error('private transport ticket');
      });
      expect(failed).toContain(
        'lobehub_agent_runtime_host_phase_seconds_count{phase="trace.download",outcome="ok"} 1',
      );
      expect(failed).toContain(unsized);
      expect(failed).not.toContain('private');
      expect(await observed(() => Number.NaN)).toContain(unsized);
      expect(await observed(() => 0)).not.toContain(unsized);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
  it('detaches safely and preserves stream cleanup', async () => {
    const registry = new Registry();
    const uninstall = installAgentRuntimeHostMetrics([registry]);
    try {
      const close = vi.fn();
      async function* source() {
        try {
          await Promise.resolve();
          recordAgentLoopIo('db', 0.075);
          yield 5;
        } finally {
          close();
          recordAgentLoopIo('redis', 0.002);
        }
      }
      const stream = hostStream('tool.stream', source());
      expect((await stream.next()).value).toBe(5);
      await stream.return(undefined);
      expect(close).toHaveBeenCalledOnce();
      const metrics = await registry.metrics();
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_phase_seconds_count{phase="tool.stream",outcome="cancelled"} 1',
      );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_io_seconds_sum{phase="tool.stream",resource="db"} 0.075',
      );
      expect(metrics).toContain(
        'lobehub_agent_runtime_host_io_seconds_sum{phase="tool.stream",resource="redis"} 0.002',
      );
      uninstall();
      await hostPhase('trace.export', async () => 42);
      expect(await registry.metrics()).toBe(metrics);
    } finally {
      uninstall();
    }
  });
  it('never turns a failing observer into an execution error or a retry', async () => {
    const fail = () => {
      throw new Error('observer');
    };
    const previous = hostBridge[AGENT_RUNTIME_HOST_OBSERVER];
    hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = { duration: fail, io: fail, volume: fail };
    try {
      await expect(
        hostPhase('trace.read_step', async () => {
          recordAgentLoopIo('db', 1);
          hostVolume('trace.download', 1);
          return 42;
        }),
      ).resolves.toBe(42);
      await expect(
        hostPhase('trace.read_index', async () => {
          throw new Error('execution');
        }),
      ).rejects.toThrow('execution');
    } finally {
      if (previous) hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = previous;
      else delete hostBridge[AGENT_RUNTIME_HOST_OBSERVER];
    }
  });

  it('counts the calls to the Go worker by method and code', async () => {
    const registry = new Registry();
    const uninstall = installAgentRuntimeHostMetrics([registry]);
    hostCall('Start', 120, 'ok');
    hostCall('Start', 15_000, 'Unavailable');
    const metrics = await registry.metrics();
    uninstall();
    hostCall('Start', 1, 'ok');
    expect(metrics).toContain(
      'lobehub_agent_runtime_host_worker_rpc_seconds_count{method="Start",code="ok"} 1',
    );
    expect(metrics).toContain(
      'lobehub_agent_runtime_host_worker_rpc_seconds_sum{method="Start",code="Unavailable"} 15',
    );
  });
});
