// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { goalEvents, goals, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { GoalNoteModel } from '../goalNote';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'goal-note-user';
const otherUserId = 'goal-note-other-user';
const model = new GoalNoteModel(serverDB, userId);

const seedGoal = async () => {
  const [goal] = await serverDB.insert(goals).values({ title: 'Watch', userId }).returning();
  return goal.id;
};

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});
afterEach(async () => {
  await serverDB.delete(users);
});

describe('GoalNoteModel', () => {
  it('lists the notes of a goal in the order they were written, without other events', async () => {
    const goalId = await seedGoal();
    await model.create(goalId, 'Budget is 800 now');
    await serverDB.insert(goalEvents).values({
      actorType: 'system',
      entityId: goalId,
      entityType: 'goal',
      eventType: 'updated',
      goalId,
      reason: 'status planning → running',
    });
    await model.create(goalId, 'Morning flights only');

    expect(await model.list(goalId)).toMatchObject([
      { authorUserId: userId, content: 'Budget is 800 now' },
      { authorUserId: userId, content: 'Morning flights only' },
    ]);
  });

  it("neither writes to nor reads another user's goal", async () => {
    const goalId = await seedGoal();
    await model.create(goalId, 'Private');
    const other = new GoalNoteModel(serverDB, otherUserId);

    expect(await other.create(goalId, 'Intrusion')).toBeUndefined();
    expect(await other.list(goalId)).toEqual([]);
    expect(await model.list(goalId)).toHaveLength(1);
  });
});
