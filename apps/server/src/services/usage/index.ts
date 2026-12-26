import dayjs from 'dayjs';
import debug from 'debug';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { agentOperations, agents, messages } from '@/database/schemas';
import { type LobeChatDatabase } from '@/database/type';
import { notCopiedTranscript } from '@/database/utils/copiedTranscript';
import { genRangeWhere, genWhere } from '@/database/utils/genWhere';
import { hasLiveParentTopic } from '@/database/utils/topicVisibility';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { type MessageMetadata } from '@/types/message';
import {
  type AgentUsageGranularity,
  type AgentUsageStats,
  type UsageLog,
  type UsageRecordItem,
} from '@/types/usage/usageRecord';
import { formatDate } from '@/utils/format';

import {
  aggregateAgentUsage,
  isHeterogeneousUsageRow,
  mayBeHeterogeneousUsageRow,
} from './agentUsage';

const log = debug('lobe-usage:service');

export class UsageRecordService {
  private userId: string;
  private workspaceId?: string;
  private db: LobeChatDatabase;
  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.db = db;
  }

  /** Operation rows visible under the same personal / workspace scope as {@link messageScope}. */
  private operationScope = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agentOperations);

  private messageScope = () =>
    genWhere([
      buildWorkspaceWhere(
        { userId: this.userId, workspaceId: this.workspaceId },
        {
          isDeleted: messages.isDeleted,
          userId: messages.userId,
          workspaceId: messages.workspaceId,
        },
      ),
      hasLiveParentTopic(messages.topicId),
    ]);

  /**
   * @description Find usage records by date range. Records do not carry the
   * message `metadata`, only the totals derived from it.
   * @param agentId Optional agent id to attribute usage to a single agent.
   */
  findByDateRange = async (
    startAt: string,
    endAt: string,
    agentId?: string,
  ): Promise<UsageRecordItem[]> => {
    const spends = await this.db
      .select({
        createdAt: messages.createdAt,
        id: messages.id,
        // Only the keys the totals below read. Full metadata can carry tool results
        // and file snapshots; for a busy workspace a month of it made a response of
        // hundreds of MiB, serialized on the event loop in one go.
        metadata: sql<MessageMetadata | null>`jsonb_build_object(
          'cost', ${messages.metadata}->'cost',
          'performance', ${messages.metadata}->'performance',
          'totalInputTokens', ${messages.metadata}->'totalInputTokens',
          'totalOutputTokens', ${messages.metadata}->'totalOutputTokens',
          'tps', ${messages.metadata}->'tps',
          'ttft', ${messages.metadata}->'ttft',
          'usage', ${messages.metadata}->'usage'
        )`,
        model: messages.model,
        provider: messages.provider,
        role: messages.role,
        updatedAt: messages.createdAt,
        usage: messages.usage,
        userId: messages.userId,
      })
      .from(messages)
      .where(
        genWhere([
          this.messageScope(),
          eq(messages.role, 'assistant'),
          notCopiedTranscript(),
          agentId ? eq(messages.agentId, agentId) : undefined,
          genRangeWhere([startAt, endAt], messages.createdAt, (date) => date.toDate()),
        ]),
      )
      .orderBy(desc(messages.createdAt));
    return spends.map((spend) => {
      const metadata = spend.metadata;
      // Prefer the dedicated `usage` column, then the canonical nested
      // `metadata.usage` / `metadata.performance` shapes, falling back to the
      // deprecated flat fields for messages written before the migration.
      const usage = spend.usage ?? metadata?.usage;
      const performance = metadata?.performance;
      const totalInputTokens = usage?.totalInputTokens ?? metadata?.totalInputTokens ?? 0;
      const totalOutputTokens = usage?.totalOutputTokens ?? metadata?.totalOutputTokens ?? 0;
      return {
        createdAt: spend.createdAt,
        credits: usage?.credits ?? 0,
        id: spend.id,
        model: spend.model,
        provider: spend.provider,
        spend: usage?.cost ?? metadata?.cost ?? 0,
        totalInputTokens,
        totalOutputTokens,
        totalTokens: totalInputTokens + totalOutputTokens,
        tps: performance?.tps ?? metadata?.tps ?? 0,
        ttft: performance?.ttft ?? metadata?.ttft ?? 0,
        type: 'chat',
        updatedAt: spend.createdAt,
        userId: spend.userId,
      } as UsageRecordItem;
    });
  };

  /**
   * @description Find usage records by month.
   * @param mo Month
   * @param agentId When provided, only count messages produced by this agent.
   * @returns UsageRecordItem[]
   */
  findByMonth = async (mo?: string, agentId?: string): Promise<UsageRecordItem[]> => {
    let startAt: string;
    let endAt: string;
    if (mo && dayjs(mo, 'YYYY-MM', true).isValid()) {
      startAt = dayjs(mo, 'YYYY-MM').startOf('month').format('YYYY-MM-DD');
      endAt = dayjs(mo, 'YYYY-MM').endOf('month').format('YYYY-MM-DD');
    } else {
      startAt = dayjs().startOf('month').format('YYYY-MM-DD');
      endAt = dayjs().endOf('month').format('YYYY-MM-DD');
    }
    return this.findByDateRange(startAt, endAt, agentId);
  };

  /**
   * @description Group usage records by day for a given date range.
   */
  private groupByDay = (
    spends: UsageRecordItem[],
    startAt: string,
    endAt: string,
    pad = true,
  ): UsageLog[] => {
    // Clustering by time
    const usages = new Map<string, { date: Date; logs: UsageRecordItem[] }>();
    spends.forEach((spend) => {
      if (!usages.has(formatDate(spend.createdAt))) {
        usages.set(formatDate(spend.createdAt), { date: spend.createdAt, logs: [spend] });
        return;
      }
      usages.get(formatDate(spend.createdAt))?.logs.push(spend);
    });
    // Calculate usage
    const usageLogs: UsageLog[] = [];
    usages.forEach((spends, date) => {
      const totalSpend = spends.logs.reduce((acc, spend) => acc + spend.spend, 0);
      const totalTokens = spends.logs.reduce((acc, spend) => (spend.totalTokens || 0) + acc, 0);
      const totalRequests = spends.logs?.length ?? 0;
      log(
        'date',
        date,
        'totalSpend',
        totalSpend,
        'totalTokens',
        totalTokens,
        'totalRequests',
        totalRequests,
      );
      usageLogs.push({
        date: spends.date.getTime(),
        day: date,
        records: spends.logs,
        totalRequests,
        totalSpend,
        totalTokens,
      });
    });

    if (!pad) return usageLogs;

    // Padding to ensure the date range is complete
    const startDate = dayjs(startAt);
    const endDate = dayjs(endAt);
    const paddedUsageLogs: UsageLog[] = [];
    log(
      'Padding usage logs from',
      startDate.format('YYYY-MM-DD'),
      'to',
      endDate.format('YYYY-MM-DD'),
    );
    for (
      let date = startDate;
      date.isBefore(endDate) || date.isSame(endDate, 'day');
      date = date.add(1, 'day')
    ) {
      const found = usageLogs.find((l) => l.day === date.format('YYYY-MM-DD'));
      if (found) {
        paddedUsageLogs.push(found);
      } else {
        paddedUsageLogs.push({
          date: date.toDate().getTime(),
          day: date.format('YYYY-MM-DD'),
          records: [],
          totalRequests: 0,
          totalSpend: 0,
          totalTokens: 0,
        });
      }
    }
    return paddedUsageLogs;
  };

  findAndGroupByDay = async (mo?: string, agentId?: string): Promise<UsageLog[]> => {
    let startAt: string;
    let endAt: string;
    if (mo && dayjs(mo, 'YYYY-MM', true).isValid()) {
      startAt = dayjs(mo, 'YYYY-MM').startOf('month').format('YYYY-MM-DD');
      endAt = dayjs(mo, 'YYYY-MM').endOf('month').format('YYYY-MM-DD');
    } else {
      startAt = dayjs().startOf('month').format('YYYY-MM-DD');
      endAt = dayjs().endOf('month').format('YYYY-MM-DD');
    }
    const spends = await this.findByDateRange(startAt, endAt, agentId);
    return this.groupByDay(spends, startAt, endAt);
  };

  /**
   * @description Find usage grouped by day for a custom date range (e.g. past 12 months).
   * Does not pad missing days for large ranges.
   * @param agentId When provided, only count messages produced by this agent.
   */
  findAndGroupByDateRange = async (
    startAt: string,
    endAt: string,
    agentId?: string,
  ): Promise<UsageLog[]> => {
    const spends = await this.findByDateRange(startAt, endAt, agentId);
    return this.groupByDay(spends, startAt, endAt, false);
  };

  /**
   * @description Rich per-agent usage stats: cost (with cache savings), token
   * totals, and per-bucket input/output/cache-write split for a trend chart,
   * plus a per-model breakdown. Bucketed by day or week across [startAt, endAt].
   */
  getAgentUsageStats = async (
    agentId: string,
    startAt: string,
    endAt: string,
    granularity: AgentUsageGranularity = 'day',
  ): Promise<AgentUsageStats> => {
    const selection = {
      createdAt: messages.createdAt,
      id: messages.id,
      metadata: messages.metadata,
      model: messages.model,
      provider: messages.provider,
      usage: messages.usage,
    };
    const scope = [
      this.messageScope(),
      eq(messages.role, 'assistant'),
      notCopiedTranscript(),
      eq(messages.agentId, agentId),
    ];
    const [rows, [agent]] = await Promise.all([
      this.db
        .select(selection)
        .from(messages)
        .where(
          genWhere([
            ...scope,
            genRangeWhere([startAt, endAt], messages.createdAt, (date) => date.toDate()),
          ]),
        )
        .orderBy(asc(messages.createdAt), asc(messages.id)),
      this.db
        .select({ agencyConfig: agents.agencyConfig })
        .from(agents)
        .where(
          and(
            eq(agents.id, agentId),
            buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, agents),
          ),
        ),
    ]);
    const heterogeneous = !!agent?.agencyConfig?.heterogeneousProvider?.type;

    // Only heterogeneous runs need their full run; decided per message and its
    // operation, so a driver switch does not change how past usage is billed.
    const operationIdOf = (row: { metadata: unknown }) =>
      (row.metadata as MessageMetadata | null)?.operationId;
    const candidateIds = [
      ...new Set(
        rows.flatMap((row) => {
          const operationId = operationIdOf(row);
          return operationId && mayBeHeterogeneousUsageRow(row, heterogeneous) ? [operationId] : [];
        }),
      ),
    ];
    const [operations, relayOperations] = await Promise.all([
      candidateIds.length > 0
        ? this.db
            .select({ id: agentOperations.id, metadata: agentOperations.metadata })
            .from(agentOperations)
            .where(and(this.operationScope(), inArray(agentOperations.id, candidateIds)))
        : [],
      // Relay runs stay counted after the agent is switched back to a native driver.
      this.db
        .select({
          createdAt: agentOperations.createdAt,
          id: agentOperations.id,
          metadata: agentOperations.metadata,
          model: agentOperations.model,
          provider: agentOperations.provider,
        })
        .from(agentOperations)
        .where(
          genWhere([
            this.operationScope(),
            // Same recycle-bin boundary as the messages: a trashed run is not counted.
            hasLiveParentTopic(agentOperations.topicId),
            eq(agentOperations.agentId, agentId),
            sql`${agentOperations.metadata}->>'serverDefaultHeterogeneous' = 'true'`,
            sql`jsonb_exists(${agentOperations.metadata}, 'serverDefaultRelayUsage')`,
            genRangeWhere([startAt, endAt], agentOperations.createdAt, (date) => date.toDate()),
          ]),
        ),
    ]);

    const operationsById = new Map(operations.map((operation) => [operation.id, operation]));
    const operationIds = [
      ...new Set(
        rows.flatMap((row) => {
          const operationId = operationIdOf(row);
          return operationId &&
            isHeterogeneousUsageRow(row, heterogeneous, operationsById.get(operationId))
            ? [operationId]
            : [];
        }),
      ),
    ];
    // Full runs, so filtering by date cannot charge a run twice.
    const runRows =
      operationIds.length > 0
        ? await this.db
            .select(selection)
            .from(messages)
            .where(
              genWhere([
                ...scope,
                inArray(sql<string>`${messages.metadata}->>'operationId'`, operationIds),
              ]),
            )
            .orderBy(asc(messages.createdAt), asc(messages.id))
        : [];

    // A relay charge counts through its messages wherever they fall in time; only
    // runs that never got an attributed message are counted on their own.
    const operationIdSet = new Set(operationIds);
    const unattributed = relayOperations
      .map(({ id }) => id)
      .filter((id) => !operationIdSet.has(id));
    const attributedElsewhere =
      unattributed.length > 0
        ? await this.db
            .selectDistinct({ operationId: sql<string>`${messages.metadata}->>'operationId'` })
            .from(messages)
            .where(
              genWhere([
                ...scope,
                inArray(sql<string>`${messages.metadata}->>'operationId'`, unattributed),
              ]),
            )
        : [];
    const attributedIds = new Set(attributedElsewhere.map(({ operationId }) => operationId));

    return aggregateAgentUsage({
      endAt,
      granularity,
      heterogeneous,
      operations,
      relayOperations: relayOperations.filter(({ id }) => !attributedIds.has(id)),
      rows,
      runRows,
      startAt,
    });
  };
}
