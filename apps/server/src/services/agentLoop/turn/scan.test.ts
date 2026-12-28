// @vitest-environment node
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, workspaces } from '@/database/schemas';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, deployment, ids, seed } from '../host/host.testHelper';
import { scanTurns, workingTurns } from './scan';
import { fakeTurn } from './turn.testHelper';

const meter = vi.hoisted(() => ({ renew: vi.fn(), renewWorkspace: vi.fn(), signal: vi.fn() }));
vi.mock('@/business/server/agent-run/runConcurrency', async (original) => ({
  ...(await original<object>()),
  renewAgentRunSlot: meter.renew,
}));
vi.mock('@/business/server/agent-run/workspaceRunConcurrency', async (original) => ({
  ...(await original<object>()),
  renewWorkspaceAgentRunSlot: meter.renewWorkspace,
}));
vi.mock('../../agentRuntime/runMeterReport', async (original) => ({
  ...(await original<object>()),
  signalRunMeter: meter.signal,
}));

const db = await getTestDB();
const minute = 60_000;
const deploymentId = deployment.AGENT_RUNTIME_DEPLOYMENT_ID;

type Row = Partial<typeof agentOperations.$inferInsert>;
const add = (name: string, ageMinutes: number, loop: object, values: Row = {}) =>
  db.insert(agentOperations).values({
    createdAt: new Date(Date.now() - ageMinutes * minute),
    id: `op_1798459200000_agt_a_tpc_${name}_go_0123456789abcdef`,
    metadata: { loop: { deploymentId, ...loop } } as never,
    status: 'running',
    userId: ids.user,
    ...values,
  });
const waiting = { ask: 'sealed' };
const working = { ask: 'sealed', epoch: 1 };
const unreported = { commitId: 'unstarted', unreported: true };
const ended = (minutesAgo: number): Row => ({
  completedAt: new Date(Date.now() - minutesAgo * minute),
  status: 'interrupted',
});

const setup = () => {
  const { report, store } = fakeTurn(db);
  const restart = vi.fn(async (_turnId: string) => {});
  return { report, restart, scan: () => scanTurns({ db, deploymentId, report, restart, store }) };
};

beforeEach(async () => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await seed(db, { operation: { status: 'done' } });
});
afterAll(() => clean(db));

describe('running turns', () => {
  it('keeps the place and the meter of every turn the engine has', async () => {
    await add('parent', 30, working, { status: 'waiting_for_async_tool' });
    await add(
      'child',
      20,
      { ...working, epoch: 3 },
      { parentOperationId: 'op_1798459200000_agt_a_tpc_parent_go_0123456789abcdef' },
    );
    await add('alone', 10, working);
    await add('waiting', 10, waiting);
    await add('parked', 10, working, { status: 'waiting_for_human' });
    await add('elsewhere', 10, { ...working, deploymentId: 'other' });
    await add('legacy', 10, working, { id: 'op_legacy' });

    await setup().scan();
    expect(meter.renew.mock.calls.sort()).toEqual([
      [ids.user, 'op_1798459200000_agt_a_tpc_alone_go_0123456789abcdef'],
      [ids.user, 'op_1798459200000_agt_a_tpc_parent_go_0123456789abcdef'],
    ]);
    // One of them may wait by now. Saying that it works would measure its wait.
    expect(meter.signal.mock.calls.map(([params]) => params)).toStrictEqual([
      {
        operationId: 'op_1798459200000_agt_a_tpc_child_go_0123456789abcdef',
        userId: ids.user,
      },
      {
        operationId: 'op_1798459200000_agt_a_tpc_alone_go_0123456789abcdef',
        userId: ids.user,
      },
    ]);
  });

  it('reaches turns beyond the first page, also those accepted at the same time', async () => {
    const createdAt = sql`now() - interval '1 minute 0.000123 seconds'`;
    await db.insert(agentOperations).values(
      Array.from({ length: 501 }, (_, index) => ({
        createdAt: createdAt as never,
        id: `op_1798459200000_agt_a_tpc_b_go_${String(index).padStart(16, '0')}`,
        metadata: { loop: { deploymentId, ...working } } as never,
        status: 'running' as const,
        userId: ids.user,
      })),
    );
    expect(await workingTurns(db, deploymentId)).toHaveLength(500);
    await setup().scan();
    expect(new Set(meter.renew.mock.calls.map(([, id]) => id)).size).toBe(501);
    expect(meter.renew).toHaveBeenCalledTimes(501);
  });

  it('keeps the place in the Workspace of the turn', async () => {
    const workspaceId = 'ws_scan';
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Test', primaryOwnerId: ids.user, slug: workspaceId });
    try {
      await add('shared', 10, working, { workspaceId });
      await setup().scan();
      expect(meter.renewWorkspace).toHaveBeenCalledWith(
        workspaceId,
        'op_1798459200000_agt_a_tpc_shared_go_0123456789abcdef',
        undefined,
      );
      expect(meter.renew).not.toHaveBeenCalled();
    } finally {
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    }
  });

  it('does the rest when a renewal fails', async () => {
    await add('a', 10, working);
    await add('b', 9, working);
    meter.renew.mockRejectedValue(new Error('redis'));
    await setup().scan();
    expect(meter.renew).toHaveBeenCalledTimes(2);
    expect(meter.signal).toHaveBeenCalledTimes(2);
  });
});

describe('turns nobody started', () => {
  it('starts them again, whichever fails', async () => {
    await add('lost', 5, waiting);
    await add('lost2', 4, waiting);
    await add('fresh', 1, waiting);
    await add('started', 5, working);
    await add('elsewhere', 5, { ...waiting, deploymentId: 'other' });
    await add('previous', 5, {});
    await add('stopped', 5, waiting, ended(1));
    const { restart, scan } = setup();
    restart.mockRejectedValueOnce(new Error('engine away'));
    await scan();
    expect(restart.mock.calls).toEqual([
      ['op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef'],
      ['op_1798459200000_agt_a_tpc_lost2_go_0123456789abcdef'],
    ]);
  });
});

describe('ends nobody heard of', () => {
  it('reports them until it succeeds', async () => {
    await add('unheard', 9, unreported, ended(5));
    await add('ending', 9, unreported, ended(0));
    await add('heard', 9, { commitId: 'unstarted' }, ended(5));
    const { report, scan } = setup();
    report.mockRejectedValueOnce(new Error('hook away'));
    await scan();
    expect(report).toHaveBeenCalledTimes(1);

    const second = setup();
    await second.scan();
    expect(second.report.mock.calls.map(([event]) => event.eventId)).toEqual([
      'op_1798459200000_agt_a_tpc_unheard_go_0123456789abcdef/finished',
    ]);
    const third = setup();
    await third.scan();
    expect(third.report).not.toHaveBeenCalled();
    const [row] = await db
      .select()
      .from(agentOperations)
      .where(
        inArray(agentOperations.id, ['op_1798459200000_agt_a_tpc_unheard_go_0123456789abcdef']),
      );
    expect(row.metadata?.loop).toEqual({ commitId: 'unstarted', deploymentId });
  });
});

it('is done by one server a minute', async () => {
  await add('lost', 5, waiting);
  const { restart, scan } = setup();
  await Promise.all([scan(), scan(), scan()]);
  expect(restart).toHaveBeenCalledTimes(1);
});
