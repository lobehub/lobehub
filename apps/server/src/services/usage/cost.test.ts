import { LOBE_DEFAULT_MODEL_LIST } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { type ModelUsage } from '@/types/message';

import { computeMessageCostSplit } from './cost';

// Pick any builtin model that has cache-read pricing so the savings math is exercised.
const priced = LOBE_DEFAULT_MODEL_LIST.find(
  (m) =>
    m.pricing?.units?.some((u: any) => u.name === 'textInput') &&
    m.pricing?.units?.some((u: any) => u.name === 'textInput_cacheRead'),
)!;

describe('computeMessageCostSplit', () => {
  it('splits a stored Modellix Latest charge without pricing the same ID for other providers', () => {
    const usage = { totalInputTokens: 2000, inputCachedTokens: 1000, totalOutputTokens: 1000 };
    const id = '~openai/gpt-sol-latest';
    const split = computeMessageCostSplit(usage, 'modellix', id, 0.0242);
    expect(split.totalCost).toBeCloseTo(0.0242);
    expect(split.inputCost).toBeCloseTo(0.004, 8);
    expect(split.cachedInputCost).toBeCloseTo(0.0002, 8);
    expect(split.outputCost).toBeCloseTo(0.02, 8);
    expect(computeMessageCostSplit(usage, 'other', id, 0.0242).outputCost).toBe(0);
    expect(computeMessageCostSplit(usage, 'other', `modellix/${id}`, 0.0242).outputCost).toBe(0);
  });

  it('attributes the whole billed cost to input when pricing is unknown', () => {
    const usage: ModelUsage = { totalInputTokens: 100, totalOutputTokens: 50, totalTokens: 150 };
    const split = computeMessageCostSplit(usage, 'no-such-provider', 'no-such-model', 0.42);

    expect(split.totalCost).toBe(0.42);
    expect(split.inputCost).toBe(0.42);
    expect(split.cachedInputCost).toBe(0);
    expect(split.outputCost).toBe(0);
    expect(split.cacheWriteCost).toBe(0);
    expect(split.cacheSavings).toBe(0);
  });

  it('reconciles the cost split to the authoritative billed cost', () => {
    const usage: ModelUsage = {
      cost: 1.5,
      inputCacheMissTokens: 1000,
      inputCachedTokens: 4000,
      inputWriteCacheTokens: 500,
      totalInputTokens: 5000,
      totalOutputTokens: 800,
      totalTokens: 5800,
    };
    const split = computeMessageCostSplit(usage, priced.providerId, priced.id, 1.5);

    expect(split.totalCost).toBeCloseTo(1.5, 6);
    // input + cached input + output + cache-write must sum back to the billed total
    expect(
      split.inputCost + split.cachedInputCost + split.outputCost + split.cacheWriteCost,
    ).toBeCloseTo(1.5, 6);
    expect(split.inputCost).toBeGreaterThan(0);
    expect(split.cachedInputCost).toBeGreaterThan(0);
    expect(split.outputCost).toBeGreaterThan(0);
  });

  it('reports positive cache savings when tokens were read from cache', () => {
    const usage: ModelUsage = {
      inputCachedTokens: 1_000_000,
      inputCacheMissTokens: 0,
      totalInputTokens: 1_000_000,
      totalOutputTokens: 0,
    };
    const split = computeMessageCostSplit(usage, priced.providerId, priced.id, 0);

    // savings = cachedTokens × (inputRate − cachedRate) / 1e6, strictly positive
    expect(split.cacheSavings).toBeGreaterThan(0);
    expect(split.cacheReadTokens).toBe(1_000_000);
  });

  it('passes through token components', () => {
    const usage: ModelUsage = {
      inputWriteCacheTokens: 300,
      totalInputTokens: 1200,
      totalOutputTokens: 400,
      totalTokens: 1600,
    };
    const split = computeMessageCostSplit(usage, priced.providerId, priced.id, 0);

    expect(split.inputTokens).toBe(1200);
    expect(split.outputTokens).toBe(400);
    expect(split.cacheWriteTokens).toBe(300);
    expect(split.totalTokens).toBe(1600);
  });
});

describe('heterogeneous model pricing', () => {
  it.each([
    ['codex', 'gpt-6.1-sol', 2],
    ['unknown-provider', 'gpt-6.1-sol', 2],
    ['antigravity', 'gemini-4-neon-high', 3],
    ['claude-code', 'claude-opus-5-5', 4],
    ['opencode', 'google/gemini-4-neon-high', 3],
  ])('prices %s / %s at the vendor rate', (provider, model, expectedCost) => {
    const split = computeMessageCostSplit({ totalInputTokens: 1_000_000 }, provider, model);

    expect(split.priced).toBe(true);
    expect(split.totalCost).toBe(expectedCost);
  });
});
