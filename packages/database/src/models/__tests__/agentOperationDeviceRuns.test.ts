// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, users, workspaces } from '../../schemas';
import { countRunningByDevice } from '../agentOperationDeviceRuns';

const db = await getTestDB();
const me = 'device-runs-me';
const mate = 'device-runs-mate';
const workspaceId = 'device-runs-ws';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

const route = (deviceId: string, deviceWorkspaceId?: string) => ({
  heteroDeviceRoute: { deviceId, deviceWorkspaceId },
});
const counts = (runs: Awaited<ReturnType<typeof countRunningByDevice>>) =>
  Object.fromEntries([...runs].map(([deviceId, { runs }]) => [deviceId, runs]));

beforeAll(async () => {
  await db.insert(users).values([{ id: me }, { id: mate }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'W', primaryOwnerId: me, slug: workspaceId });
  await db.insert(agentOperations).values([
    {
      createdAt: minutesAgo(30),
      id: 'dr-shared-mate',
      metadata: route('shared', workspaceId),
      status: 'running',
      userId: mate,
      workspaceId,
    },
    {
      createdAt: minutesAgo(20),
      id: 'dr-shared-me',
      metadata: route('shared', workspaceId),
      status: 'running',
      userId: me,
      workspaceId,
    },
    {
      createdAt: minutesAgo(10),
      // Its process sits on `shared`, its commands run on `studio`.
      id: 'dr-moved',
      metadata: {
        ...route('shared', workspaceId),
        heteroHand: { deviceId: 'studio', mode: 'local-system' },
      },
      status: 'running',
      userId: me,
      workspaceId,
    },
    {
      createdAt: minutesAgo(5),
      id: 'dr-personal',
      metadata: route('laptop'),
      status: 'running',
      userId: me,
    },
    {
      createdAt: minutesAgo(5),
      id: 'dr-mate-personal',
      metadata: route('mate-laptop'),
      status: 'running',
      userId: mate,
    },
    {
      createdAt: minutesAgo(5),
      id: 'dr-done',
      metadata: route('shared', workspaceId),
      status: 'done',
      userId: me,
      workspaceId,
    },
    {
      createdAt: minutesAgo(26 * 60),
      id: 'dr-lost',
      metadata: route('shared', workspaceId),
      status: 'running',
      userId: me,
      workspaceId,
    },
    {
      createdAt: minutesAgo(5),
      id: 'dr-native',
      metadata: {},
      status: 'running',
      userId: me,
      workspaceId,
    },
  ]);
});

afterAll(async () => {
  await db.delete(agentOperations).where(inArray(agentOperations.userId, [me, mate]));
  await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId]));
  await db.delete(users).where(inArray(users.id, [me, mate]));
});

describe('countRunningByDevice', () => {
  it("counts everyone's workspace runs plus the caller's own, where their commands execute", async () => {
    const runs = await countRunningByDevice(db, { userId: me, workspaceId });
    expect(counts(runs)).toEqual({ laptop: 1, shared: 2, studio: 1 });
    // Where to ask for its load: a shared device lives in the workspace's pool.
    expect(runs.get('shared')?.workspaceId).toBe(workspaceId);
    expect(runs.get('laptop')?.workspaceId).toBeUndefined();
  });

  it("does not count a workspace's or another member's runs in personal scope", async () => {
    const runs = await countRunningByDevice(db, { userId: mate });
    expect(counts(runs)).toEqual({ 'mate-laptop': 1, 'shared': 1 });
  });

  it('counts only the runs that started before the given one', async () => {
    const runs = await countRunningByDevice(
      db,
      { userId: me, workspaceId },
      { startedBefore: 'dr-shared-me' },
    );
    expect(counts(runs)).toEqual({ shared: 1 });
  });
});
