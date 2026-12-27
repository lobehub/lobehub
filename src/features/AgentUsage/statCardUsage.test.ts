import { describe, expect, it } from 'vitest';

import type { AgentUsageSourceStats, AgentUsageStats } from '@/types/usage/usageRecord';

import { getStatCardUsage } from './statCardUsage';

const emptySummary: AgentUsageStats['summary'] = {
  cacheHitRate: 0,
  cacheReadTokens: 0,
  cacheSavings: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalCost: 0,
  totalRequests: 0,
  totalTokens: 0,
};

const source: AgentUsageSourceStats = {
  buckets: [],
  cacheSavings: 0,
  totalCost: 0,
  totalRequests: 1,
  totalTokens: 0,
  unpricedRequests: 0,
};

describe('getStatCardUsage', () => {
  it('puts distinct platform and subscription amounts in billing order', () => {
    const { costs } = getStatCardUsage(
      { ...emptySummary, totalTokens: 20 },
      {
        subscription: { ...source, totalCost: 0.72, unpricedRequests: 2 },
        system: { ...source, cacheSavings: 0.1, totalCost: 0.31 },
      },
      true,
    );

    expect(costs).toMatchObject([
      { billing: 'system', cacheSavings: 0.1, totalCost: 0.31 },
      { billing: 'subscription', totalCost: 0.72, unpricedRequests: 2 },
    ]);
  });

  it('keeps the charge for a relay run without attributed messages', () => {
    const result = getStatCardUsage(emptySummary, { system: { ...source, totalCost: 0.02 } }, true);

    expect(result).toMatchObject({
      costs: [{ costNotReported: false, totalCost: 0.02 }],
      tokensNotReported: true,
    });
  });

  it('flags missing tokens and cost on a run with no usage report', () => {
    const result = getStatCardUsage(
      { ...emptySummary, totalRequests: 1 },
      { subscription: source },
      true,
    );

    expect(result).toMatchObject({
      costs: [{ billing: 'subscription', costNotReported: true }],
      tokensNotReported: true,
    });
  });

  it('keeps a zero platform card before the first request', () => {
    expect(getStatCardUsage(emptySummary, {}, true)).toMatchObject({
      costs: [{ billing: 'system', costNotReported: false, totalCost: 0 }],
      tokensNotReported: false,
    });
  });
});
