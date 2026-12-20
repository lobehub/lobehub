import { Registry } from '@prometheus-io/client';
import { describe, expect, it, vi } from 'vitest';

import { getAgentLoopObservation } from '../../../utils/agentLoopObservation/registry';
import {
  hostBridge,
  hostEncode,
  hostPhase,
  hostSpan,
  hostStream,
  hostVolume,
  LOOP_HOST_OBSERVER,
  objectIo,
  observeAttemptTiming,
  observeHostIo,
} from '../../../utils/loopHostObservation';
import { countExecutingAgentRuns, recordAgentLoopIo } from './agentLoop';
import { installLoopHostMetrics } from './loopHost';

describe('Go turn host observation', () => {
  it('attributes concurrent pool, SQL, Redis and object timings to the innermost scope', async () => {
    const registry = new Registry();
    const uninstall = installLoopHostMetrics([registry]);
    try {
      const before = countExecutingAgentRuns();
      await Promise.all([
        hostPhase('turn.acquire', () =>
          hostPhase('turn.transaction', async () => {
            recordAgentLoopIo('db', 0.02);
            await hostPhase('history.load', async () => {
              await Promise.resolve();
              expect(countExecutingAgentRuns()).toBe(before);
              observeHostIo('pool', 3);
              recordAgentLoopIo('db', 0.035);
              getAgentLoopObservation().recordIo('redis', 12, 400);
            });
            recordAgentLoopIo('db', 0.01);
          }),
        ),
        hostPhase('trace.append', async () => {
          await objectIo(
            'trace.upload',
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
          hostVolume('trace.raw', 128);
          hostVolume('trace.steps', 2);
          hostEncode('trace.encode', () => 42);
          recordAgentLoopIo('db', 0.01);
        }),
      ]);
      recordAgentLoopIo('db', 1);
      observeHostIo('pool', 2);
      const metrics = await registry.metrics();
      for (const [phase, resource, seconds] of [
        ['turn.acquire', 'db', 0.03],
        ['history.load', 'db', 0.035],
        ['history.load', 'pool', 0.003],
        ['history.load', 'redis', 0.012],
        ['trace.append', 'db', 0.01],
      ])
        expect(metrics).toContain(
          `lobehub_loop_host_io_seconds_sum{phase="${phase}",resource="${resource}"} ${seconds}`,
        );
      expect(metrics).toContain(
        'lobehub_loop_host_phase_seconds_count{phase="trace.download",outcome="error"} 1',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_io_seconds_count{phase="trace.download",resource="s3"} 1',
      );
      expect(metrics).not.toContain('lobehub_loop_host_io_bytes_total{phase="trace.download"');
      expect(metrics).toContain(
        'lobehub_loop_host_io_without_size_total{phase="trace.download",resource="s3"} 1',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_io_without_size_total{phase="turn.acquire",resource="db"} 2',
      );
      expect(metrics).not.toMatch(/io_without_size_total\{[^}]*resource="pool"/);
      expect(metrics).not.toMatch(/io_bytes_total\{[^}]*resource="db"/);
      expect(metrics).toContain(
        'lobehub_loop_host_io_bytes_total{phase="trace.upload",resource="s3"} 42',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_io_bytes_total{phase="history.load",resource="redis"} 400',
      );
      expect(metrics).toContain('lobehub_loop_host_trace_bytes_total{stage="trace.raw"} 128');
      expect(metrics).toContain('lobehub_loop_host_trace_steps_total 2');
      expect(metrics).not.toContain('lobehub_agent_step');
    } finally {
      uninstall();
    }
  });
  it('keeps acknowledged I/O successful when sizing fails and distinguishes a measured empty body', async () => {
    const registry = new Registry();
    const uninstall = installLoopHostMetrics([registry]);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const write = vi.fn(async () => 'accepted');
      await expect(
        objectIo('result.upload', write, () => {
          throw new Error('private transport ticket');
        }),
      ).resolves.toBe('accepted');
      expect(write).toHaveBeenCalledOnce();
      await objectIo(
        'result.download',
        async () => '',
        (text) => text.length,
      );
      await objectIo(
        'trace.upload',
        async () => 'ok',
        () => Number.NaN,
      );
      const metrics = await registry.metrics();
      expect(metrics).toContain(
        'lobehub_loop_host_phase_seconds_count{phase="result.upload",outcome="ok"} 1',
      );
      for (const phase of ['result.upload', 'trace.upload']) {
        expect(metrics).toContain(
          `lobehub_loop_host_io_without_size_total{phase="${phase}",resource="s3"} 1`,
        );
      }
      expect(metrics).not.toContain(
        'lobehub_loop_host_io_without_size_total{phase="result.download"',
      );
      expect(metrics).not.toContain('private');
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      uninstall();
    }
  });
  it('counts only measured times, detaches safely and preserves stream cleanup', async () => {
    const registry = new Registry();
    const uninstall = installLoopHostMetrics([registry]);
    try {
      observeAttemptTiming({
        providerSentAtMs: 100,
        providerResponseAtMs: 210,
        providerFirstEventAtMs: 99,
        providerFirstOutputAtMs: 100,
      });
      hostSpan('turn.wall', 0, Infinity);
      const close = vi.fn();
      async function* source() {
        try {
          await Promise.resolve();
          recordAgentLoopIo('db', 0.075);
          yield 5;
        } finally {
          close();
          observeHostIo('pool', 2);
        }
      }
      const stream = hostStream('adapter.stream', source());
      expect((await stream.next()).value).toBe(5);
      await stream.return(undefined);
      expect(close).toHaveBeenCalledOnce();
      const metrics = await registry.metrics();
      expect(metrics).toContain(
        'lobehub_loop_host_phase_seconds_sum{phase="model.response",outcome="ok"} 0.11',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_phase_seconds_count{phase="model.first_output",outcome="ok"} 1',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_phase_seconds_count{phase="adapter.stream",outcome="cancelled"} 1',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_io_seconds_sum{phase="adapter.stream",resource="db"} 0.075',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_io_seconds_sum{phase="adapter.stream",resource="pool"} 0.002',
      );
      expect(metrics).not.toMatch(/model.first_event|model.first_text|turn.wall/);
      uninstall();
      await hostPhase('adapter.render', async () => 42);
      expect(await registry.metrics()).toBe(metrics);
    } finally {
      uninstall();
    }
  });
  it('never turns a failing observer into an execution error or a provider retry', async () => {
    const fail = () => {
      throw new Error('observer');
    };
    const previous = hostBridge[LOOP_HOST_OBSERVER];
    hostBridge[LOOP_HOST_OBSERVER] = { duration: fail, io: fail, volume: fail };
    try {
      await expect(
        hostPhase('turn.commit', async () => {
          recordAgentLoopIo('db', 1);
          hostVolume('trace.raw', 1);
          return 42;
        }),
      ).resolves.toBe(42);
      expect(hostEncode('adapter.evidence', () => 6)).toBe(6);
      await expect(
        hostPhase('turn.acquire', async () => {
          throw new Error('execution');
        }),
      ).rejects.toThrow('execution');
    } finally {
      if (previous) hostBridge[LOOP_HOST_OBSERVER] = previous;
      else delete hostBridge[LOOP_HOST_OBSERVER];
    }
  });
});
