// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentOperationModel } from '../agentOperation';
import { addServerDefaultRelayUsage } from '../agentOperationRelayUsage';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'relay-usage-test-user';
const otherUserId = 'relay-usage-test-other-user';

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB
    .delete(agentOperations)
    .where(inArray(agentOperations.userId, [userId, otherUserId]));
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

describe('server-default relay usage accumulation', () => {
  const delta = { costUsd: 0.0105, inputTokens: 1200, outputTokens: 454, totalTokens: 1654 };

  it('accumulates usage over calls and initializes a missing accumulator', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-relay-usage-accumulate';
    await model.recordStart({
      metadata: { preserved: true, serverDefaultHeterogeneous: true },
      operationId,
    });

    await expect(
      addServerDefaultRelayUsage(serverDB, { userId }, operationId, delta),
    ).resolves.toBe(true);
    await expect(
      addServerDefaultRelayUsage(serverDB, { userId }, operationId, {
        costUsd: 0.25,
        inputTokens: 100,
        outputTokens: 200,
        totalTokens: 300,
      }),
    ).resolves.toBe(true);

    expect((await model.findById(operationId))?.metadata).toEqual({
      preserved: true,
      serverDefaultHeterogeneous: true,
      serverDefaultRelayUsage: {
        calls: 2,
        costUsd: 0.2605,
        inputTokens: 1300,
        outputTokens: 654,
        source: 'relay',
        totalTokens: 1954,
      },
    });
  });

  it('keeps every increment across 20 concurrent calls', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-relay-usage-concurrent';
    await model.recordStart({
      metadata: { serverDefaultHeterogeneous: true },
      operationId,
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        addServerDefaultRelayUsage(serverDB, { userId }, operationId, {
          costUsd: 0.01,
          inputTokens: 1000 + index,
          outputTokens: 10,
          totalTokens: 1010 + index,
        }),
      ),
    );

    expect(results).toEqual(Array.from({ length: 20 }, () => true));
    expect((await model.findById(operationId))?.metadata?.serverDefaultRelayUsage).toEqual({
      calls: 20,
      costUsd: 0.2,
      inputTokens: 20_190,
      outputTokens: 200,
      source: 'relay',
      totalTokens: 20_390,
    });
  });

  it('clamps negative and non-finite deltas to zero', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-relay-usage-clamp';
    await model.recordStart({
      metadata: { serverDefaultHeterogeneous: true },
      operationId,
    });

    await expect(
      addServerDefaultRelayUsage(serverDB, { userId }, operationId, {
        costUsd: -1,
        inputTokens: Number.NaN,
        outputTokens: -5,
        totalTokens: Number.POSITIVE_INFINITY,
      }),
    ).resolves.toBe(true);

    expect((await model.findById(operationId))?.metadata?.serverDefaultRelayUsage).toEqual({
      calls: 1,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      source: 'relay',
      totalTokens: 0,
    });
  });

  it('records after the run is already terminal', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-relay-usage-terminal';
    await model.recordStart({
      metadata: { serverDefaultHeterogeneous: true },
      operationId,
    });
    await model.settleRunning(operationId, 'done');

    await expect(
      addServerDefaultRelayUsage(serverDB, { userId }, operationId, delta),
    ).resolves.toBe(true);

    expect((await model.findById(operationId))?.metadata?.serverDefaultRelayUsage).toEqual({
      calls: 1,
      costUsd: 0.0105,
      inputTokens: 1200,
      outputTokens: 454,
      source: 'relay',
      totalTokens: 1654,
    });
  });

  it('does not touch a foreign or unmarked operation', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const foreignId = 'op-relay-usage-foreign';
    const unmarkedId = 'op-relay-usage-unmarked';
    await model.recordStart({
      metadata: { serverDefaultHeterogeneous: true },
      operationId: foreignId,
    });
    await model.recordStart({ metadata: { preserved: true }, operationId: unmarkedId });

    await expect(
      addServerDefaultRelayUsage(serverDB, { userId: otherUserId }, foreignId, delta),
    ).resolves.toBe(false);
    await expect(addServerDefaultRelayUsage(serverDB, { userId }, unmarkedId, delta)).resolves.toBe(
      false,
    );
    await expect(
      addServerDefaultRelayUsage(serverDB, { userId }, 'op-relay-usage-missing', delta),
    ).resolves.toBe(false);

    expect((await model.findById(foreignId))?.metadata).toEqual({
      serverDefaultHeterogeneous: true,
    });
    expect((await model.findById(unmarkedId))?.metadata).toEqual({ preserved: true });
  });
});
