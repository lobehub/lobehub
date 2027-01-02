// @vitest-environment node
import { GOAL_ACCEPTANCE_TASK_TITLE } from '@lobechat/const/goal';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { GoalModel } from '@/database/models/goal';
import { TaskModel } from '@/database/models/task';
import {
  agentOperations,
  agents,
  briefs,
  goalEdges,
  goalEvents,
  goalNodeDecisions,
  goalNodes,
  goals,
  messages,
  tasks,
  topics,
  users,
} from '@/database/schemas';
import { AiAgentService } from '@/server/services/aiAgent';

import { GoalService } from './index';
import { GoalManagerService } from './manager';
import type { GoalPlan } from './manager/planSchema';
import { GoalOwnerInputService } from './ownerInput';
import { DEFAULT_MANAGER_MAX_TURNS, MANAGER_TURN_WINDOW_MS } from './recoveryPolicy';
import * as scheduler from './scheduler';
import { GoalWaitService } from './wait';

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: () => db }));

const db = await getTestDB();
const userId = 'long-watch-user';
const agentId = 'long-watch-agent';
const HOUR = 3600_000;
let seq = 0;
let clock = 0;

const service = () => new GoalService(db, userId);
const owner = () => new GoalOwnerInputService(db, userId);
const ops = () => new AgentOperationModel(db, userId);
const goalOf = async (id: string) => (await new GoalModel(db, userId).findById(id))!;
const stateOf = async (id: string) => (await goalOf(id)).config!.managerState!;
const prompts = () =>
  vi.mocked(AiAgentService.prototype.execAgent).mock.calls.map(([params]) => params.prompt!);

/** Move the process clock; rows the database stamps keep real time. */
const pass = (ms: number) => {
  clock += ms;
};

beforeEach(async () => {
  clock = 0;
  const realNow = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clock);
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  vi.spyOn(scheduler, 'scheduleGoalAdvance').mockResolvedValue();
  vi.spyOn(AiAgentService.prototype, 'execAgent').mockImplementation(async (params) => {
    const operationId = `op-watch-${++seq}`;
    // A planning turn runs in the Goal's own topic; a Task run opens one.
    let topicId = params.appContext?.topicId;
    if (!topicId) {
      topicId = `tpc-watch-${seq}`;
      await db.insert(topics).values({ agentId, id: topicId, userId });
    }
    await ops().recordStart({
      agentId: params.agentId,
      appContext: { sourceMessageId: params.clientIds?.userMessageId },
      operationId,
      topicId,
    });
    return { operationId, success: true, topicId } as any;
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of [
    briefs,
    goalNodeDecisions,
    goalEdges,
    goalEvents,
    goalNodes,
    goals,
    agentOperations,
    messages,
    topics,
    tasks,
    agents,
    users,
  ])
    await db.delete(table);
});

/** What the server does on every event: tick until the Goal waits on something else. */
const advance = async (id: string) => {
  for (let i = 0; i < 10; i++) {
    const { outcome } = await service().tick(id);
    if (outcome !== 'advanced') return outcome;
  }
  throw new Error('The Goal never settled');
};

const watch = async (maxTurns?: number) => {
  const graph = await service().create({
    config: { manager: { maxTurns } },
    createdByAgentId: agentId,
    requirement: 'Buy a ticket to Beijing below 1000',
    title: 'Watch the price of flights to Beijing',
  });
  const { supervision: _supervision, ...config } = (await goalOf(graph.goal.id)).config!;
  await db.update(goals).set({ config }).where(eq(goals.id, graph.goal.id));
  await service().tick(graph.goal.id);
  return graph.goal.id;
};
/** The main Agent commits `plan` on its current turn and exits. */
const answer = async (id: string, plan: GoalPlan) => {
  const state = await stateOf(id);
  await new GoalManagerService(db, userId).submit(id, state.token, state.operationId!, plan);
  await ops().recordCompletion(state.operationId!, { status: 'done' });
  await advance(id);
};
const wait = (ms = HOUR): GoalPlan => ({
  action: 'wait',
  event: { key: 'price', type: 'price.low' },
  reason: 'Price is above the line',
  until: new Date(Date.now() + ms).toISOString(),
});
const ask = (expiresInMs?: number): GoalPlan => ({
  action: 'escalate',
  ask: {
    options: [
      { id: 'buy', label: 'Buy it' },
      { id: 'hold', label: 'Keep watching' },
    ],
    question: 'It is 950 now. Buy it?',
    ...(expiresInMs && { expiresAt: new Date(Date.now() + expiresInMs).toISOString() }),
  },
  reason: 'The price crossed the line',
});
const pending = async (id: string) =>
  (await service().graph(id)).decisions.filter((d) => d.status === 'pending');

describe('turn limit of a Goal that keeps watching', () => {
  /** Put the Goal where it would be after `turns` turns whose count began `age` ago. */
  const spend = async (id: string, turns: number, age: number) => {
    const goal = await goalOf(id);
    await db
      .update(goals)
      .set({
        config: {
          ...goal.config,
          managerState: {
            ...goal.config!.managerState!,
            turns,
            turnWindow: { from: new Date(Date.now() - age).toISOString(), turns: 0 },
          },
        },
      })
      .where(eq(goals.id, id));
  };
  const wakeByTimer = async (id: string) => {
    pass(2 * HOUR);
    await advance(id);
  };

  it('starts the default limit over after a day instead of pausing for good', async () => {
    const id = await watch();
    await answer(id, wait());
    await spend(id, DEFAULT_MANAGER_MAX_TURNS, MANAGER_TURN_WINDOW_MS);
    await wakeByTimer(id);

    expect((await goalOf(id)).status).toBe('running');
    expect((await stateOf(id)).turns).toBe(DEFAULT_MANAGER_MAX_TURNS + 1);
    expect(prompts().at(-1)).toContain(`maxTurns="${DEFAULT_MANAGER_MAX_TURNS}"`);
    expect(prompts().at(-1)).toContain('turn="1"');
  });

  it('still stops one that spends the whole limit within a day', async () => {
    const id = await watch();
    await answer(id, wait());
    await spend(id, DEFAULT_MANAGER_MAX_TURNS, HOUR);
    await wakeByTimer(id);

    expect((await goalOf(id)).status).toBe('paused');
    expect(prompts()).toHaveLength(1);
  });

  it('keeps a limit the owner set as a total', async () => {
    const id = await watch(4);
    await answer(id, wait());
    await spend(id, 4, 30 * MANAGER_TURN_WINDOW_MS);
    await wakeByTimer(id);

    expect((await goalOf(id)).status).toBe('paused');
  });
});

describe('a question nobody answered', () => {
  it('is withdrawn at its expiry and the next turn plans from current evidence', async () => {
    const id = await watch();
    await answer(id, ask(2 * HOUR));
    expect((await goalOf(id)).status).toBe('review');
    expect(
      vi
        .mocked(scheduler.scheduleGoalAdvance)
        .mock.calls.some(
          ([input]) => input.trigger === 'wake' && Math.abs(input.delay! - 7200) <= 2,
        ),
    ).toBe(true);
    await advance(id);
    expect(await pending(id)).toHaveLength(1);

    pass(2 * HOUR + 1000);
    await advance(id);

    expect(await pending(id)).toHaveLength(0);
    expect((await goalOf(id)).status).toBe('running');
    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]).toContain('It is 950 now. Buy it?" expired without an answer');
    // The inbox card goes with the question it asked.
    const cards = await db.select().from(briefs);
    expect(cards).toHaveLength(1);
    expect(cards[0].resolvedAt).not.toBeNull();
  });

  it('waits for its answer when it has no expiry', async () => {
    const id = await watch();
    await answer(id, ask());
    pass(30 * 24 * HOUR);
    await advance(id);
    expect(await pending(id)).toHaveLength(1);
    expect(prompts()).toHaveLength(1);
  });

  it('keeps an answer that arrived before the expiry was handled', async () => {
    const id = await watch();
    await answer(id, ask(HOUR));
    const [decision] = await pending(id);
    pass(2 * HOUR);
    await service().decide(id, decision.id, 'buy');
    await advance(id);
    expect((await service().graph(id)).decisions[0]).toMatchObject({
      resolvedOptionId: 'buy',
      status: 'resolved',
    });
    expect(prompts()[1]).not.toContain('expired without an answer');
  });

  it('refuses an expiry in the past', async () => {
    const id = await watch();
    await expect(answer(id, ask(-1000))).rejects.toThrow('ask.expiresAt must be in the future');
  });
});

describe('the owner changing course', () => {
  it('wakes a waiting Goal with what was written', async () => {
    const id = await watch();
    await answer(id, wait(24 * HOUR));
    expect(await owner().note(id, 'My budget is 800 now')).toBe('woken');
    await advance(id);

    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]).toContain('My budget is 800 now');
    expect(prompts()[1]).toMatch(/<feedback author="user" new="true" updatedAt=/);
  });

  it('replaces an open question of the main Agent', async () => {
    const id = await watch();
    await answer(id, ask());
    expect(await owner().note(id, 'Too expensive, my budget is 800')).toBe('woken');
    await advance(id);

    expect(await pending(id)).toHaveLength(0);
    expect((await goalOf(id)).status).toBe('running');
    expect(prompts()[1]).toContain('Too expensive, my budget is 800');
  });

  it('refuses a plan written without the note, then shows it to the next turn', async () => {
    const id = await watch();
    expect(await owner().note(id, 'Morning flights only')).toBe('queued');
    await expect(answer(id, wait())).rejects.toThrow('feedback changed');
    await ops().recordCompletion((await stateOf(id)).operationId!, { status: 'done' });
    await advance(id);
    expect(prompts()[1]).toContain('Morning flights only');
  });

  it('keeps the note of a paused Goal for when it is resumed', async () => {
    const id = await watch();
    await answer(id, wait());
    await service().pause(id);
    expect(await owner().note(id, 'Look at trains too')).toBe('stopped');
    await advance(id);
    expect(prompts()).toHaveLength(1);
    pass(2 * HOUR);
    await service().resume(id);
    await advance(id);
    expect(prompts()[1]).toContain('Look at trains too');
  });

  it('plans again when the requirement of a waiting Goal changes, and only then', async () => {
    const id = await watch();
    await answer(id, wait(24 * HOUR));
    await service().updateRequirement(id, 'Buy a ticket to Beijing below 1000');
    expect((await stateOf(id)).wait?.wake).toBeUndefined();
    await service().updateRequirement(id, 'Buy a ticket to Shanghai below 800');
    await advance(id);
    expect(prompts()[1]).toContain('Buy a ticket to Shanghai below 800');
  });

  it('refuses a Goal that has ended or belongs to someone else', async () => {
    const id = await watch();
    await expect(new GoalOwnerInputService(db, 'someone').note(id, 'Hi')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await db.update(goals).set({ status: 'achieved' }).where(eq(goals.id, id));
    await expect(owner().note(id, 'Hi')).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('from watching to done', () => {
  it('stays quiet, asks again at the new price, buys once approved, and ends', async () => {
    const id = await watch();
    await answer(id, wait());
    for (let i = 0; i < 5; i++) expect(await advance(id)).toBe('waiting_external');
    expect(prompts()).toHaveLength(1);

    // The price crosses the line.
    await new GoalWaitService(db, userId).deliver(id, {
      eventId: 'price-950',
      key: 'price',
      summary: 'Price is 950',
      type: 'price.low',
      waitToken: (await stateOf(id)).token,
    });
    await advance(id);
    expect(prompts()[1]).toContain('Price is 950');
    await answer(id, ask(HOUR));

    // Nobody answers; the offer goes stale and is asked again.
    pass(2 * HOUR);
    await advance(id);
    await answer(id, ask(HOUR));
    const [decision] = await pending(id);
    await service().decide(id, decision.id, 'buy');
    await advance(id);
    expect(prompts()).toHaveLength(4);

    await answer(id, {
      action: 'tasks',
      reason: 'The owner approved the purchase',
      tasks: [{ description: 'Buy the approved flight', title: 'Buy the ticket' }],
    });
    const finish = async (title: string) => {
      const node = (await service().graph(id)).nodes.find((n) => n.title === title)!;
      await new TaskModel(db, userId).updateStatus(node.taskId!, 'completed');
      return advance(id);
    };
    await finish('Buy the ticket');
    await answer(id, { action: 'verify', reason: 'The ticket is bought' });
    expect(await finish(GOAL_ACCEPTANCE_TASK_TITLE)).toBe('achieved');
    expect((await goalOf(id)).status).toBe('achieved');
  });
});
