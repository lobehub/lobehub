// @vitest-environment node
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { TaskModel } from '@/database/models/task';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { AiAgentService } from '@/server/services/aiAgent';
import * as goals from '@/server/services/goal';
import { advanceGoal } from '@/server/services/goal/advanceGoal';
import { TaskResultBridgeService } from '@/server/services/taskResultBridge';
import { TaskRunnerService } from '@/server/services/taskRunner';
import { startEvidenceSubmission } from '@/server/services/verify/evidenceSubmission';
import { createRepairRunner } from '@/server/services/verify/repairService';
import {
  afterTaskStats,
  drainAfterTasks,
  requestScope,
  runWithRequestScope,
} from '@/server/utils/requestScope';
import {
  flushScheduledWork,
  runAsLongWork,
  runWithScheduledWorkScope,
} from '@/server/utils/scheduleAfterResponse';

import { launch } from './launch';

/**
 * The previous engine runs many steps within one request, and a goal is advanced many times in one.
 * What they start on the Go engine must not wait until that request is over.
 */
vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
});
vi.mock('@/database/core/db-adaptor', async () => {
  const { getTestDB: open } = await import('@/database/core/getTestDB');
  return { getServerDB: open };
});
vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: () => ({ 'existing-topics': 0, 'new-topics': 0 }),
  isAgentRuntimeOpenForNewTopics: async () => true,
  isAgentRuntimeSwitchUnreadable: () => false,
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn(function () {}) }));
vi.mock('@/server/services/taskResultBridge/redisStore', () => ({
  TaskResultCallbackRedisStore: class {
    attachCreatorOperation = vi.fn();
    claimPending = async () => [{ id: 'receipt' }];
    release = vi.fn();
    settle = vi.fn();
  },
}));
vi.mock('./launch', async (original) => ({ ...(await original<object>()), launch: vi.fn() }));

const db = await getTestDB();
const userId = 'user_inside_step';
const agentId = 'agt_inside_step';
const topicId = 'tpc_inside_step';
const prompt = 'Hello';

/** One step of the previous engine, in a request that goes on for as long as the test. */
const insideStep = <T>(work: () => Promise<T>) =>
  runWithRequestScope(new Request('http://127.0.0.1/'), () =>
    runAsLongWork(() => runWithScheduledWorkScope(work)),
  );

const runTask = async () => {
  const task = await new TaskModel(db, userId).create({
    assigneeAgentId: agentId,
    instruction: 'Build it',
    name: 'Build',
  } as never);
  await new TaskRunnerService(db, userId).runTask({ taskId: task.id });
};
const message = () => new AiAgentService(db, userId).execAgent({ agentId, prompt });
/** What a run of the previous engine that is over leaves to check. */
const finished = async () => {
  const [operation] = await db
    .insert(agentOperations)
    .values({ agentId, id: 'op_finished', status: 'done', topicId, userId } as never)
    .returning();
  return operation;
};
const starts: Record<string, () => Promise<unknown>> = {
  'a repair of what a check found': async () => {
    const { id: operationId } = await finished();
    const repair = createRepairRunner({ agentId, db, maxRepairRounds: 1, topicId, userId })!;
    await repair({ failedItemIds: [], instruction: 'Repair it', operationId } as never);
  },
  'the evidence for a check': async () => {
    const operation = await finished();
    await startEvidenceSubmission({
      db,
      deliverable: 'Done',
      goal: prompt,
      operation,
      plan: [],
      userId,
    });
  },
  'a message to another agent': message,
  'a task': runTask,
  'the result of a task': () => new TaskResultBridgeService(db, userId).drain(agentId, topicId),
};

beforeEach(async () => {
  deployGo();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    chatConfig: { newTopicHarness: 'go-v1' },
    id: agentId,
    model: 'gpt-4o',
    provider: 'openai',
    userId,
  });
  await db.insert(topics).values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, userId });
  await db.insert(messages).values({ agentId, content: 'before', role: 'user', topicId, userId });
});
afterEach(async () => {
  await drainAfterTasks();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(launch).mockReset();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('a turn that a step of the previous engine starts', () => {
  it.each(Object.entries(starts))('begins while the request goes on: %s', async (_, start) => {
    const seen: string[] = [];
    vi.mocked(launch).mockImplementation(async (_db, _deployment, { id }) => {
      const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
      seen.push(row.status!);
    });
    await insideStep(start);
    await vi.waitFor(() => expect(seen).toEqual(['running']), { timeout: 3000 });
  });

  it('holds up no step, and the process waits for it when it ends', async () => {
    const launched = Promise.withResolvers<void>();
    vi.mocked(launch).mockReturnValue(launched.promise);
    const { running } = afterTaskStats();
    await insideStep(async () => {
      await message();
      await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 3000 });
      await expect(flushScheduledWork({ timeoutMs: 20 })).resolves.toBe(true);
    });
    expect(afterTaskStats().running).toBe(running + 1);
    launched.resolve();
  });
});

describe('a turn that an advance of a goal starts', () => {
  it('begins while the advance goes on', async () => {
    const thinking = Promise.withResolvers<void>();
    const done = { goalId: 'goal', message: '', outcome: 'waiting_external' } as const;
    const tick = vi.fn<goals.GoalService['tick']>();
    vi.spyOn(goals, 'GoalService').mockImplementation(function () {
      return { tick } as never;
    });
    tick.mockImplementationOnce(async (_, options) => {
      await runTask();
      options!.onDecision!({ effects: [{ type: 'started_run' }] } as never);
      return done;
    });
    tick.mockImplementationOnce(async () => {
      await thinking.promise;
      return done;
    });
    const advanced = runWithRequestScope(new Request('http://127.0.0.1/'), () =>
      advanceGoal({ goalId: 'goal', userId }).then(message),
    );
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(tick).toHaveBeenCalledTimes(2);
    thinking.resolve();
    // What the same request starts once the goal has advanced waits for the response again.
    expect(await advanced).toMatchObject({ success: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(launch).toHaveBeenCalledOnce();
  });
});

describe('a turn that any other request starts', () => {
  it('begins after the response', async () => {
    const app = new Hono().use('*', requestScope()).get('/', async (c) => {
      await message();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(launch).not.toHaveBeenCalled();
      return c.text('ok');
    });
    const response = await app.request('/');
    expect(response.status).toBe(200);
    expect(launch).not.toHaveBeenCalled();
    await response.text();
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 3000 });
  });
});
