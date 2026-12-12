import {
  EXTERNAL_AGENT_TYPES,
  isServerDefaultHeterogeneousReportedModel,
  LOCAL_HETEROGENEOUS_AGENT_TYPES,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
  SERVER_DEFAULT_HETEROGENEOUS_PROVIDER,
  type ServerDefaultRelayUsage,
  unwrapServerDefaultHeterogeneousModel,
} from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import dayjs, { type Dayjs } from 'dayjs';

import { type MessageMetadata, type ModelUsage } from '@/types/message';
import {
  type AgentUsageBilling,
  type AgentUsageBucket,
  type AgentUsageGranularity,
  type AgentUsageModelRow,
  type AgentUsageSourceStats,
  type AgentUsageStats,
} from '@/types/usage/usageRecord';

import { computeMessageCostSplit, reconcileRunCost } from './cost';

interface UsageRow {
  createdAt: Date;
  id?: string;
  metadata: unknown;
  model: string | null;
  provider: string | null;
  usage: ModelUsage | null;
}

interface AggregateAgentUsageParams {
  endAt: string;
  granularity: AgentUsageGranularity;
  /** The agent's current driver; only decides rows that carry no provider. */
  heterogeneous: boolean;
  operations: { id: string; metadata: Record<string, unknown> | null }[];
  /**
   * Server-default runs of this agent created in range that carry a recorded relay
   * charge. Runs whose messages lack an `operationId` (older persistence) only show
   * up here; their charge and calls are added, their tokens are not, because those
   * messages are already counted as rows.
   */
  relayOperations?: {
    createdAt: Date;
    id: string;
    metadata: Record<string, unknown> | null;
    model: string | null;
    provider: string | null;
  }[];
  rows: UsageRow[];
  /** All assistant rows of the relevant runs, in chronological order. */
  runRows: UsageRow[];
  startAt: string;
}

const emptyBucket = (start: Dayjs): AgentUsageBucket => ({
  cachedInputCost: 0,
  cachedInputTokens: 0,
  cacheWriteCost: 0,
  cacheWriteTokens: 0,
  date: start.valueOf(),
  inputCost: 0,
  inputTokens: 0,
  label: start.format('M/D'),
  outputCost: 0,
  outputTokens: 0,
  totalCost: 0,
});

const cliProviders = new Set<string>([
  ...LOCAL_HETEROGENEOUS_AGENT_TYPES,
  ...LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type),
  ...EXTERNAL_AGENT_TYPES,
]);

type ClassifiedRow = Pick<UsageRow, 'metadata' | 'model' | 'provider'>;
type ClassifiedOperation = { metadata: Record<string, unknown> | null } | undefined;

const isRelayOperation = (operation: ClassifiedOperation) => {
  const flag = operation?.metadata?.serverDefaultHeterogeneous;
  return flag === true || flag === 'true';
};

/**
 * Rows that may come from a heterogeneous run. `lobehub` rows are only candidates:
 * native calls to LobeHub's own provider store it too, so their operation decides.
 */
export const mayBeHeterogeneousUsageRow = (row: ClassifiedRow, heterogeneousAgent: boolean) =>
  row.provider
    ? cliProviders.has(row.provider) ||
      row.provider === SERVER_DEFAULT_HETEROGENEOUS_PROVIDER ||
      isServerDefaultHeterogeneousReportedModel(row.model ?? undefined)
    : heterogeneousAgent;

/**
 * Whether a message came from a heterogeneous run. Decided per row and its
 * operation, not from the agent's current driver, so switching drivers does not
 * move past usage between platform charges and subscription estimates.
 */
export const isHeterogeneousUsageRow = (
  row: ClassifiedRow,
  heterogeneousAgent: boolean,
  operation?: ClassifiedOperation,
) => {
  if (isRelayOperation(operation)) return true;
  if (!row.provider) return heterogeneousAgent;
  if (cliProviders.has(row.provider)) return true;
  if (isServerDefaultHeterogeneousReportedModel(row.model ?? undefined)) return true;
  // A `lobehub` row is a relay run only with relay provenance: a CLI session id.
  return (
    row.provider === SERVER_DEFAULT_HETEROGENEOUS_PROVIDER &&
    !!(row.metadata as MessageMetadata | null)?.heteroSessionId
  );
};

const legacyBucketKeys = [
  'cachedInputCost',
  'cachedInputTokens',
  'cacheWriteCost',
  'cacheWriteTokens',
  'inputCost',
  'inputTokens',
  'outputCost',
  'outputTokens',
  'totalCost',
] as const;

const relayCost = (usage: unknown): ServerDefaultRelayUsage['costUsd'] | undefined => {
  if (!isRecord(usage) || typeof usage.costUsd !== 'number' || !Number.isFinite(usage.costUsd))
    return undefined;

  return usage.costUsd;
};

export const aggregateAgentUsage = ({
  endAt,
  granularity,
  heterogeneous,
  operations,
  relayOperations = [],
  rows,
  runRows,
  startAt,
}: AggregateAgentUsageParams): AgentUsageStats => {
  const operationsById = new Map(operations.map((operation) => [operation.id, operation]));
  const getRecord = (row: UsageRow) => {
    const metadata = row.metadata as MessageMetadata | null;
    const operationId = metadata?.operationId;
    const operation = operationId ? operationsById.get(operationId) : undefined;
    const heteroRow = isHeterogeneousUsageRow(row, heterogeneous, operation);
    const billing: AgentUsageBilling =
      !heteroRow ||
      isRelayOperation(operation) ||
      (!operation &&
        (row.provider === SERVER_DEFAULT_HETEROGENEOUS_PROVIDER ||
          isServerDefaultHeterogeneousReportedModel(row.model ?? undefined)))
        ? 'system'
        : 'subscription';
    const usage = row.usage ?? metadata?.usage;
    const storedCost = heteroRow && billing === 'system' ? 0 : (usage?.cost ?? metadata?.cost);
    const split = computeMessageCostSplit(usage, row.provider, row.model, storedCost);

    const legacyCost = isRecord(row.metadata) ? row.metadata.heteroRunCostUsd : undefined;
    const reported =
      typeof legacyCost === 'number' && Number.isFinite(legacyCost) && legacyCost > 0
        ? legacyCost
        : undefined;
    return { billing, heteroRow, operation, operationId, reported, split };
  };

  const systemRuns = new Map<string, { firstRow: UsageRow; totalTokens: number }>();
  const subscriptionRuns = new Map<string, { reported?: number; totalCost: number }>();
  // Use full-run denominators so filtering by date cannot charge a run twice.
  for (const row of runRows) {
    const { billing, heteroRow, operationId, reported, split } = getRecord(row);
    if (!heteroRow || !operationId) continue;
    if (billing === 'system') {
      const run = systemRuns.get(operationId) ?? { firstRow: row, totalTokens: 0 };
      run.totalTokens += split.totalTokens;
      systemRuns.set(operationId, run);
    } else {
      const run = subscriptionRuns.get(operationId) ?? { totalCost: 0 };
      run.totalCost += split.totalCost;
      if (reported !== undefined) run.reported = reported;
      subscriptionRuns.set(operationId, run);
    }
  }

  const sources: AgentUsageStats['sources'] = {};
  const buckets = new Map<AgentUsageBilling, Map<number, AgentUsageBucket>>();
  const models = new Map<string, AgentUsageModelRow>();
  const summary = {
    cacheHitRate: 0,
    cacheReadTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalRequests: 0,
    totalTokens: 0,
  };
  let cacheMissTokens = 0;

  for (const row of rows) {
    const record = getRecord(row);
    const { billing, heteroRow, operation, operationId, reported } = record;
    let { split } = record;
    if (heteroRow && billing === 'system') {
      const cost = relayCost(operation?.metadata?.serverDefaultRelayUsage);
      const run = operationId ? systemRuns.get(operationId) : undefined;
      let allocatedCost = 0;
      if (cost !== undefined && run) {
        if (run.totalTokens > 0) {
          allocatedCost = (cost * split.totalTokens) / run.totalTokens;
        } else if (run.firstRow === row || (row.id !== undefined && run.firstRow.id === row.id)) {
          allocatedCost = cost;
        }
      }
      split = {
        ...reconcileRunCost(split, allocatedCost),
        cacheSavings: 0,
        priced: cost !== undefined,
      };
    } else if (billing === 'subscription') {
      const run = operationId ? subscriptionRuns.get(operationId) : undefined;
      if (run?.reported) {
        const cost =
          run.totalCost > 0 ? (split.totalCost * run.reported) / run.totalCost : (reported ?? 0);
        split = reconcileRunCost(split, cost);
      }
    }

    const unpriced = !split.priced && split.totalTokens > 0;
    const source: AgentUsageSourceStats = (sources[billing] ??= {
      buckets: [],
      cacheSavings: 0,
      totalCost: 0,
      totalRequests: 0,
      totalTokens: 0,
      unpricedRequests: 0,
    });
    source.totalCost += split.totalCost;
    source.cacheSavings += split.cacheSavings;
    source.totalRequests += 1;
    source.totalTokens += split.totalTokens;
    if (unpriced) source.unpricedRequests += 1;

    const start = dayjs(row.createdAt).startOf(granularity);
    const date = start.valueOf();
    const sourceBuckets = buckets.get(billing) ?? new Map<number, AgentUsageBucket>();
    const bucket = sourceBuckets.get(date) ?? emptyBucket(start);
    bucket.inputCost += split.inputCost;
    bucket.cachedInputCost += split.cachedInputCost;
    bucket.outputCost += split.outputCost;
    bucket.cacheWriteCost += split.cacheWriteCost;
    bucket.totalCost += split.totalCost;
    bucket.inputTokens += split.cacheMissTokens;
    bucket.cachedInputTokens += split.cacheReadTokens;
    bucket.outputTokens += split.outputTokens;
    bucket.cacheWriteTokens += split.cacheWriteTokens;
    sourceBuckets.set(date, bucket);
    buckets.set(billing, sourceBuckets);

    const model = row.model || 'unknown';
    const provider = row.provider || 'unknown';
    const modelKey = `${billing}/${provider}/${model}`;
    const modelRow = models.get(modelKey) ?? {
      billing,
      cost: 0,
      id: modelKey,
      model,
      provider,
      requests: 0,
      totalTokens: 0,
    };
    modelRow.cost += split.totalCost;
    if (unpriced) modelRow.unpriced = true;
    modelRow.totalTokens += split.totalTokens;
    modelRow.requests += 1;
    models.set(modelKey, modelRow);

    summary.cacheReadTokens += split.cacheReadTokens;
    summary.inputTokens += split.inputTokens;
    summary.outputTokens += split.outputTokens;
    summary.totalTokens += split.totalTokens;
    summary.totalRequests += 1;
    cacheMissTokens += split.cacheMissTokens;
  }

  const attributed = new Set(
    rows.flatMap((row) => {
      const operationId = (row.metadata as MessageMetadata | null)?.operationId;
      return operationId ? [operationId] : [];
    }),
  );
  for (const operation of relayOperations) {
    if (attributed.has(operation.id)) continue;
    const relay = operation.metadata?.serverDefaultRelayUsage;
    const cost = relayCost(relay);
    if (cost === undefined) continue;
    const calls = isRecord(relay) && typeof relay.calls === 'number' ? relay.calls : 0;
    const source: AgentUsageSourceStats = (sources.system ??= {
      buckets: [],
      cacheSavings: 0,
      totalCost: 0,
      totalRequests: 0,
      totalTokens: 0,
      unpricedRequests: 0,
    });
    source.totalCost += cost;
    source.totalRequests += calls;

    const start = dayjs(operation.createdAt).startOf(granularity);
    const sourceBuckets = buckets.get('system') ?? new Map<number, AgentUsageBucket>();
    const bucket = sourceBuckets.get(start.valueOf()) ?? emptyBucket(start);
    bucket.inputCost += cost;
    bucket.totalCost += cost;
    sourceBuckets.set(start.valueOf(), bucket);
    buckets.set('system', sourceBuckets);

    const model = unwrapServerDefaultHeterogeneousModel(operation.model ?? undefined) ?? 'unknown';
    const provider = operation.provider || 'unknown';
    const modelKey = `system/${provider}/${model}`;
    const modelRow = models.get(modelKey) ?? {
      billing: 'system' as const,
      cost: 0,
      id: modelKey,
      model,
      provider,
      requests: 0,
      totalTokens: 0,
    };
    modelRow.cost += cost;
    modelRow.requests += calls;
    models.set(modelKey, modelRow);
  }

  const cacheBase = summary.cacheReadTokens + cacheMissTokens;
  summary.cacheHitRate = cacheBase > 0 ? summary.cacheReadTokens / cacheBase : 0;

  const end = dayjs(endAt);
  const combinedBuckets: AgentUsageBucket[] = [];
  for (
    let cursor = dayjs(startAt).startOf(granularity);
    cursor.isBefore(end) || cursor.isSame(end, granularity);
    cursor = cursor.add(1, granularity)
  ) {
    const combined = emptyBucket(cursor);
    for (const [billing, sourceBuckets] of buckets) {
      const bucket = sourceBuckets.get(cursor.valueOf()) ?? emptyBucket(cursor);
      sources[billing]!.buckets.push(bucket);
      for (const key of legacyBucketKeys) combined[key] += bucket[key];
    }
    combinedBuckets.push(combined);
  }

  const allSources = Object.values(sources);
  return {
    buckets: combinedBuckets,
    byModel: [...models.values()].sort((a, b) => b.totalTokens - a.totalTokens),
    sources,
    summary: {
      ...summary,
      cacheSavings: allSources.reduce((sum, source) => sum + source.cacheSavings, 0),
      totalCost: allSources.reduce((sum, source) => sum + source.totalCost, 0),
    },
  };
};
