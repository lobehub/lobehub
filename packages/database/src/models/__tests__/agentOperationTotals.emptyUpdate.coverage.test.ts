// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentOperationTotalsModel } from '../agentOperationTotals';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-operation-totals-empty-user';
const operationId = 'op-totals-empty-update';

const readRow = async () => {
  const [row] = await serverDB
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId));
  return row;
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agentOperations).values({
    id: operationId,
    metadata: { apiKeyId: 'key-1' },
    status: 'interrupted',
    stepCount: 2,
    totalTokens: 10,
    userId,
  });
});

afterEach(async () => {
  await serverDB.delete(agentOperations).where(eq(agentOperations.id, operationId));
  await serverDB.delete(users);
});

describe('AgentOperationTotalsModel.backfill · nothing to write', () => {
  it('returns false without an UPDATE when the trace reported no usable totals', async () => {
    const before = await readRow();

    const written = await new AgentOperationTotalsModel(serverDB, userId).backfill(operationId, {
      firstTurnMs: Number.NaN,
      stepCount: null,
      totalCost: Number.POSITIVE_INFINITY,
      totalTokens: undefined,
      traceS3Key: '',
    });

    expect(written).toBe(false);
    const after = await readRow();
    expect(after).toMatchObject({
      metadata: { apiKeyId: 'key-1' },
      stepCount: 2,
      totalTokens: 10,
      traceS3Key: null,
    });
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('returns false for an empty totals object with no options', async () => {
    expect(await new AgentOperationTotalsModel(serverDB, userId).backfill(operationId, {})).toBe(
      false,
    );
    expect((await readRow()).totalTokens).toBe(10);
  });
});
