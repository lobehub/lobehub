import { describe, expect, it } from 'vitest';

import { aggregateAgentUsage } from './agentUsage';

const range = { endAt: '2026-12-03', granularity: 'day', startAt: '2026-12-01' } as const;

const opus = {
  createdAt: new Date('2026-12-02T12:00:00'),
  metadata: { operationId: 'subscription-run' },
  model: 'claude-opus-5-5',
  provider: 'claude-code',
  usage: {
    inputCachedTokens: 500,
    totalInputTokens: 1000,
    totalOutputTokens: 100,
    totalTokens: 1100,
  },
};
const relay = {
  ...opus,
  id: 'relay-1',
  metadata: { heteroRunCostUsd: 0.14, operationId: 'relayed-run' },
};
const relayOperation = {
  id: 'relayed-run',
  metadata: {
    serverDefaultHeterogeneous: true,
    serverDefaultRelayUsage: {
      calls: 2,
      costUsd: 0.028,
      inputTokens: 2000,
      outputTokens: 200,
      totalTokens: 2200,
    },
  },
};

describe('aggregateAgentUsage', () => {
  it('keeps subscription estimates separate from recorded relay charges', () => {
    const rows = [opus, relay, { ...relay, id: 'relay-2' }];
    const stats = aggregateAgentUsage({
      ...range,
      heterogeneous: true,
      operations: [relayOperation],
      rows,
      runRows: rows,
    });

    expect(stats.summary).toMatchObject({
      cacheHitRate: 0.5,
      cacheReadTokens: 1500,
      inputTokens: 3000,
      outputTokens: 300,
      totalRequests: 3,
      totalTokens: 3300,
    });
    expect(stats.sources.subscription?.totalCost).toBeCloseTo(0.0041);
    expect(stats.sources.subscription?.cacheSavings).toBeCloseTo(0.0019);
    expect(stats.sources.system).toMatchObject({
      cacheSavings: 0,
      totalCost: 0.028,
      totalRequests: 2,
      totalTokens: 2200,
      unpricedRequests: 0,
    });
    for (const source of Object.values(stats.sources)) {
      expect(source.buckets.map((bucket) => bucket.label)).toEqual(['12/1', '12/2', '12/3']);
      const { inputCost, cachedInputCost, outputCost, cacheWriteCost, totalCost } =
        source.buckets[1];
      expect(totalCost).toBeCloseTo(source.totalCost, 8);
      expect(inputCost + cachedInputCost + outputCost + cacheWriteCost).toBeCloseTo(totalCost, 8);
      expect(outputCost).toBeGreaterThan(0);
    }
    expect(stats.byModel).toMatchObject([
      { billing: 'system', id: 'system/claude-code/claude-opus-5-5', requests: 2 },
      { billing: 'subscription', id: 'subscription/claude-code/claude-opus-5-5', requests: 1 },
    ]);
  });

  it('keeps the combined totals older desktop renderers read', () => {
    const rows = [opus, relay, { ...relay, id: 'relay-2' }];
    const stats = aggregateAgentUsage({
      ...range,
      heterogeneous: true,
      operations: [relayOperation],
      rows,
      runRows: rows,
    });
    const { subscription, system } = stats.sources;

    expect(stats.summary.totalCost).toBeCloseTo(subscription!.totalCost + system!.totalCost, 8);
    expect(stats.summary.cacheSavings).toBeCloseTo(subscription!.cacheSavings, 8);
    expect(stats.buckets.map((bucket) => bucket.label)).toEqual(['12/1', '12/2', '12/3']);
    expect(stats.buckets[1].totalCost).toBeCloseTo(stats.summary.totalCost, 8);
    expect(stats.buckets[1].outputTokens).toBe(300);
  });

  describe('after switching drivers', () => {
    const native = {
      createdAt: new Date('2026-12-01T12:00:00'),
      metadata: { operationId: 'native-run' },
      model: 'claude-opus-5-5',
      provider: 'anthropic',
      usage: { cost: 0.05, totalInputTokens: 1000, totalOutputTokens: 100, totalTokens: 1100 },
    };

    it('keeps native usage as a platform charge on an agent now driven by a CLI', () => {
      const stats = aggregateAgentUsage({
        ...range,
        heterogeneous: true,
        operations: [],
        rows: [native, opus],
        runRows: [opus],
      });

      expect(stats.sources.system?.totalCost).toBeCloseTo(0.05);
      expect(stats.sources.system?.totalRequests).toBe(1);
      expect(stats.sources.subscription?.totalRequests).toBe(1);
    });

    it('keeps CLI usage and relay charges on an agent switched back to native', () => {
      const rows = [native, opus, relay];
      const stats = aggregateAgentUsage({
        ...range,
        heterogeneous: false,
        operations: [relayOperation],
        rows,
        runRows: [opus, relay],
      });

      expect(stats.sources.subscription?.totalRequests).toBe(1);
      expect(stats.sources.subscription?.totalCost).toBeCloseTo(0.0041);
      expect(stats.sources.system?.totalCost).toBeCloseTo(0.05 + 0.028);
      expect(stats.sources.system?.totalRequests).toBe(2);
    });
  });

  describe('calls to the LobeHub provider', () => {
    const lobehubCall = {
      createdAt: new Date('2026-12-02T12:00:00'),
      metadata: { operationId: 'native-run' },
      model: 'fixture-model',
      provider: 'lobehub',
      usage: { cost: 0.05, totalInputTokens: 1000, totalOutputTokens: 100, totalTokens: 1100 },
    };

    it.each([
      ['with its operation', [{ id: 'native-run', metadata: {} }]],
      ['without its operation', []],
    ])('keeps a native call %s as its recorded platform charge', (_name, operations) => {
      const stats = aggregateAgentUsage({
        ...range,
        heterogeneous: true,
        operations,
        rows: [lobehubCall],
        runRows: [],
      });

      expect(stats.sources.subscription).toBeUndefined();
      expect(stats.sources.system?.totalCost).toBeCloseTo(0.05);
    });

    it('treats a lobehub row with a CLI session as a relay run', () => {
      const relayed = {
        ...lobehubCall,
        metadata: { heteroSessionId: 'session-1', operationId: 'relayed-run' },
      };
      const stats = aggregateAgentUsage({
        ...range,
        heterogeneous: true,
        operations: [],
        rows: [relayed],
        runRows: [relayed],
      });

      expect(stats.sources.subscription).toBeUndefined();
      expect(stats.sources.system).toMatchObject({ totalCost: 0, unpricedRequests: 1 });
    });
  });

  it('counts a recorded relay charge whose run left no attributed messages', () => {
    const stats = aggregateAgentUsage({
      ...range,
      heterogeneous: true,
      operations: [],
      relayOperations: [
        {
          ...relayOperation,
          createdAt: new Date('2026-12-02T08:00:00'),
          model: 'lobehub/fixture-model',
          provider: 'claude-code',
        },
        // Already attributed through its messages: must not be counted twice.
        {
          ...relayOperation,
          createdAt: new Date('2026-12-02T09:00:00'),
          id: 'subscription-run',
          model: 'x',
          provider: 'y',
        },
      ],
      rows: [opus],
      runRows: [opus],
    });

    expect(stats.sources.system).toMatchObject({
      totalCost: 0.028,
      totalRequests: 2,
      totalTokens: 0,
      unpricedRequests: 0,
    });
    expect(stats.sources.system?.buckets[1].totalCost).toBeCloseTo(0.028, 10);
    expect(stats.byModel).toContainEqual(
      expect.objectContaining({
        billing: 'system',
        cost: 0.028,
        model: 'fixture-model',
        requests: 2,
      }),
    );
    expect(stats.summary.totalTokens).toBe(1100);
  });

  it('allocates a relay charge using the token count of the full run', () => {
    const outsideRange = {
      ...relay,
      createdAt: new Date('2026-11-30T12:00:00'),
      id: 'earlier',
      usage: { totalTokens: 3300 },
    };
    const stats = aggregateAgentUsage({
      ...range,
      heterogeneous: true,
      operations: [relayOperation],
      rows: [relay],
      runRows: [outsideRange, relay],
    });

    expect(stats.sources.system?.totalCost).toBeCloseTo(0.007, 10);
    expect(stats.sources.system?.totalTokens).toBe(1100);
  });

  it('puts a tokenless relay charge on the first message even when timestamps tie', () => {
    const first = { ...relay, usage: null };
    const second = { ...first, id: 'relay-2' };
    const runRows = [first, second];
    const getCost = (row: typeof first) =>
      aggregateAgentUsage({
        ...range,
        heterogeneous: true,
        operations: [relayOperation],
        rows: [{ ...row }],
        runRows,
      }).sources.system?.totalCost;

    expect(getCost(first)).toBe(0.028);
    expect(getCost(second)).toBe(0);
  });

  it('marks relay rows with no recorded charge as unpriced despite CLI or stored estimates', () => {
    const rows = [
      { ...relay, usage: { ...relay.usage, cost: 0.1 } },
      { ...relay, model: 'lobehub/fixture-model', metadata: { operationId: 'missing-operation' } },
      { ...relay, metadata: { heteroSessionId: 'session-1' }, provider: 'lobehub' },
    ];
    const stats = aggregateAgentUsage({
      ...range,
      heterogeneous: true,
      operations: [{ id: 'relayed-run', metadata: { serverDefaultHeterogeneous: 'true' } }],
      rows,
      runRows: rows,
    });

    expect(stats.sources.subscription).toBeUndefined();
    expect(stats.sources.system).toMatchObject({
      cacheSavings: 0,
      totalCost: 0,
      totalRequests: 3,
      unpricedRequests: 3,
    });
    expect(stats.byModel).toMatchObject([
      { cost: 0, unpriced: true },
      { cost: 0, unpriced: true },
      { cost: 0, unpriced: true },
    ]);
  });

  it('keeps the stored charge and model-bank cache savings for a LobeHub agent', () => {
    const rows = [
      { ...opus, metadata: null, provider: 'anthropic', usage: { ...opus.usage, cost: 0.012 } },
    ];
    const stats = aggregateAgentUsage({
      ...range,
      endAt: '2026-12-12',
      granularity: 'week',
      heterogeneous: false,
      operations: [],
      rows,
      runRows: [],
    });

    expect(stats.sources.subscription).toBeUndefined();
    expect(stats.sources.system).toMatchObject({
      totalCost: 0.012,
      totalRequests: 1,
      totalTokens: 1100,
      unpricedRequests: 0,
    });
    expect(stats.sources.system?.cacheSavings).toBeCloseTo(0.0019);
    expect(stats.sources.system?.buckets.map((bucket) => bucket.totalCost)).toEqual([0.012, 0]);
    expect(stats.byModel[0]).toMatchObject({ billing: 'system', cost: 0.012 });
  });
});
