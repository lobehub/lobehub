import { stripVTControlCharacters } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { StepSnapshot } from '../types';
import { renderSnapshot } from './index';

function step(usage?: Record<string, unknown>, loop: StepSnapshot['loop'] = {}): StepSnapshot {
  return {
    startedAt: 0,
    completedAt: 1,
    executionTimeMs: 1,
    stepIndex: 0,
    stepType: 'call_llm',
    totalCost: 0,
    totalTokens: 0,
    inputTokens: 0,
    events: usage ? [{ type: 'llm_result', result: { usage } }] : [],
    loop,
  };
}
function render(steps: StepSnapshot[]) {
  return stripVTControlCharacters(
    renderSnapshot({
      traceId: 'op',
      operationId: 'op',
      startedAt: 0,
      totalSteps: steps.length,
      totalCost: 0,
      totalTokens: 0,
      steps,
    }),
  );
}

describe('cache totals of the previous engine', () => {
  const legacy = (usage?: Record<string, unknown>, more?: Partial<StepSnapshot>) => ({
    ...step(usage),
    inputTokens: 100,
    loop: undefined,
    outputTokens: 0,
    ...more,
  });

  it('counts text input and the reported misses, without coverage or writes', () => {
    const text = render([
      legacy({
        inputCachedTokens: 30,
        inputCacheMissTokens: 5,
        inputTextTokens: 40,
        inputWriteCacheTokens: 3,
        totalInputTokens: 90,
      }),
      legacy({ totalInputTokens: 60 }),
      legacy(undefined, { inputTokens: 0 }),
    ]);
    const lines = text.split('\n');
    expect(lines.find((line) => line.includes('LLM'))).toMatch(
      /LLM {5}in:100 tokens {2}cache:75% hit:30 miss:5$/,
    );
    expect(lines.at(-1)).toMatch(/cache:30% hit:30 miss:70$/);
    expect(text.match(/LLM/g)).toHaveLength(2);
  });
});

describe('cache reporting coverage', () => {
  it('weights cache reads by complete reported input, including explicit zero', () => {
    const text = render([
      step({
        totalInputTokens: 90,
        inputTextTokens: 40,
        inputCachedTokens: 75,
        inputWriteCacheTokens: 3,
      }),
      step(undefined, {
        usage: { source: 'provider', input_tokens: 10, cache_read: 0, cache_write: 0 },
      }),
      step({ totalInputTokens: 900, inputTextTokens: 50 }),
      step(undefined, { usage: { source: 'estimated', input_tokens: 30, cache_read: 5 } }),
      step({ inputCachedTokens: 4, totalInputTokens: 3 }),
      step(undefined, { disposition: 'not_sent' }),
      step(undefined, { disposition: 'rejected' }),
      { ...step(), stepType: 'call_tool' },
    ]);
    const total = text.split('\n').at(-1)!;
    expect(total).toContain('cache:75%');
    expect(total).toContain('cache reports 2/5');
    expect(total).toContain('write:3 (2/5)');
    expect(total).toContain('miss:25');
    expect(text).toContain('cache:0%');
  });
  it('has no hit ratio for missing or zero denominators', () => {
    const text = render([
      step({ totalInputTokens: 0, inputCachedTokens: 0 }),
      step({ totalInputTokens: 700 }),
      step({ inputWriteCacheTokens: 12 }),
    ]);
    expect(text).toContain('cache reports 1/3');
    expect(text).toContain('write:12 (1/3)');
    expect(text).not.toContain('cache:');
    expect(text).not.toContain('miss:');
  });
});
