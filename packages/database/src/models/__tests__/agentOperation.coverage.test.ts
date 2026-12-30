// @vitest-environment node
import { eq, inArray, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, tasks, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentOperationModel } from '../agentOperation';
import { createProxyTestDB } from './_proxyTestDB';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-operation-cov-user';
const model = new AgentOperationModel(serverDB, userId);

/** Write a numeric `NaN` cost: Postgres numeric accepts it, and `sum()` over it stays NaN. */
const setNaNCost = (operationId: string) =>
  serverDB
    .update(agentOperations)
    .set({ totalCost: sql`'NaN'::numeric` })
    .where(eq(agentOperations.id, operationId));

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  // `agent_operations.user_id` and `tasks.created_by_user_id` are cleaned explicitly.
  await serverDB.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await serverDB.delete(tasks).where(eq(tasks.createdByUserId, userId));
  await serverDB.delete(users).where(inArray(users.id, [userId]));
});

describe('AgentOperationModel coverage', () => {
  it('treats a claimed redrive without a numeric attempt as not claimed', async () => {
    const operationId = 'op-cov-redrive-shape';
    await model.recordStart({ operationId });
    await serverDB
      .update(agentOperations)
      .set({ updatedAt: new Date('2026-01-01T00:00:00.000Z') })
      .where(eq(agentOperations.id, operationId));
    // The UPDATE still runs for real; only the RETURNING metadata comes back without an attempt.
    const proxied = new AgentOperationModel(
      createProxyTestDB(serverDB, (query, result) =>
        query.startsWith('update') ? result.rows.map(() => [{ staleRedrive: {} }]) : result.rows,
      ),
      userId,
    );

    expect(await proxied.claimStaleRedrive(operationId, new Date(Date.now() - 60_000), 3)).toBe(
      null,
    );
    const [row] = await serverDB
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    expect(row.metadata).toMatchObject({ staleRedrive: { attempts: 1 } });
  });

  it('rolls a NaN child cost up as zero', async () => {
    await model.recordStart({ operationId: 'op-cov-parent' });
    await model.recordStart({ operationId: 'op-cov-child', parentOperationId: 'op-cov-parent' });
    await model.recordCompletion('op-cov-child', {
      completionReason: 'done',
      status: 'done',
      totalCost: 1,
    });
    await setNaNCost('op-cov-child');

    expect(await model.sumChildUsage('op-cov-parent')).toMatchObject({ totalCost: 0 });
  });

  it('stores and sums run token totals past the int4 limit', async () => {
    // A long run re-sends its context on every step, so its input total can pass 2,147,483,647.
    const totalTokens = 3_000_000_000;
    await model.recordStart({ operationId: 'op-cov-big-parent' });
    await model.recordStart({
      operationId: 'op-cov-big-child',
      parentOperationId: 'op-cov-big-parent',
    });
    await model.recordCompletion('op-cov-big-child', {
      completionReason: 'done',
      status: 'done',
      totalInputTokens: totalTokens - 1000,
      totalOutputTokens: 1000,
      totalTokens,
    });

    const child = await model.findById('op-cov-big-child');
    expect(child?.totalTokens).toBe(totalTokens);
    expect(child?.totalInputTokens).toBe(totalTokens - 1000);
    expect(await model.sumChildUsage('op-cov-big-parent')).toMatchObject({
      totalInputTokens: totalTokens - 1000,
      totalTokens,
    });
  });

  it('sums a NaN task cost as zero', async () => {
    await serverDB.insert(tasks).values({
      createdByUserId: userId,
      id: 'task-cov-nan',
      identifier: 'T-COV-NAN',
      instruction: 'x',
      seq: 1,
    });
    await model.recordStart({ operationId: 'op-cov-task', taskId: 'task-cov-nan' });
    await setNaNCost('op-cov-task');

    expect(await model.sumCostByTask('task-cov-nan')).toBe(0);
  });

  it('reports a zero max duration when the aggregate yields no row', async () => {
    const proxied = new AgentOperationModel(
      createProxyTestDB(serverDB, () => []),
      userId,
    );

    expect(await proxied.getMaxDurationSeconds()).toBe(0);
  });

  it('retires the abandonment claim without dropping the existing metadata', async () => {
    await model.recordStart({
      metadata: { keep: true },
      operationId: 'op-cov-abandon-finalize',
    });

    await model.markAbandonmentFinalized('op-cov-abandon-finalize');

    const [row] = await serverDB
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, 'op-cov-abandon-finalize'));
    expect(row.metadata).toMatchObject({ abandonment: { phase: 'finalized' }, keep: true });
  });

  it('persists the parent hand-off while marking the abandonment as pending', async () => {
    await model.recordStart({
      metadata: { keep: 'value' },
      operationId: 'op-cov-abandon-handoff',
    });

    await model.markAbandonmentHandoffPending('op-cov-abandon-handoff', {
      childOperationId: 'op-cov-abandon-handoff',
      parentOperationId: 'op-cov-parent-handoff',
    });

    const [row] = await serverDB
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, 'op-cov-abandon-handoff'));
    const abandonment = (
      row.metadata as { abandonment?: { at?: string; handoff?: unknown; phase?: string } }
    ).abandonment;
    expect(abandonment?.phase).toBe('handoff_pending');
    expect(abandonment?.handoff).toEqual({
      childOperationId: 'op-cov-abandon-handoff',
      parentOperationId: 'op-cov-parent-handoff',
    });
    expect(Number.isNaN(Date.parse(abandonment?.at ?? ''))).toBe(false);
    expect(row.metadata).toMatchObject({ keep: 'value' });
  });

  it('keeps the reason of the claim through the later phases', async () => {
    const operationId = 'op-cov-abandon-reason';
    const readMark = async () => {
      const row = await model.findById(operationId);
      return (row?.metadata as { abandonment?: Record<string, unknown> } | null)?.abandonment;
    };
    await model.recordStart({ operationId });
    await model.claimForAbandonment(operationId, 'inactivity_watchdog');

    await model.markAbandonmentHandoffPending(operationId, { parentOperationId: 'op-parent' });
    expect(await readMark()).toEqual({
      at: expect.any(String),
      handoff: { parentOperationId: 'op-parent' },
      phase: 'handoff_pending',
      reason: 'inactivity_watchdog',
    });

    await model.markAbandonmentFinalized(operationId);
    expect(await readMark()).toEqual({ phase: 'finalized', reason: 'inactivity_watchdog' });
  });

  it('ignores abandonment marks for an operation owned by another user', async () => {
    await model.recordStart({ operationId: 'op-cov-abandon-foreign' });
    const otherModel = new AgentOperationModel(serverDB, 'agent-operation-cov-user-2');

    await otherModel.markAbandonmentFinalized('op-cov-abandon-foreign');

    const [row] = await serverDB
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, 'op-cov-abandon-foreign'));
    expect(row.metadata).not.toMatchObject({ abandonment: { phase: 'finalized' } });
  });
});
