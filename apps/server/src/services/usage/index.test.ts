import dayjs from 'dayjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, agents, messages } from '@/database/schemas';
import { type LobeChatDatabase } from '@/database/type';
import { type MessageMetadata } from '@/types/message';

import { UsageRecordService } from './index';

/**
 * Recursively walk an object graph (cycle-safe) looking for `target` as a
 * substring of any string value. Used to assert that a bound value (e.g. an
 * agent id) made it into the composed drizzle WHERE clause.
 */
const deepIncludes = (value: unknown, target: string, seen = new Set<unknown>()): boolean => {
  if (typeof value === 'string') return value.includes(target);
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value as Record<string, unknown>).some((v) => deepIncludes(v, target, seen));
};

describe('UsageRecordService', () => {
  let service: UsageRecordService;
  let mockDb: LobeChatDatabase;
  const userId = 'test-user-id';

  // Helper function to setup query chain mock
  const setupQueryChainMock = (mockMessages: any[]) => {
    const mockOrderBy = vi.fn().mockResolvedValue(mockMessages);
    const mockWhere = vi.fn().mockReturnValue({ orderBy: mockOrderBy });
    const mockFrom = vi.fn().mockReturnValue({ where: mockWhere });
    mockDb.select = vi.fn().mockReturnValue({ from: mockFrom });
  };

  // Variant that also captures the args passed to `.where(...)` so tests can
  // assert what ended up in the composed WHERE clause.
  const setupCapturingMock = (mockMessages: any[]) => {
    const whereArgs: unknown[] = [];
    const mockOrderBy = vi.fn().mockResolvedValue(mockMessages);
    const mockWhere = vi.fn().mockImplementation((arg: unknown) => {
      whereArgs.push(arg);
      return { orderBy: mockOrderBy };
    });
    const mockFrom = vi.fn().mockImplementation((table: unknown) => ({
      where:
        table === agents || table === agentOperations ? vi.fn().mockResolvedValue([]) : mockWhere,
    }));
    mockDb.select = vi.fn().mockReturnValue({ from: mockFrom });
    return { whereArgs };
  };

  beforeEach(() => {
    // Create a fresh mock for each test
    const mockOrderBy = vi.fn();
    const mockWhere = vi.fn().mockReturnValue({ orderBy: mockOrderBy });
    const mockFrom = vi.fn().mockReturnValue({ where: mockWhere });
    const mockSelect = vi.fn().mockReturnValue({ from: mockFrom });

    mockDb = {
      select: mockSelect,
    } as unknown as LobeChatDatabase;

    service = new UsageRecordService(mockDb, userId);
  });

  it('uses the native Claude total once across the operation and keeps its token counts', async () => {
    const common = {
      createdAt: new Date('2026-12-01T12:00:00'),
      model: 'claude-opus-4-8',
      provider: 'claude-code',
      usage: { totalInputTokens: 100, totalOutputTokens: 40, totalTokens: 140 },
    };
    const inRange = { ...common, metadata: { operationId: 'run-a' } };
    const outOfRange = {
      ...common,
      createdAt: new Date('2026-11-30T12:00:00'),
      metadata: { heteroRunCostUsd: 0.03, operationId: 'run-a' },
    };
    const operationWhere = vi.fn().mockResolvedValue([{ id: 'run-a', metadata: {} }]);
    const messagesOrderBy = vi
      .fn()
      .mockResolvedValueOnce([inRange])
      .mockResolvedValueOnce([outOfRange, inRange]);
    const from = vi.fn((table: unknown) => {
      if (table === agents) {
        return {
          where: vi
            .fn()
            .mockResolvedValue([
              { agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } },
            ]),
        };
      }
      if (table === agentOperations) return { where: operationWhere };
      expect(table).toBe(messages);
      return { where: vi.fn().mockReturnValue({ orderBy: messagesOrderBy }) };
    });
    mockDb.select = vi.fn().mockReturnValue({ from });

    const stats = await service.getAgentUsageStats('agent', '2026-12-01', '2026-12-02');

    expect(stats.summary.totalTokens).toBe(140);
    expect(stats.sources.subscription?.totalCost).toBeCloseTo(0.015);
    expect(stats.byModel[0]).toMatchObject({ billing: 'subscription', totalTokens: 140 });
    expect(stats.byModel[0].cost).toBeCloseTo(0.015);
    expect(deepIncludes(operationWhere.mock.calls[0][0], userId)).toBe(true);
    expect(deepIncludes(operationWhere.mock.calls[0][0], 'run-a')).toBe(true);
  });

  describe('relay charges without messages in range', () => {
    const relayRun = {
      createdAt: new Date('2026-12-01T23:50:00'),
      id: 'run-b',
      metadata: {
        serverDefaultHeterogeneous: true,
        serverDefaultRelayUsage: { calls: 1, costUsd: 0.02, totalTokens: 100 },
      },
      model: 'lobehub/fixture-model',
      provider: 'claude-code',
    };
    const setup = (attributedElsewhere: { operationId: string }[]) => {
      const relayWhere = vi.fn().mockResolvedValue([relayRun]);
      const distinctWhere = vi.fn().mockResolvedValue(attributedElsewhere);
      const from = vi.fn((table: unknown) => {
        if (table === agents) {
          return {
            where: vi
              .fn()
              .mockResolvedValue([
                { agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } },
              ]),
          };
        }
        if (table === agentOperations) return { where: relayWhere };
        return { where: vi.fn().mockReturnValue({ orderBy: vi.fn().mockResolvedValue([]) }) };
      });
      mockDb.select = vi.fn().mockReturnValue({ from });
      mockDb.selectDistinct = vi
        .fn()
        .mockReturnValue({ from: vi.fn().mockReturnValue({ where: distinctWhere }) });
      return { relayWhere };
    };

    it('counts a run that never got an attributed message', async () => {
      setup([]);
      const stats = await service.getAgentUsageStats('agent', '2026-12-01', '2026-12-01');

      expect(stats.sources.system?.totalCost).toBeCloseTo(0.02);
    });

    it('leaves a run to its messages when they fall outside the range', async () => {
      setup([{ operationId: 'run-b' }]);
      const stats = await service.getAgentUsageStats('agent', '2026-12-01', '2026-12-01');

      expect(stats.sources.system).toBeUndefined();
    });

    it('skips runs whose topic is in the recycle bin, like their messages', async () => {
      const { relayWhere } = setup([]);
      await service.getAgentUsageStats('agent', '2026-12-01', '2026-12-01');

      expect(deepIncludes(relayWhere.mock.calls[0][0], 'topic_id')).toBe(true);
      expect(deepIncludes(relayWhere.mock.calls[0][0], 'is_deleted')).toBe(true);
    });

    it('scopes operations to the active workspace like the messages', async () => {
      service = new UsageRecordService(mockDb, userId, 'workspace-1');
      const { relayWhere } = setup([]);
      await service.getAgentUsageStats('agent', '2026-12-01', '2026-12-01');

      expect(deepIncludes(relayWhere.mock.calls[0][0], 'workspace-1')).toBe(true);
    });
  });

  describe('findByMonth', () => {
    it('should return usage records for the current month when no month is provided', async () => {
      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: new Date(),
          metadata: {
            cost: 0.05,
            totalInputTokens: 100,
            totalOutputTokens: 50,
            tps: 10,
            ttft: 500,
          } as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findByMonth();

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: 'msg-1',
        model: 'gpt-4',
        provider: 'openai',
        spend: 0.05,
        totalInputTokens: 100,
        totalOutputTokens: 50,
        totalTokens: 150,
        tps: 10,
        ttft: 500,
        type: 'chat',
        userId,
      });
    });

    it('should return usage records for a specific month', async () => {
      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'anthropic',
          model: 'claude-3',
          createdAt: new Date('2024-01-15'),
          metadata: {
            cost: 0.03,
            totalInputTokens: 80,
            totalOutputTokens: 40,
          } as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findByMonth('2024-01');

      expect(result[0].model).toBe('claude-3');
      expect(result[0].spend).toBe(0.03);
    });

    it('prefers the top-level usage column over metadata.usage', async () => {
      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: new Date(),
          // dedicated column must win over the legacy metadata.usage
          usage: { cost: 0.05, totalInputTokens: 100, totalOutputTokens: 50 },
          metadata: {
            usage: { cost: 9.9, totalInputTokens: 999, totalOutputTokens: 999 },
          } as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findByMonth();

      expect(result[0]).toMatchObject({
        spend: 0.05,
        totalInputTokens: 100,
        totalOutputTokens: 50,
        totalTokens: 150,
      });
    });

    it('should handle messages with missing metadata fields', async () => {
      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-3.5-turbo',
          createdAt: new Date(),
          metadata: {} as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findByMonth();

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        spend: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalTokens: 0,
        tps: 0,
        ttft: 0,
      });
    });

    it('selects only the metadata keys the totals read, never the whole column', async () => {
      setupQueryChainMock([]);

      await service.findByDateRange('2024-01-01', '2024-01-31');

      const selection = vi.mocked(mockDb.select).mock.calls[0][0] as Record<string, unknown>;
      expect(Object.values(selection)).not.toContain(messages.metadata);
      expect(deepIncludes(selection.metadata, 'jsonb_build_object')).toBe(true);
      for (const key of [
        'cost',
        'performance',
        'totalInputTokens',
        'totalOutputTokens',
        'tps',
        'ttft',
        'usage',
      ]) {
        expect(deepIncludes(selection.metadata, `'${key}'`)).toBe(true);
      }
    });

    it('does not return message metadata on the records', async () => {
      setupQueryChainMock([
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: new Date(),
          metadata: {
            performance: { tps: 12, ttft: 300 },
            usage: { cost: 0.05, totalInputTokens: 100, totalOutputTokens: 50 },
          } as MessageMetadata,
        },
      ]);

      const [record] = await service.findByMonth();

      expect(record).not.toHaveProperty('metadata');
      expect(record).toMatchObject({
        spend: 0.05,
        totalInputTokens: 100,
        totalOutputTokens: 50,
        totalTokens: 150,
        tps: 12,
        ttft: 300,
      });
    });

    it('should return empty array when no messages found', async () => {
      setupQueryChainMock([]);

      const result = await service.findByMonth();

      expect(result).toHaveLength(0);
    });

    it('forwards agentId to findByDateRange', async () => {
      const spy = vi.spyOn(service, 'findByDateRange').mockResolvedValue([]);

      await service.findByMonth('2024-01', 'agent-42');

      expect(spy).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'agent-42');
    });
  });

  describe('findAndGroupByDay', () => {
    it('should group usage records by day for current month', async () => {
      const date1 = dayjs().startOf('month').toDate();
      const date2 = dayjs().startOf('month').add(1, 'day').toDate();

      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: date1,
          metadata: {
            cost: 0.05,
            totalInputTokens: 100,
            totalOutputTokens: 50,
          } as MessageMetadata,
        },
        {
          id: 'msg-2',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: date1,
          metadata: {
            cost: 0.03,
            totalInputTokens: 60,
            totalOutputTokens: 30,
          } as MessageMetadata,
        },
        {
          id: 'msg-3',
          userId,
          role: 'assistant',
          provider: 'anthropic',
          model: 'claude-3',
          createdAt: date2,
          metadata: {
            cost: 0.02,
            totalInputTokens: 40,
            totalOutputTokens: 20,
          } as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findAndGroupByDay();

      expect(result.length).toBeGreaterThan(0);

      // Check that days with records have correct aggregations
      const dayWithRecords = result.find((log) => log.totalRequests > 0);
      if (dayWithRecords) {
        expect(dayWithRecords.totalSpend).toBeGreaterThan(0);
        expect(dayWithRecords.totalTokens).toBeGreaterThan(0);
        expect(dayWithRecords.records.length).toBeGreaterThan(0);
      }
    });

    it('should pad missing days with zero values', async () => {
      const firstDay = dayjs().startOf('month');

      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: firstDay.toDate(),
          metadata: {
            cost: 0.05,
            totalInputTokens: 100,
            totalOutputTokens: 50,
          } as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findAndGroupByDay();

      // Should have entries for every day in the month
      expect(result).toHaveLength(dayjs().daysInMonth());

      // Check that padded days have zero values
      const paddedDay = result.find((log) => log.totalRequests === 0);
      if (paddedDay) {
        expect(paddedDay.totalSpend).toBe(0);
        expect(paddedDay.totalTokens).toBe(0);
        expect(paddedDay.records).toHaveLength(0);
      }
    });

    it('should include usage from the last day of the month', async () => {
      setupQueryChainMock([
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: dayjs('2026-10-31T15:00:00').toDate(),
          metadata: { cost: 5 } as MessageMetadata,
        },
      ]);

      const result = await service.findAndGroupByDay('2026-10');

      expect(result).toHaveLength(31);
      expect(result.at(-1)).toMatchObject({ day: '2026-10-31', totalRequests: 1, totalSpend: 5 });
    });

    it('should calculate correct totals for days with multiple records', async () => {
      const testDate = dayjs().startOf('month').toDate();

      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: testDate,
          metadata: {
            cost: 0.05,
            totalInputTokens: 100,
            totalOutputTokens: 50,
          } as MessageMetadata,
        },
        {
          id: 'msg-2',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: testDate,
          metadata: {
            cost: 0.03,
            totalInputTokens: 60,
            totalOutputTokens: 30,
          } as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findAndGroupByDay();

      const dayLog = result.find((log) => log.totalRequests === 2);

      if (dayLog) {
        expect(dayLog.totalSpend).toBe(0.08);
        expect(dayLog.totalTokens).toBe(240); // (100+50) + (60+30)
        expect(dayLog.totalRequests).toBe(2);
        expect(dayLog.records).toHaveLength(2);
      }
    });

    it('keeps per-day totals while dropping metadata from the grouped records', async () => {
      const row = (id: string, createdAt: string, metadata: MessageMetadata) => ({
        createdAt: new Date(createdAt),
        id,
        metadata,
        model: 'gpt-4',
        provider: 'openai',
        role: 'assistant',
        userId,
      });
      setupQueryChainMock([
        row('msg-3', '2024-01-05T12:00:00Z', {
          usage: { cost: 0.02, totalInputTokens: 10, totalOutputTokens: 5 },
        } as MessageMetadata),
        row('msg-2', '2024-01-03T12:00:00Z', {
          cost: 0.03,
          totalInputTokens: 60,
          totalOutputTokens: 30,
        } as MessageMetadata),
        row('msg-1', '2024-01-03T11:00:00Z', {
          usage: { cost: 0.05, totalInputTokens: 100, totalOutputTokens: 50 },
        } as MessageMetadata),
      ]);

      const result = await service.findAndGroupByDay('2024-01');
      const activeDays = result.filter((log) => log.totalRequests > 0);

      expect(
        activeDays.map(({ totalRequests, totalSpend, totalTokens }) => ({
          totalRequests,
          totalSpend,
          totalTokens,
        })),
      ).toEqual([
        { totalRequests: 2, totalSpend: 0.08, totalTokens: 240 },
        { totalRequests: 1, totalSpend: 0.02, totalTokens: 15 },
      ]);
      for (const record of activeDays.flatMap((log) => log.records)) {
        expect(record).not.toHaveProperty('metadata');
      }
    });

    it('forwards agentId to findByDateRange', async () => {
      const spy = vi.spyOn(service, 'findByDateRange').mockResolvedValue([]);

      await service.findAndGroupByDay('2024-01', 'agent-99');

      expect(spy).toHaveBeenCalledWith(expect.any(String), expect.any(String), 'agent-99');
    });

    it('scopes the query to a single agent when agentId is provided', async () => {
      const { whereArgs } = setupCapturingMock([
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: dayjs().startOf('month').toDate(),
          agentId: 'agt_123',
          metadata: { cost: 0.05, totalInputTokens: 100, totalOutputTokens: 50 } as MessageMetadata,
        },
      ]);

      const result = await service.findAndGroupByDay(undefined, 'agt_123');

      // the composed WHERE clause must carry the agent id as a bound value
      expect(deepIncludes(whereArgs[0], 'agt_123')).toBe(true);
      // and the records still map through correctly
      expect(result.some((log) => log.totalRequests > 0)).toBe(true);
    });

    it('does not add an agent filter when agentId is omitted', async () => {
      const { whereArgs } = setupCapturingMock([]);

      await service.findAndGroupByDay();

      // no bound value should reference an agent id (none was passed)
      expect(deepIncludes(whereArgs[0], 'agt_')).toBe(false);
    });

    it('should handle specific month parameter', async () => {
      const mockMessages = [
        {
          id: 'msg-1',
          userId,
          role: 'assistant',
          provider: 'openai',
          model: 'gpt-4',
          createdAt: new Date('2024-01-15'),
          metadata: {
            cost: 0.05,
            totalInputTokens: 100,
            totalOutputTokens: 50,
          } as MessageMetadata,
        },
      ];

      setupQueryChainMock(mockMessages);

      const result = await service.findAndGroupByDay('2024-01');

      expect(result.length).toBeGreaterThan(0);
      // All days should be from January 2024
      result.forEach((log) => {
        expect(log.day).toMatch(/^2024-01/);
      });
    });
  });

  describe('copied transcripts', () => {
    // Duplicated history (agent copy / workspace import) consumed its tokens in
    // the SOURCE scope. Counting it again here would inflate the target's
    // spend, request counts and per-model rows, so every report filters it out.
    it('excludes copied rows from the usage record query', async () => {
      const { whereArgs } = setupCapturingMock([]);

      await service.findByDateRange('2024-01-01', '2024-01-31');

      expect(deepIncludes(whereArgs[0], `'copied'`)).toBe(true);
      // COALESCE form only. Null-testing a jsonb arrow expression in a WHERE
      // clause crashes the production engine before it reads a row, and no
      // test against real Postgres can catch it — so the shape is asserted
      // here, both ways round.
      expect(deepIncludes(whereArgs[0], `coalesce`)).toBe(true);
      expect(deepIncludes(whereArgs[0], `is distinct from`)).toBe(false);
    });

    it('excludes copied rows from the agent usage stats query', async () => {
      const { whereArgs } = setupCapturingMock([]);

      await service.getAgentUsageStats('agt_123', '2024-01-01', '2024-01-31', 'day');

      expect(deepIncludes(whereArgs[0], `'copied'`)).toBe(true);
      // COALESCE form only. Null-testing a jsonb arrow expression in a WHERE
      // clause crashes the production engine before it reads a row, and no
      // test against real Postgres can catch it — so the shape is asserted
      // here, both ways round.
      expect(deepIncludes(whereArgs[0], `coalesce`)).toBe(true);
      expect(deepIncludes(whereArgs[0], `is distinct from`)).toBe(false);
    });
  });

  describe('trashed topic parents', () => {
    it.each([
      ['usage records', () => service.findByDateRange('2024-01-01', '2024-01-31')],
      [
        'agent stats',
        () => service.getAgentUsageStats('agt_123', '2024-01-01', '2024-01-31', 'day'),
      ],
    ])('adds the live parent-topic fence to %s', async (_name, run) => {
      const { whereArgs } = setupCapturingMock([]);

      await run();

      expect(deepIncludes(whereArgs[0], 'topic_id')).toBe(true);
      expect(deepIncludes(whereArgs[0], 'is_deleted')).toBe(true);
    });
  });
});
