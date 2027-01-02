/**
 * The Go engine reports the same events under the same names (`go/internal/agentruntime/metrics`). Both read these
 * two files, so neither side can change what a shared series means alone.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Registry } from '@prometheus-io/client';
import { describe, expect, it } from 'vitest';

import { runInAgentDelivery } from '../../../utils/agentLoopObservation';
import {
  noteLlmRetry,
  recordStepToolUsage,
  startLlmCallObservation,
} from '../../../utils/agentLoopObservation/llm';
import { createStepObservation } from '../../../utils/agentLoopObservation/step';
import { unitHash } from '../../../utils/agentLoopObservation/stepLog';
import { AGENT_LABEL_VALUES, installAgentLoopMetrics } from './agentLoop';

const read = (name: string) =>
  JSON.parse(
    readFileSync(
      path.resolve(__dirname, '../../../../../../go/internal/agentruntime/metrics', name),
      'utf8',
    ),
  );
const shared = read('shared.json') as {
  labels: Record<string, string[]>;
  metrics: Record<string, { buckets?: number[]; labels: string[]; type: string }>;
};
const stream = read('stream.json') as {
  absent: string[];
  events: Record<string, any>[];
  expected: Record<string, number>;
};

/** Samples by name and labels, without the label engine, which has to be `legacy`. */
const samples = async (registry: Registry) => {
  const found = new Map<string, number>();
  for (const line of (await registry.metrics()).split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const at = line.lastIndexOf(' ');
    const [name, labels = ''] = line.slice(0, at).split(/\{|\}/);
    const kept = labels
      .match(/\w+="[^"]*"/g)
      ?.filter((label) => label !== 'engine="legacy"')
      .sort();
    found.set(kept?.length ? `${name}{${kept.join(',')}}` : name, Number(line.slice(at + 1)));
  }
  return found;
};

describe('series that both engines have', () => {
  it('have the same types, labels and buckets', async () => {
    const registry = new Registry();
    const uninstall = installAgentLoopMetrics([registry]);
    try {
      for (const [name, wanted] of Object.entries(shared.metrics)) {
        const metric = registry.getSingleMetric(name) as any;
        expect(metric, name).toBeDefined();
        expect([...metric.labelNames].sort(), name).toEqual([...wanted.labels, 'engine'].sort());
        expect(metric.type, name).toBe(wanted.type);
        if (wanted.buckets)
          expect(metric.upperBounds ?? metric.buckets, name).toEqual(wanted.buckets);
      }
    } finally {
      uninstall();
    }
  });

  it.each(Object.entries(AGENT_LABEL_VALUES))('know the same values of %s', (label, values) => {
    // A provider or trigger that is new here belongs into shared.json as well.
    expect([...values].sort()).toEqual([...shared.labels[label]].sort());
  });

  it('report the same of the same events', async () => {
    const registry = new Registry();
    const uninstall = installAgentLoopMetrics([registry]);
    const observers = (globalThis as any)[Symbol.for('lobehub.agentLoopObservers')];
    try {
      for (const event of stream.events) {
        switch (event.kind) {
          case 'reply': {
            // The note a step takes, whose first-chunk and stream times are also its sub-phases.
            const note = {
              attempts: event.attempts,
              provider: event.provider,
              streamMs: event.complete ? event.tookMs : undefined,
              ttftMs: event.firstMs,
            };
            observers.step({
              exit: 'skipped',
              llm: [note],
              subMs: {
                ...(event.firstMs && { 'llm.ttft': event.firstMs }),
                ...(event.complete && { 'llm.stream': event.tookMs }),
              },
            });
            break;
          }
          case 'tools': {
            observers.step({ exit: 'skipped', subMs: { 'tool.a': event.tookMs } });
            break;
          }
          case 'wait': {
            observers.modelWait(event);
            break;
          }
          case 'step': {
            observers.step({ exit: 'executed' });
            break;
          }
          case 'stop': {
            observers.run(event);
            break;
          }
          default: {
            throw new Error(event.kind);
          }
        }
      }
      const found = await samples(registry);
      for (const [name, value] of Object.entries(stream.expected))
        expect(found.get(name), name).toBeCloseTo(value, 9);
      for (const name of stream.absent) expect(found.has(name), name).toBe(false);
    } finally {
      uninstall();
    }
  });

  it('count the attempts of a reply the step really made', async () => {
    const registry = new Registry();
    const uninstall = installAgentLoopMetrics([registry]);
    try {
      await runInAgentDelivery(async () => {
        const step = createStepObservation('op_retry', 0);
        await step.timer.time('runStep', () => {
          const call = startLlmCallObservation({ model: 'm', provider: 'openai' })!;
          noteLlmRetry();
          noteLlmRetry();
          call.firstChunk();
          call.result({});
          call.close();
          recordStepToolUsage(step, null, { byTool: [] });
        });
        step.finish();
        return new Response('{}');
      });
      const found = await samples(registry);
      expect(found.get('lobehub_agent_llm_retries_total{provider="openai"}')).toBe(2);
      expect(
        found.get('lobehub_agent_llm_calls_total{outcome="completed",provider="openai"}'),
      ).toBe(1);
    } finally {
      uninstall();
    }
  });
});

it('picks the same runs for the log as the Go engine', () => {
  const values = readFileSync(
    path.resolve(__dirname, '../../../../../../go/internal/observe/sample_test.go'),
    'utf8',
  ).matchAll(/^\t"((?:[^"\\]|\\.)*)":\s+([\d.e-]+),$/gm);
  const pairs = [...values];
  expect(pairs.length).toBeGreaterThanOrEqual(4);
  for (const [, id, value] of pairs)
    expect(unitHash(JSON.parse(`"${id}"`)), id).toBeCloseTo(Number(value), 12);
});
