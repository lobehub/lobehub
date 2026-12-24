// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentOperationModel } from '../agentOperation';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-operation-redrive-user';
const otherUserId = 'agent-operation-redrive-other-user';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(agentOperations);
  await serverDB.delete(users);
});

describe('claimStaleRedrive', () => {
  const makeStale = async (operationId: string) =>
    serverDB
      .update(agentOperations)
      .set({ updatedAt: new Date('2026-01-01T00:00:00.000Z') })
      .where(eq(agentOperations.id, operationId));

  const staleBefore = () => new Date(Date.now() - 60_000);

  it('hands out increasing attempts and stops at the budget', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-budget';
    await model.recordStart({ operationId });

    await makeStale(operationId);
    expect(await model.claimStaleRedrive(operationId, staleBefore(), 2)).toBe(1);
    await makeStale(operationId);
    expect(await model.claimStaleRedrive(operationId, staleBefore(), 2)).toBe(2);
    await makeStale(operationId);
    // Budget spent — the caller falls back to abandoning the operation.
    expect(await model.claimStaleRedrive(operationId, staleBefore(), 2)).toBeNull();
  });

  it('spends the budget per step and keeps counting a mark that names none', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-per-step';
    const claim = async (stepIndex: number) => {
      await makeStale(operationId);
      return model.claimStaleRedrive(operationId, staleBefore(), 2, stepIndex);
    };
    // Written before marks named their step.
    await model.recordStart({ metadata: { staleRedrive: { attempts: 1 } }, operationId });

    expect(await claim(4)).toBe(2);
    expect(await claim(4)).toBeNull();
    expect(await claim(9)).toBe(1);
    expect(await claim(9)).toBe(2);
    expect(await claim(9)).toBeNull();
  });

  it('keeps the newest redrives and drops the one that never went out', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-history';
    await model.recordStart({ operationId });
    for (let step = 0; step < 12; step++) {
      await makeStale(operationId);
      await model.claimStaleRedrive(operationId, staleBefore(), 3, step);
    }
    const steps = async () => {
      const row = await model.findById(operationId);
      return (row?.metadata as any).staleRedrive.history.map((entry: any) => entry.stepIndex);
    };

    expect(await steps()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    await model.releaseStaleRedrive(operationId, 1);
    expect(await steps()).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('re-arms the lease so the next sweep skips a recovering operation', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-rearm';
    await model.recordStart({ operationId });
    await makeStale(operationId);

    expect(await model.claimStaleRedrive(operationId, staleBefore(), 3)).toBe(1);
    // The claim itself bumped updatedAt, so the row is no longer a candidate.
    expect(await model.claimStaleRedrive(operationId, staleBefore(), 3)).toBeNull();
  });

  it('loses to a heartbeat that landed after the candidate was selected', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-heartbeat-race';
    await model.recordStart({ operationId });
    await makeStale(operationId);

    const selectedAt = staleBefore();
    await model.touchRunning(operationId);

    expect(await model.claimStaleRedrive(operationId, selectedAt, 3)).toBeNull();
    expect((await model.findById(operationId))?.status).toBe('running');
  });

  it('never claims an operation that already reached a terminal state', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-terminal';
    await model.recordStart({ operationId });
    await model.recordCompletion(operationId, { completionReason: 'done', status: 'done' });
    await makeStale(operationId);

    expect(await model.claimStaleRedrive(operationId, staleBefore(), 3)).toBeNull();
  });

  it('preserves unrelated metadata keys', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-metadata';
    await model.recordStart({ operationId, metadata: { keepMe: 'yes' } });
    await makeStale(operationId);

    await model.claimStaleRedrive(operationId, staleBefore(), 3);

    const row = await model.findById(operationId);
    expect(row?.metadata).toMatchObject({
      keepMe: 'yes',
      staleRedrive: { attempts: 1 },
    });
  });

  it('gives an attempt back so a failed publish costs no budget', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-release';
    await model.recordStart({ operationId });

    await makeStale(operationId);
    expect(await model.claimStaleRedrive(operationId, staleBefore(), 2)).toBe(1);
    expect(await model.releaseStaleRedrive(operationId, 1)).toBe(true);

    // Budget restored: the next claim hands out attempt 1 again.
    await makeStale(operationId);
    expect(await model.claimStaleRedrive(operationId, staleBefore(), 2)).toBe(1);
  });

  it('only ever undoes its own increment', async () => {
    const model = new AgentOperationModel(serverDB, userId);
    const operationId = 'op-redrive-release-race';
    await model.recordStart({ operationId });

    await makeStale(operationId);
    await model.claimStaleRedrive(operationId, staleBefore(), 3);
    await makeStale(operationId);
    expect(await model.claimStaleRedrive(operationId, staleBefore(), 3)).toBe(2);

    // A late release for attempt 1 must not walk the counter backwards past
    // the attempt another sweep has since claimed.
    expect(await model.releaseStaleRedrive(operationId, 1)).toBe(false);
    const row = await model.findById(operationId);
    expect(row?.metadata).toMatchObject({ staleRedrive: { attempts: 2 } });
  });

  it('scopes the release to the owning user', async () => {
    const operationId = 'op-redrive-release-ownership';
    const model = new AgentOperationModel(serverDB, userId);
    await model.recordStart({ operationId });
    await makeStale(operationId);
    await model.claimStaleRedrive(operationId, staleBefore(), 3);

    const intruder = new AgentOperationModel(serverDB, otherUserId);
    expect(await intruder.releaseStaleRedrive(operationId, 1)).toBe(false);
  });

  it('is scoped to the owning user', async () => {
    const operationId = 'op-redrive-ownership';
    await new AgentOperationModel(serverDB, userId).recordStart({ operationId });
    await makeStale(operationId);

    const intruder = new AgentOperationModel(serverDB, otherUserId);
    expect(await intruder.claimStaleRedrive(operationId, staleBefore(), 3)).toBeNull();
  });
});
