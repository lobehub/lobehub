import type { ModelCardFacts } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { STEP_INVOCATION_MAX_DURATION_MS } from '@/server/router-hono/agent/invocationBudget';

import {
  HIGH_EFFORT_STEP_MAX_OUTPUT_TOKENS,
  resolveStepMaxTokens,
  STEP_MAX_OUTPUT_TOKENS,
} from './stepOutputCap';

const card = (overrides: Partial<ModelCardFacts> = {}): ModelCardFacts => ({
  contextWindowTokens: 1_000_000,
  id: 'claude-fable-5-2',
  maxOutput: 128_000,
  providerId: 'anthropic',
  ...overrides,
});

const resolve = (
  reasoningEffort: string | undefined,
  overrides: Partial<Parameters<typeof resolveStepMaxTokens>[0]> = {},
) =>
  resolveStepMaxTokens({
    cards: [card()],
    model: 'claude-fable-5-2',
    provider: 'anthropic',
    reasoningEffort,
    ...overrides,
  });

describe('resolveStepMaxTokens', () => {
  it.each(['high', 'xhigh', 'max'])('raises the cap at %s effort', (effort) => {
    expect(resolve(effort)).toBe(HIGH_EFFORT_STEP_MAX_OUTPUT_TOKENS);
  });

  it.each([undefined, 'none', 'minimal', 'low', 'medium'])(
    'keeps the default cap at %s effort',
    (effort) => {
      expect(resolve(effort)).toBe(STEP_MAX_OUTPUT_TOKENS);
    },
  );

  it('sends nothing when the model window is already below the raised cap', () => {
    expect(resolve('max', { cards: [card({ maxOutput: 80_000 })] })).toBeUndefined();
    expect(resolve('low', { cards: [card({ maxOutput: 80_000 })] })).toBe(STEP_MAX_OUTPUT_TOKENS);
  });

  it.each([256_000, undefined])(
    'keeps the default cap when a %s context window has no room for the raised one',
    (contextWindowTokens) => {
      expect(resolve('max', { cards: [card({ contextWindowTokens })] })).toBe(
        STEP_MAX_OUTPUT_TOKENS,
      );
    },
  );

  it('reads the context window from the canonical card when the provider card omits it', () => {
    const cards = [
      card({ contextWindowTokens: undefined, maxOutput: undefined, providerId: 'lobehub' }),
      card(),
    ];

    expect(resolve('max', { cards, provider: 'lobehub' })).toBe(HIGH_EFFORT_STEP_MAX_OUTPUT_TOKENS);
  });

  it('never overrides the limit the user configured', () => {
    expect(resolve('max', { requested: 8000 })).toBeUndefined();
  });

  it('lets a capped step finish even when it starts at the latest inline start', () => {
    // Latest inline step start (450s) and the wrap-up margin before the kill (60s).
    const availableSeconds = STEP_INVOCATION_MAX_DURATION_MS / 1000 - 450 - 60;

    expect(HIGH_EFFORT_STEP_MAX_OUTPUT_TOKENS / availableSeconds).toBeLessThan(75);
  });
});
