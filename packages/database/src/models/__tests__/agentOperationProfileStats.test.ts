// @vitest-environment node
import dayjs from 'dayjs';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, agents, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { getAgentProfileStats } from '../agentOperationProfileStats';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'profile-stats-test-user';
const otherUserId = 'profile-stats-test-other-user';
const agentId = 'profile-stats-agent';
const otherAgentId = 'profile-stats-other-agent';

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(agents).values([
    { id: agentId, userId },
    { id: otherAgentId, userId },
  ]);
});

afterEach(async () => {
  await serverDB
    .delete(agentOperations)
    .where(inArray(agentOperations.userId, [userId, otherUserId]));
  await serverDB.delete(agents).where(inArray(agents.id, [agentId, otherAgentId]));
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

const at = (daysAgo: number, hour = 10, minute = 0) =>
  dayjs().subtract(daysAgo, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate();

describe('getAgentProfileStats', () => {
  it('counts root runs of the agent and leaves children, other agents and other users out', async () => {
    await serverDB.insert(agentOperations).values([
      // Delivered, 10 minutes, 1 000 tokens (its child's 200 already rolled in).
      {
        agentId,
        completedAt: at(2, 10, 10),
        createdAt: at(2),
        id: 'op-root-1',
        startedAt: at(2),
        status: 'done',
        totalTokens: 1000,
        userId,
      },
      // Child of op-root-1: rolled up into the root, must not be counted again.
      {
        agentId,
        completedAt: at(2, 10, 5),
        createdAt: at(2),
        id: 'op-child-1',
        parentOperationId: 'op-root-1',
        startedAt: at(2),
        status: 'done',
        totalTokens: 200,
        userId,
      },
      // Delivered, 50 minutes wall clock of which 30 were waiting for a person.
      {
        agentId,
        completedAt: at(1, 10, 50),
        createdAt: at(1),
        humanWaitingTimeMs: 30 * 60 * 1000,
        id: 'op-root-2',
        startedAt: at(1),
        status: 'done',
        totalTokens: 3000,
        userId,
      },
      // Failed: its tokens were spent, but it is no delivered task.
      {
        agentId,
        completedAt: at(1, 11),
        createdAt: at(1),
        id: 'op-root-error',
        startedAt: at(1),
        status: 'error',
        totalTokens: 500,
        userId,
      },
      // Still running: no usage yet.
      {
        agentId,
        createdAt: at(0),
        id: 'op-root-running',
        startedAt: at(0),
        status: 'running',
        userId,
      },
      // Older than a year: in the lifetime total, not on the heatmap.
      {
        agentId,
        completedAt: at(400, 10, 2),
        createdAt: at(400),
        id: 'op-root-old',
        startedAt: at(400),
        status: 'done',
        totalTokens: 6000,
        userId,
      },
      // Another agent of the same user.
      {
        agentId: otherAgentId,
        completedAt: at(1, 12),
        createdAt: at(1),
        id: 'op-other-agent',
        startedAt: at(1),
        status: 'done',
        totalTokens: 99_999,
        userId,
      },
      // Another user's run of an agent with the same id.
      {
        agentId,
        completedAt: at(1, 12),
        createdAt: at(1),
        id: 'op-other-user',
        startedAt: at(1),
        status: 'done',
        totalTokens: 77_777,
        userId: otherUserId,
      },
    ]);

    const stats = await getAgentProfileStats(serverDB, { userId }, agentId);

    expect(stats.totalTokens).toBe(1000 + 3000 + 500 + 6000);
    expect(stats.deliveredTasks).toBe(3);
    expect(stats.avgTokens).toBe(Math.round((1000 + 3000 + 6000) / 3));
    // 10 min, 50 - 30 = 20 min, 2 min: the median is 10 min, where the mean would be ~10.7
    expect(stats.medianDurationMs).toBe(10 * 60 * 1000);
    expect(stats.daily).toEqual([
      { date: dayjs(at(2)).format('YYYY-MM-DD'), tokens: 1000 },
      { date: dayjs(at(1)).format('YYYY-MM-DD'), tokens: 3500 },
    ]);
  });

  describe('in a team workspace', () => {
    const wsId = 'profile-stats-ws';
    const privateAgentId = 'profile-stats-private-agent';
    const publicAgentId = 'profile-stats-public-agent';

    beforeEach(async () => {
      await serverDB
        .insert(workspaces)
        .values({ id: wsId, name: 'stats ws', primaryOwnerId: userId, slug: 'profile-stats-ws' });
      await serverDB.insert(agents).values([
        { id: privateAgentId, userId, visibility: 'private', workspaceId: wsId },
        { id: publicAgentId, userId, visibility: 'public', workspaceId: wsId },
      ]);
      await serverDB.insert(agentOperations).values(
        [privateAgentId, publicAgentId].map((id) => ({
          agentId: id,
          completedAt: at(1, 10, 10),
          createdAt: at(1),
          id: `op-${id}`,
          startedAt: at(1),
          status: 'done' as const,
          totalTokens: 1234,
          userId,
          workspaceId: wsId,
        })),
      );
    });

    afterEach(async () => {
      await serverDB.delete(agentOperations).where(eq(agentOperations.workspaceId, wsId));
      await serverDB.delete(agents).where(inArray(agents.id, [privateAgentId, publicAgentId]));
      await serverDB.delete(workspaces).where(eq(workspaces.id, wsId));
    });

    it("hides a teammate's private agent but shows it to its creator", async () => {
      const asTeammate = await getAgentProfileStats(
        serverDB,
        { userId: otherUserId, workspaceId: wsId },
        privateAgentId,
      );
      expect(asTeammate.totalTokens).toBe(0);
      expect(asTeammate.deliveredTasks).toBe(0);
      expect(asTeammate.daily).toEqual([]);

      const asCreator = await getAgentProfileStats(
        serverDB,
        { userId, workspaceId: wsId },
        privateAgentId,
      );
      expect(asCreator.totalTokens).toBe(1234);
    });

    it('shows a public agent to every member', async () => {
      const asTeammate = await getAgentProfileStats(
        serverDB,
        { userId: otherUserId, workspaceId: wsId },
        publicAgentId,
      );
      expect(asTeammate.totalTokens).toBe(1234);
      expect(asTeammate.deliveredTasks).toBe(1);
    });
  });

  it('returns zeros and null per-task figures for an agent that never ran', async () => {
    const stats = await getAgentProfileStats(serverDB, { userId }, agentId);

    expect(stats).toEqual({
      avgTokens: null,
      daily: [],
      deliveredTasks: 0,
      medianDurationMs: null,
      totalTokens: 0,
    });
  });
});
