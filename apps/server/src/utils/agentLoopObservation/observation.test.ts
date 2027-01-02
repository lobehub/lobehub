import { CURRENT_VERSION } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  classifyDelivery,
  noteAgentDelivery,
  noteDeliveryRequeue,
  runInAgentDelivery,
} from './delivery';
import { createHeartbeatWatch } from './heartbeat';
import { recordStepToolUsage, startLlmCallObservation } from './llm';
import { instrumentRedisClient } from './redis';
import {
  AGENT_LOOP_OBSERVATION_KEY,
  AGENT_LOOP_OBSERVERS_KEY,
  getAgentLoopObservation,
} from './registry';
import { logAgentRunSummary } from './runSummary';
import { createStepObservation, noteStepHandoff, recordIo, timeCpu, timeIo } from './step';
import { isOperationSampled } from './stepLog';

const loggedLines = (spy: ReturnType<typeof vi.spyOn>): Record<string, any>[] =>
  (spy.mock.calls as unknown[][]).map(([line]) => JSON.parse(String(line)) as Record<string, any>);

describe('agentLoopObservation', () => {
  let info: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
    (globalThis as any)[AGENT_LOOP_OBSERVERS_KEY] = {};
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('shares one registry per process through the global symbol', () => {
    const registry = getAgentLoopObservation();
    expect((globalThis as any)[AGENT_LOOP_OBSERVATION_KEY]).toBe(registry);
    expect(getAgentLoopObservation()).toBe(registry);
  });

  it('attributes I/O and CPU to the phase the async work started in', async () => {
    const step = createStepObservation('op_1', 2);

    await step.timer.time('queryMessages', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      recordIo('db', 12);
      recordIo('db', 8);
    });
    await step.timer.time('appendTrace', async () => {
      await timeIo(
        's3',
        async () => new Uint8Array(512),
        (bytes) => bytes.byteLength,
      );
      timeCpu('trace.encode', () => JSON.stringify({ a: 1 }));
    });
    // Outside a phase but inside no step: dropped.
    recordIo('db', 100);

    step.finish();
    const [line] = loggedLines(info);

    expect(line).toMatchObject({
      engine: 'legacy',
      event: 'agent.step',
      exit: 'executed',
      ioByPhase: { appendTrace: { s3: [1, expect.any(Number)] }, queryMessages: { db: [2, 20] } },
      operationId: 'op_1',
      service: 'lobehub-server',
      version: CURRENT_VERSION,
      stepIndex: 2,
    });
    expect(line.io.db).toEqual({ bytes: 0, ms: 20, n: 2 });
    expect(line.io.s3).toMatchObject({ bytes: 512, n: 1 });
    expect(line.cpuMs).toHaveProperty('trace.encode');
    expect(Object.keys(line.phasesMs)).toEqual(['queryMessages', 'appendTrace']);
    expect(line.untimedMs).toBeGreaterThanOrEqual(0);
  });

  it('carries I/O that completes after its step was logged into the next step', async () => {
    const first = createStepObservation('op_late', 0);
    let finishUpload!: () => void;
    const upload = new Promise<void>((resolve) => {
      finishUpload = resolve;
    });
    let background!: Promise<unknown>;
    await first.timer.time('appendTrace', () => {
      // Started by the phase, finished after the step: an inline step's trace upload.
      background = timeIo(
        's3',
        async () => {
          await upload;
          timeCpu('trace.encode', () => undefined);
          return new Uint8Array(64);
        },
        (bytes) => bytes.byteLength,
      );
    });
    first.finish();
    finishUpload();
    await background;

    const second = createStepObservation('op_late', 1);
    second.finish();
    const [firstLine, secondLine] = loggedLines(info);

    expect(firstLine.io).toBeUndefined();
    expect(secondLine.ioByPhase).toEqual({ 'late.appendTrace': { s3: [1, expect.any(Number)] } });
    expect(secondLine.io.s3.bytes).toBe(64);
    expect(secondLine.cpuMs).toHaveProperty('late.trace.encode');
    // Handed over once.
    createStepObservation('op_late', 2).finish();
    expect(loggedLines(info)[2].io).toBeUndefined();
  });

  it('lists running phases, and ended ones that overlap a stall', async () => {
    const registry = getAgentLoopObservation();
    const step = createStepObservation('op_active', 7);
    const before = performance.now();

    let seenWhileRunning: string[] = [];
    await step.timer.time('contextBuild', async () => {
      seenWhileRunning = registry.describeActive(before);
    });

    expect(seenWhileRunning.some((entry) => entry.startsWith('op_active#7 contextBuild'))).toBe(
      true,
    );
    expect(seenWhileRunning.find((entry) => entry.startsWith('op_active#7'))).toMatch(/running$/);
    expect(registry.describeActive(before).find((e) => e.startsWith('op_active#7'))).toMatch(
      /ended$/,
    );
    expect(
      registry.describeActive(performance.now() + 1).some((e) => e.startsWith('op_active#7')),
    ).toBe(false);
  });

  it('records an early exit and hands the step to the observers', () => {
    const observed: any[] = [];
    (globalThis as any)[AGENT_LOOP_OBSERVERS_KEY].step = (summary: unknown) =>
      observed.push(summary);
    const step = createStepObservation('op_2', 0);

    expect(step.finishWith('stale', 'result')).toBe('result');
    step.finish();

    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({ exit: 'stale', operationId: 'op_2' });
  });

  it('survives a throwing observer', () => {
    (globalThis as any)[AGENT_LOOP_OBSERVERS_KEY].step = () => {
      throw new Error('boom');
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => createStepObservation('op_3', 0).finish()).not.toThrow();
  });

  it('records LLM timings, handoff and tool time without content', async () => {
    const step = createStepObservation('op_llm', 4);

    await step.timer.time('runStep', async () => {
      const call = startLlmCallObservation({ model: 'model-a', provider: 'provider-a' });
      call?.firstChunk();
      call?.firstChunk();
      call?.result({
        finishReason: 'stop',
        usage: { totalInputTokens: 100, totalOutputTokens: 20 },
      });
      call?.close();
      noteStepHandoff({ delayMs: 50, mode: 'queue' });
    });
    recordStepToolUsage(
      step,
      { byTool: [{ calls: 1, name: 'search', totalTimeMs: 100 }] },
      {
        byTool: [
          { calls: 2, name: 'search', totalTimeMs: 350 },
          { calls: 1, name: 'idle', totalTimeMs: 0 },
        ],
      },
    );
    step.finish();
    const [line] = loggedLines(info);

    expect(line.llm).toEqual([
      expect.objectContaining({
        finishReason: 'stop',
        inputTokens: 100,
        model: 'model-a',
        outputTokens: 20,
        provider: 'provider-a',
        ttftMs: expect.any(Number),
      }),
    ]);
    expect(line.subMs).toMatchObject({
      'llm.finalize': expect.any(Number),
      'llm.total': expect.any(Number),
      'llm.ttft': expect.any(Number),
      'tool.idle': 0,
      'tool.search': 250,
    });
    expect(line.handoff).toEqual({ delayMs: 50, mode: 'queue' });
  });

  it('does nothing outside a step', async () => {
    expect(startLlmCallObservation({ model: 'm' })).toBeUndefined();
    expect(timeCpu('x', () => 3)).toBe(3);
    await expect(timeIo('s3', async () => 4)).resolves.toBe(4);
    expect(info).not.toHaveBeenCalled();
  });

  describe('sampling', () => {
    it('keeps every operation by default and none at 0', () => {
      expect(isOperationSampled('op_a')).toBe(true);
      expect(isOperationSampled('op_a', 0)).toBe(false);
    });

    it('decides per operation, so every line of a run is kept or dropped together', () => {
      const ids = Array.from({ length: 2000 }, (_, i) => `op_${i}`);
      const kept = ids.filter((id) => isOperationSampled(id, 0.25));
      expect(kept.length).toBeGreaterThan(400);
      expect(kept.length).toBeLessThan(600);
      expect(kept.every((id) => isOperationSampled(id, 0.25))).toBe(true);
    });

    it('still logs a step whose own phases ran slow', async () => {
      vi.stubEnv('AGENT_RUNTIME_LOG_SAMPLE_RATE', '0');
      let now = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      const fast = createStepObservation('op_fast', 0);
      await fast.timer.time('loadAgentState', () => {
        now += 10;
      });
      fast.finish();
      const slow = createStepObservation('op_slow', 0);
      await slow.timer.time('appendTrace', () => {
        now += 1500;
      });
      slow.finish();

      const lines = loggedLines(info);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ forced: true, operationId: 'op_slow', sampleRate: 0 });
    });
  });

  describe('delivery', () => {
    it('classifies by response and steps', () => {
      const step = (exit: string) => ({ exit, ownMs: 0, phases: {}, stepIndex: 0, totalMs: 0 });
      expect(classifyDelivery(429, [])).toBe('locked-429');
      expect(classifyDelivery(500, [])).toBe('error');
      expect(classifyDelivery(401, [])).toBe('missing-metadata');
      expect(classifyDelivery(200, [step('locked')])).toBe('locked-requeued');
      expect(classifyDelivery(200, [step('stale')])).toBe('stale');
      expect(classifyDelivery(200, [step('executed'), step('skipped')])).toBe('executed');
      expect(classifyDelivery(200, [])).toBe('none');
    });

    it('logs queue lag, retries and the steps it ran', async () => {
      const observed: any[] = [];
      (globalThis as any)[AGENT_LOOP_OBSERVERS_KEY].delivery = (summary: unknown) =>
        observed.push(summary);

      const response = await runInAgentDelivery(async () => {
        noteAgentDelivery({
          delayMs: 1000,
          enqueuedAt: Date.now() - 5000,
          messageId: 'msg_1',
          operationId: 'op_d',
          retried: 1,
          stepIndex: 3,
        });
        const first = createStepObservation('op_d', 3);
        await first.timer.time('runStep', () => undefined);
        first.finish();
        const second = createStepObservation('op_d', 4);
        second.finishWith('locked', undefined);
        noteDeliveryRequeue('deadline', 5);
        return new Response('{}', { status: 200 });
      });

      expect(response.status).toBe(200);
      const delivery = loggedLines(info).find((line) => line.event === 'agent.delivery')!;
      expect(delivery).toMatchObject({
        messageId: 'msg_1',
        operationId: 'op_d',
        outcome: 'executed',
        retried: 1,
        status: 200,
        stepIndex: 3,
      });
      expect(delivery.requeued).toEqual({ reason: 'deadline', stepIndex: 5 });
      expect(delivery.queueLagMs).toBeGreaterThanOrEqual(3900);
      expect(delivery.queueLagMs).toBeLessThan(4500);
      expect(delivery.steps.map((s: any) => [s.stepIndex, s.exit])).toEqual([
        [3, 'executed'],
        [4, 'locked'],
      ]);
      expect(observed).toHaveLength(1);
    });

    it('logs nothing for a request that never named an operation', async () => {
      await runInAgentDelivery(async () => new Response('{}', { status: 400 }));
      expect(info).not.toHaveBeenCalled();
    });

    it('logs a failed handler as an error and rethrows', async () => {
      await expect(
        runInAgentDelivery(async () => {
          noteAgentDelivery({ operationId: 'op_err', stepIndex: 0 });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(loggedLines(info)[0]).toMatchObject({ outcome: 'error', status: 500 });
    });
  });

  it('summarises a run from its state, counting the step that ends it', async () => {
    await runInAgentDelivery(async () => {
      noteAgentDelivery({ operationId: 'op_run', stepIndex: 0 });
      const first = createStepObservation('op_run', 0);
      await first.timer.time('runStep', () => undefined);
      first.finish();
      // The ending step logs the summary from its own `finishOperation`, before it finishes.
      const ending = createStepObservation('op_run', 1);
      await ending.timer.time('runStep', () => undefined);
      await ending.timer.time('finishOperation', () =>
        logAgentRunSummary({
          operationId: 'op_run',
          reason: 'done',
          state: {
            cost: { total: 0.5 },
            createdAt: new Date(Date.now() - 60_000).toISOString(),
            status: 'done',
            stepCount: 12,
            usage: {
              compression: { count: 1, totalTimeMs: 88_000 },
              humanInteraction: { totalWaitingTimeMs: 3000 },
              llm: { apiCalls: 6, processingTimeMs: 40_000, tokens: { input: 1000, output: 200 } },
              tools: {
                byTool: [
                  { calls: 1, name: 'a', totalTimeMs: 10 },
                  { calls: 2, name: 'b', totalTimeMs: 900 },
                ],
                totalCalls: 3,
                totalTimeMs: 910,
              },
            },
          },
        }),
      );
      ending.finish();
      return new Response('{}');
    });

    const run = loggedLines(info).find((line) => line.event === 'agent.run')!;
    expect(run).toMatchObject({
      compression: { calls: 1, ms: 88_000 },
      cost: 0.5,
      humanWaitMs: 3000,
      llm: { calls: 6, inputTokens: 1000, ms: 40_000, outputTokens: 200 },
      reason: 'done',
      steps: 12,
      thisDelivery: { steps: 2 },
      tools: { calls: 3, ms: 910, top: [{ name: 'b' }, { name: 'a' }] },
    });
    expect(Object.keys(run.thisDelivery.phasesMs).sort()).toEqual(['runStep']);
    expect(run.wallMs).toBeGreaterThanOrEqual(60_000);
  });

  it('says why a run has its engine, in the fields the Go engine has too', () => {
    logAgentRunSummary({
      operationId: 'op_kept',
      reason: 'done',
      state: {
        origin: {
          engineNote: {
            by: 'rollout_fallback',
            fallback: 'caller_tools',
            share: 'new-topics',
          },
        },
      },
    });
    logAgentRunSummary({
      operationId: 'op_missed',
      reason: 'done',
      state: {
        origin: { engineNote: { by: 'draw_miss', percent: 0.5, share: 'existing-topics' } },
      },
    });
    logAgentRunSummary({ operationId: 'op_other', reason: 'done', state: { origin: {} } });
    const [kept, missed, other] = loggedLines(info);
    expect(kept).toMatchObject({
      engineBy: 'rollout_fallback',
      engineFallback: 'caller_tools',
      engineShare: 'new-topics',
    });
    expect(missed).toMatchObject({
      engineBy: 'draw_miss',
      enginePercent: 0.5,
      engineShare: 'existing-topics',
    });
    expect(other).not.toHaveProperty('engineBy');
  });

  it('logs a late heartbeat and counts beats into the step', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const step = createStepObservation('op_hb', 1);

    step.bind('heartbeat', () => {
      const watch = createHeartbeatWatch({
        intervalMs: 30_000,
        lockTtlMs: 120_000,
        operationId: 'op_hb',
        stepIndex: 1,
      });
      now = 30_000;
      watch.beat();
      now = 80_000;
      watch.beat();
      watch.refreshed(false);
    });

    expect(step.heartbeat).toEqual({ beats: 2, maxIntervalMs: 50_000, notRefreshed: 1 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0][0]))).toMatchObject({
      event: 'agent.step_lock_heartbeat_late',
      intervalMs: 50_000,
    });
  });

  describe('instrumentRedisClient', () => {
    const fakeClient = () => {
      const client = {
        multi: () => client.pipeline(),
        pipeline: () => ({
          exec: async () => [
            [null, 'OK'],
            [null, 'abcd'],
          ],
        }),
        sendCommand: vi.fn(
          (command: { args?: unknown[]; promise: Promise<unknown> }, _stream?: unknown) => {
            return command.promise;
          },
        ),
      };
      return client;
    };

    it('times commands and pipelines sent inside a step, counting a pipeline once', async () => {
      const client = instrumentRedisClient(fakeClient());
      const step = createStepObservation('op_r', 0);

      await step.timer.time('loadAgentState', async () => {
        await client.sendCommand({ args: ['key'], promise: Promise.resolve('value!') });
        // A pipeline's own commands carry a stream and are not counted again.
        await client.sendCommand({ args: ['k'], promise: Promise.resolve('x') }, {});
        await client.pipeline().exec();
      });
      step.finish();
      const [line] = loggedLines(info);

      expect(line.ioByPhase.loadAgentState.redis[0]).toBe(2);
      expect(line.io.redis.bytes).toBe('key'.length + 'value!'.length + 'OK'.length + 4);
    });

    it('wraps a client once and leaves commands outside a step untouched', async () => {
      const client = fakeClient();
      const original = client.sendCommand;
      expect(instrumentRedisClient(instrumentRedisClient(client))).toBe(client);
      await client.sendCommand({ promise: Promise.resolve('v') } as any);
      expect(original).toHaveBeenCalledTimes(1);
      expect(info).not.toHaveBeenCalled();
    });

    it('passes a rejected command through', async () => {
      const client = instrumentRedisClient(fakeClient());
      const step = createStepObservation('op_rx', 0);
      await step.timer.time('saveAndPublish', async () => {
        await expect(
          client.sendCommand({ promise: Promise.reject(new Error('down')) }),
        ).rejects.toThrow('down');
      });
      step.finish();
      expect(loggedLines(info)[0].io.redis.n).toBe(1);
    });
  });
});
