// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../core/getTestDB';
import { users } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { registerGoalChangeListener } from '../utils/goalChanges';
import { GoalModel } from './goal';
import { GoalGraphModel } from './goalGraph';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'goal-graph-announce-user';
const graphModel = new GoalGraphModel(serverDB, userId);
const options = [
  { id: 'ship', label: 'Ship it' },
  { id: 'hold', label: 'Hold' },
];

let announced: string[] = [];

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  announced = [];
  registerGoalChangeListener((goalId) => announced.push(goalId));
});

afterEach(async () => {
  registerGoalChangeListener(undefined);
  await serverDB.delete(users);
});

const goalWithDecision = async () => {
  const goal = await new GoalModel(serverDB, userId).create({
    subjectType: 'standalone',
    title: 'Announce',
  });
  const node = await graphModel.createNode(goal.id, { kind: 'decision', title: 'Ship?' });
  const decision = await graphModel.createDecision(goal.id, node!.id, {
    authority: 'user',
    options,
    question: 'Ship it?',
  });
  return { decision: decision!, goal };
};

describe('GoalGraphModel change announcements', () => {
  it('announces the goal on every graph write, so views showing it can re-read', async () => {
    const { decision, goal } = await goalWithDecision();
    expect(announced).toEqual([goal.id, goal.id]);

    announced = [];
    await graphModel.updatePendingDecisionOptions(goal.id, decision.id, [options[1]]);
    await graphModel.resolveDecision(goal.id, decision.id, 'hold');
    await graphModel.recordGoalStatus(goal.id, 'running', 'paused', 'held');
    await graphModel.recordGoalUpdate(goal.id, { reason: 'bound to a topic' });

    expect(announced).toEqual([goal.id, goal.id, goal.id, goal.id]);
  });

  it('announces nothing for a write that did not happen', async () => {
    const { decision, goal } = await goalWithDecision();
    await graphModel.resolveDecision(goal.id, decision.id, 'ship');
    announced = [];

    // Already settled: neither write applies.
    await graphModel.resolveDecision(goal.id, decision.id, 'hold');
    await graphModel.updatePendingDecisionOptions(goal.id, decision.id, options);
    await graphModel.recordGoalStatus(goal.id, 'running', 'running');

    expect(announced).toEqual([]);
  });

  it('keeps writing when the listener throws', async () => {
    registerGoalChangeListener(() => {
      throw new Error('gateway down');
    });

    await expect(goalWithDecision()).resolves.toMatchObject({ decision: expect.any(Object) });
  });
});
