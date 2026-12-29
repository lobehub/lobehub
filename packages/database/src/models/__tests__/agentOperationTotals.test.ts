// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentOperationTotalsModel } from '../agentOperationTotals';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-operation-totals-user';
const otherUserId = 'agent-operation-totals-other';

const readRow = async (id: string) => {
  const [row] = await serverDB.select().from(agentOperations).where(eq(agentOperations.id, id));
  return row;
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(agentOperations).values({
    id: 'op-totals',
    metadata: { apiKeyId: 'key-1' },
    status: 'interrupted',
    stepCount: 2,
    userId,
  });
});

afterEach(async () => {
  await serverDB.delete(agentOperations);
  await serverDB.delete(users);
});

describe('AgentOperationTotalsModel.backfill', () => {
  it('writes the trace totals onto a settled row without changing its status', async () => {
    const written = await new AgentOperationTotalsModel(serverDB, userId).backfill('op-totals', {
      firstTurnMs: 18_000,
      llmCalls: 23,
      stepCount: 23,
      toolCalls: 40,
      totalCost: 1.25,
      totalInputTokens: 1000,
      totalOutputTokens: 200,
      totalTokens: 1200,
      traceS3Key: 'agent-traces/a/t/op-totals.json',
    });

    expect(written).toBe(true);
    const row = await readRow('op-totals');
    expect(row.status).toBe('interrupted');
    expect(row).toMatchObject({
      llmCalls: 23,
      stepCount: 23,
      toolCalls: 40,
      totalInputTokens: 1000,
      totalOutputTokens: 200,
      totalTokens: 1200,
      traceS3Key: 'agent-traces/a/t/op-totals.json',
    });
    expect(Number(row.totalCost)).toBe(1.25);
    expect(row.metadata).toEqual({ apiKeyId: 'key-1', firstTurnMs: 18_000 });
  });

  it('keeps values the trace did not report and flags a finish that came after the cancel', async () => {
    await new AgentOperationTotalsModel(serverDB, userId).backfill(
      'op-totals',
      { stepCount: null, totalTokens: 50 },
      { cancelledAfterFinish: true },
    );

    const row = await readRow('op-totals');
    expect(row.stepCount).toBe(2);
    expect(row.totalTokens).toBe(50);
    expect(row.metadata).toEqual({ apiKeyId: 'key-1', cancelledAfterFinish: true });
  });

  it("does not touch another user's run", async () => {
    const written = await new AgentOperationTotalsModel(serverDB, otherUserId).backfill(
      'op-totals',
      { totalTokens: 999 },
    );

    expect(written).toBe(false);
    expect((await readRow('op-totals')).totalTokens).toBeNull();
  });
});
