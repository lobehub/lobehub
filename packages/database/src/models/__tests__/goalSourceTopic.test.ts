// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, messagePlugins, messages, topics, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { findGoalCreatingTopicId } from '../goalSourceTopic';

const db: LobeChatDatabase = await getTestDB();

const owner = 'goal-topic-owner';
const stranger = 'goal-topic-stranger';
const workspaceId = 'goal-topic-ws';
const agentId = 'goal-topic-agent';
const otherAgentId = 'goal-topic-other-agent';
const topicId = 'goal-topic-topic';
const goalId = 'goal-topic-goal';

/** When the goal was created; the lookup reads 30 minutes back and 10 minutes ahead. */
const createdAt = new Date('2026-12-26T10:00:00.000Z');
const MINUTE = 60_000;

const goal = (overrides: Partial<{ agentId: string | null; createdAt: Date; id: string }> = {}) => ({
  agentId,
  createdAt,
  id: goalId,
  ...overrides,
});

interface PluginCall {
  agentId?: string;
  apiName?: string;
  arguments?: string;
  content?: string;
  createdAt?: Date;
  id: string;
  isDeleted?: boolean;
  state?: Record<string, unknown> | null;
  topicId?: string | null;
  userId?: string;
  workspaceId?: string | null;
}

/** A tool-call message of the goal agent, with its plugin row. */
const seedCall = async (call: PluginCall) => {
  const userId = call.userId ?? owner;
  const callWorkspaceId = call.workspaceId ?? null;

  await db.insert(messages).values({
    agentId: call.agentId ?? agentId,
    content: call.content ?? '',
    createdAt: call.createdAt ?? createdAt,
    id: call.id,
    isDeleted: call.isDeleted ?? false,
    role: 'assistant',
    topicId: call.topicId === undefined ? topicId : call.topicId,
    userId,
    workspaceId: callWorkspaceId,
  });
  await db.insert(messagePlugins).values({
    apiName: call.apiName ?? 'createGoal',
    arguments: call.arguments ?? null,
    id: call.id,
    state: call.state ?? null,
    userId,
    workspaceId: callWorkspaceId,
  });
};

beforeEach(async () => {
  await db.insert(users).values([{ id: owner }, { id: stranger }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: owner, slug: workspaceId });
  await db.insert(agents).values([
    { id: agentId, userId: owner },
    { id: otherAgentId, userId: owner },
  ]);
  await db.insert(topics).values({ agentId, id: topicId, title: 'Goal chat', userId: owner });
});

afterEach(async () => {
  await db.delete(users);
});

describe('findGoalCreatingTopicId', () => {
  it('returns nothing for a goal that names no agent', async () => {
    expect(
      await findGoalCreatingTopicId(db, { userId: owner }, goal({ agentId: null })),
    ).toBeUndefined();
  });

  it('reads the topic from the createGoal call whose state names the goal', async () => {
    await seedCall({ id: 'call-create-goal', state: { goalId } });

    expect(await findGoalCreatingTopicId(db, { userId: owner }, goal())).toBe(topicId);
  });

  it('reads the topic from a create command whose output names the goal', async () => {
    await seedCall({
      apiName: 'runCommand',
      arguments: '{"command":"lh goal create --title ship it"}',
      content: `Goal created: ${goalId}`,
      id: 'call-goal-cli',
      state: {},
    });

    expect(await findGoalCreatingTopicId(db, { userId: owner }, goal())).toBe(topicId);
  });

  it('ignores a call that names another goal', async () => {
    await seedCall({ id: 'call-other-goal', state: { goalId: 'another-goal' } });
    await seedCall({
      apiName: 'runCommand',
      arguments: '{"command":"lh goal create --title ship it"}',
      content: 'Goal created: another-goal',
      id: 'call-other-cli',
      state: {},
    });

    expect(await findGoalCreatingTopicId(db, { userId: owner }, goal())).toBeUndefined();
  });

  it('ignores a call by another agent, one outside the window, and one with no topic', async () => {
    await seedCall({ agentId: otherAgentId, id: 'call-other-agent', state: { goalId } });
    await seedCall({
      createdAt: new Date(createdAt.getTime() - 31 * MINUTE),
      id: 'call-too-early',
      state: { goalId },
    });
    await seedCall({
      createdAt: new Date(createdAt.getTime() + 11 * MINUTE),
      id: 'call-too-late',
      state: { goalId },
    });
    await seedCall({ id: 'call-no-topic', state: { goalId }, topicId: null });

    expect(await findGoalCreatingTopicId(db, { userId: owner }, goal())).toBeUndefined();
  });

  it('ignores a trashed call', async () => {
    await seedCall({ id: 'call-trashed', isDeleted: true, state: { goalId } });

    expect(await findGoalCreatingTopicId(db, { userId: owner }, goal())).toBeUndefined();
  });

  it('keeps to the caller’s own personal messages', async () => {
    await seedCall({ id: 'call-stranger', state: { goalId }, userId: stranger });

    expect(await findGoalCreatingTopicId(db, { userId: owner }, goal())).toBeUndefined();
    expect(await findGoalCreatingTopicId(db, { userId: stranger }, goal())).toBe(topicId);
  });

  it('finds a workspace goal from a member’s call in that workspace', async () => {
    await seedCall({
      id: 'call-workspace',
      state: { goalId },
      userId: stranger,
      workspaceId,
    });

    expect(
      await findGoalCreatingTopicId(db, { userId: owner, workspaceId }, goal()),
    ).toBe(topicId);
    expect(await findGoalCreatingTopicId(db, { userId: owner }, goal())).toBeUndefined();
  });
});
