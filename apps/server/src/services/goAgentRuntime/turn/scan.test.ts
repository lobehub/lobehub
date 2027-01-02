// @vitest-environment node
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messagePlugins, workspaces } from '@/database/schemas';
import { type HostStores, hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, deployment, ids, seed } from '../host/host.testHelper';
import { scanTurns, workingTurns } from './scan';
import { fakeTurn } from './turn.testHelper';
import type { UntoldEnd } from './untoldEnds';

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
const add = (name: string, ageMinutes: number, turn: object, values: Row = {}) =>
  db.insert(agentOperations).values({
    createdAt: new Date(Date.now() - ageMinutes * minute),
    id: `op_1798459200000_agt_a_tpc_${name}_go_0123456789abcdef`,
    metadata: { turn: { deploymentId, ...turn } } as never,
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

const setup = (kept?: HostStores) => {
  const { report, stores } = fakeTurn(db, undefined, kept);
  const restart = vi.fn(async (_turnId: string) => {});
  const tellEnd = vi.fn(async (_end: UntoldEnd) => {});
  const scan = () => scanTurns({ db, deploymentId, report, restart, stores, tellEnd });
  return { report, restart, scan, tellEnd };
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
        metadata: { turn: { deploymentId, ...working } } as never,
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
    expect(row.metadata?.turn).toEqual({ commitId: 'unstarted', deploymentId });
  });
});

it('is done by one server a minute', async () => {
  await add('lost', 5, waiting);
  const { restart, scan } = setup();
  await Promise.all([scan(), scan(), scan()]);
  expect(restart).toHaveBeenCalledTimes(1);
});

it('tells again how a child ended, once', async () => {
  const child = 'op_1798459200000_agt_a_tpc_scan_external';
  const parent = 'op_1798459200000_agt_a_tpc_asks_go_0123456789abcdef';
  const body = { parentOperationId: parent, threadId: 'thread', toolMessageId: ids.tool };
  const hook = { id: 'sub-agent-bridge', type: 'onComplete', webhook: { body, url: '/' } };
  await add('asks', 9, working, { status: 'waiting_for_async_tool' });
  await db
    .update(messagePlugins)
    .set({ state: { status: 'pending' } })
    .where(eq(messagePlugins.id, ids.tool));
  await add(
    'unused',
    9,
    {},
    {
      ...ended(6),
      id: child,
      metadata: { _hooks: [hook] } as never,
      parentOperationId: parent,
    },
  );

  const { scan, tellEnd } = setup();
  await scan();
  expect(tellEnd.mock.calls).toEqual([
    [expect.objectContaining({ bridge: { ...body, operationId: child, reason: 'interrupted' } })],
  ]);
});

describe('which server scans', () => {
  /** What the three versions ask, of which two are there during a deployment. */
  const stores = () => {
    const [main, engine] = [memoryStore(), memoryStore()];
    return { last: hostStores(main), next: hostStores(engine), now: hostStores(main, engine) };
  };
  type Version = keyof ReturnType<typeof stores>;
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it.each<[Version, Version]>([
    ['last', 'now'],
    ['now', 'last'],
    ['now', 'now'],
    ['now', 'next'],
    ['next', 'now'],
  ])('is one a minute, with one of the version %s before one of %s', async (first, second) => {
    await add('lost', 5, waiting);
    const kept = stores();
    for (let scans = 1; scans <= 3; scans++) {
      const servers = [setup(kept[first]), setup(kept[second])];
      for (const { scan } of servers) await scan();
      expect(servers.map(({ restart }) => restart.mock.calls.length)).toEqual([1, 0]);
      vi.advanceTimersByTime(minute);
    }
  });

  it('is one of this version at once, when the claims of the last scan end one after another', async () => {
    await add('lost', 5, waiting);
    const [main, engine] = [memoryStore(), memoryStore()];
    const late = async (...args: Parameters<typeof engine.setNew>) => {
      vi.advanceTimersByTime(300);
      return engine.setNew(...args);
    };
    const { restart, scan } = setup(hostStores(main, { ...engine, setNew: late }));
    await scan();
    vi.advanceTimersByTime(minute - 300);
    await scan();
    expect(restart).toHaveBeenCalledTimes(2);
  });

  it('is one a minute as well when both are the same Redis', async () => {
    await add('lost', 5, waiting);
    const main = memoryStore();
    for (let scans = 1; scans <= 3; scans++) {
      const servers = [setup(hostStores(main, main)), setup(hostStores(main, main))];
      await Promise.all(servers.map(({ scan }) => scan()));
      expect(servers.map(({ restart }) => restart.mock.calls.length).sort()).toEqual([0, 1]);
      vi.advanceTimersByTime(minute);
    }
  });

  it('is still one when the Redis of the engine does not answer', async () => {
    await add('lost', 5, waiting);
    const away = { ...memoryStore(), setNew: () => Promise.reject(new Error('away')) };
    const main = memoryStore();
    const servers = [setup(hostStores(main, away)), setup(hostStores(main, away))];
    for (const { scan } of servers) await scan();
    expect(servers.map(({ restart }) => restart.mock.calls.length)).toEqual([1, 0]);
  });
});
