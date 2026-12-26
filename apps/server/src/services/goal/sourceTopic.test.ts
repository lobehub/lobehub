// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { GoalModel } from '@/database/models/goal';
import { agents, messagePlugins, messages, topics, users } from '@/database/schemas';
import { goalRouter } from '@/server/routers/lambda/goal';

import { GoalService } from './index';
import * as scheduler from './scheduler';

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: () => db }));
vi.mock('@/libs/oidc-provider/access-control', () => ({ assertOIDCUserActive: async () => {} }));
vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    hasAnyPermission = async () => true;
  },
}));

const db = await getTestDB();
const userId = 'goal-source-topic-user';
const otherUserId = 'goal-source-topic-other';
const agentId = 'goal-source-topic-agent';
const topicId = 'tpc_goal_source';
const foreignTopicId = 'tpc_goal_source_foreign';

const service = () => new GoalService(db, userId);
const goalOf = (extra = {}) => new GoalModel(db, userId).create({ agentId, title: 'G', ...extra });

const toolCall = async (
  id: string,
  plugin: { apiName: string; arguments?: string; state?: unknown },
  message: { content?: string; createdAt?: Date; topicId?: string; userId?: string } = {},
) => {
  await db.insert(messages).values({ agentId, id, role: 'tool', topicId, userId, ...message });
  await db.insert(messagePlugins).values({ id, userId: message.userId ?? userId, ...plugin });
};

beforeEach(async () => {
  await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values([
    { agentId, id: topicId, userId },
    { id: foreignTopicId, userId: otherUserId },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, otherUserId));
});

describe('GoalService.sourceTopic', () => {
  it('reads the topic recorded on the goal', async () => {
    const goal = await goalOf({ subjectId: topicId, subjectType: 'topic' });
    expect(await service().sourceTopic(goal.id)).toEqual({ agentId, topicId });
  });

  it('finds the `/goal` call of a goal that recorded no topic', async () => {
    const goal = await goalOf({ subjectType: 'standalone' });
    await toolCall('msg_other_goal', { apiName: 'createGoal', state: { goalId: 'goal_other' } });
    expect(await service().sourceTopic(goal.id)).toBeNull();

    await toolCall('msg_goal', { apiName: 'createGoal', state: { goalId: goal.id } });
    expect(await service().sourceTopic(goal.id)).toEqual({ agentId, topicId });
  });

  it('finds the shell call that created a standalone goal, not one that only viewed it', async () => {
    const goal = await goalOf({ subjectType: 'standalone' });
    const content = `goal: https://app.lobehub.com/goal/${goal.id}`;
    await toolCall(
      'msg_view',
      { apiName: 'runCommand', arguments: JSON.stringify({ command: `lh goal view ${goal.id}` }) },
      { content },
    );
    expect(await service().sourceTopic(goal.id)).toBeNull();

    await toolCall(
      'msg_create',
      { apiName: 'runCommand', arguments: JSON.stringify({ command: 'lh goal create "G"' }) },
      { content },
    );
    expect(await service().sourceTopic(goal.id)).toEqual({ agentId, topicId });
  });

  it('ignores calls far from the creation time and calls of another user', async () => {
    const goal = await goalOf({ subjectType: 'standalone' });
    const plugin = { apiName: 'createGoal', state: { goalId: goal.id } };
    await toolCall('msg_old', plugin, { createdAt: new Date(Date.now() - 24 * 3_600_000) });
    await toolCall('msg_foreign', plugin, { topicId: foreignTopicId, userId: otherUserId });
    expect(await service().sourceTopic(goal.id)).toBeNull();
  });

  it('answers null once the topic is deleted, and refuses a goal of another user', async () => {
    const goal = await goalOf({ subjectId: topicId, subjectType: 'topic' });
    await db.delete(topics).where(eq(topics.id, topicId));
    expect(await service().sourceTopic(goal.id)).toBeNull();
    await expect(new GoalService(db, otherUserId).sourceTopic(goal.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('goal.create topicId', () => {
  it('records an owned topic and leaves out a foreign one', async () => {
    vi.spyOn(scheduler, 'scheduleGoalAdvance').mockResolvedValue(undefined as never);
    const caller = goalRouter.createCaller({ userId } as never);

    const own = await caller.create({ agentId, title: 'Own', topicId });
    expect(own.data.goal).toMatchObject({ subjectId: topicId, subjectType: 'topic' });

    const foreign = await caller.create({ agentId, title: 'Foreign', topicId: foreignTopicId });
    expect(foreign.data.goal).toMatchObject({ subjectId: null, subjectType: 'standalone' });
  });
});
