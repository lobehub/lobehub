// @vitest-environment node
import { Code, ConnectError } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';
import { agentOperations, agents, messages, taskTopics, topics, users } from '@/database/schemas';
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
    attachCreatorOperation = attachCreatorOperation;
    claimPending = async () => [{ id: 'receipt' }];
    release = vi.fn();
    settle = vi.fn();
  },
}));
vi.mock('./launch', async (original) => ({ ...(await original<object>()), launch: vi.fn() }));

vi.mock('../turn/client', async (original) => ({
  ...(await original<object>()),
  turnClient: () => ({ signal }),
}));

const { attachCreatorOperation, signal } = vi.hoisted(() => ({
  attachCreatorOperation: vi.fn(),
  signal: vi.fn(),
}));
const db = await getTestDB();
const userId = 'user_inside_step';
const agentId = 'agt_inside_step';
const topicId = 'tpc_inside_step';
const prompt = 'Hello';
/** Counted here, because a failed check of the mock prints the whole database. */
const launches = () => vi.mocked(launch).mock.calls.length;
/** Long enough for a start that does not wait to come first. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

/** One step of the previous engine, in a request that goes on for as long as the test. */
const insideStep = <T>(work: () => Promise<T>) =>
  runWithRequestScope(new Request('http://127.0.0.1/'), () =>
    runAsLongWork(() => runWithScheduledWorkScope(work)),
  );

const runTask = async (cancel = false) => {
  const task = await new TaskModel(db, userId).create({
    assigneeAgentId: agentId,
    instruction: 'Build it',
    name: 'Build',
  } as never);
  await new TaskRunnerService(db, userId).runTask({
    onOperationCreated: async () => {
      if (cancel) await new TaskModel(db, userId).updateStatus(task.id, 'canceled');
    },
    taskId: task.id,
  });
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
  'a task': () => runTask(),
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
  attachCreatorOperation.mockReset();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('a turn that a step of the previous engine starts', () => {
  /** `launch` reads this again before it sends anything, and sends nothing for a turn that ended. */
  const statusAtLaunch = () => {
    const statuses: string[] = [];
    vi.mocked(launch).mockImplementation(async (_db, _deployment, { id }) => {
      const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
      statuses.push(row.status!);
    });
    return statuses;
  };

  it.each(Object.entries(starts))('begins while the request goes on: %s', async (_, start) => {
    const seen = statusAtLaunch();
    await insideStep(start);
    await vi.waitFor(() => expect(seen).toEqual(['running']), { timeout: 3000 });
  });

  it('begins once the task has the run on record', async () => {
    // The last write of the task, outside of the transaction that would hold up a start here.
    const { updateHeartbeat } = TaskModel.prototype;
    vi.spyOn(TaskModel.prototype, 'updateHeartbeat').mockImplementation(async function (
      this: TaskModel,
      ...args
    ) {
      await pause();
      expect(launches()).toBe(0);
      return updateHeartbeat.apply(this, args);
    });
    await insideStep(() => runTask());
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 3000 });
    const [run] = await db.select().from(taskTopics).where(eq(taskTopics.userId, userId));
    expect(run.operationId).toBe(vi.mocked(launch).mock.calls[0][2].id);
  });

  it('is stopped before it could begin when its task was canceled meanwhile', async () => {
    const statuses = statusAtLaunch();
    signal.mockRejectedValue(new ConnectError('No such turn', Code.NotFound));
    await expect(insideStep(() => runTask(true))).rejects.toThrow('was canceled');
    await vi.waitFor(() => expect(statuses).toEqual(['interrupted']), { timeout: 3000 });
  });

  it('begins also when the task could not write it down', async () => {
    const statuses = statusAtLaunch();
    vi.spyOn(TaskTopicModel.prototype, 'add').mockRejectedValue(new Error('no database'));
    await expect(insideStep(() => runTask())).rejects.toThrow('no database');
    await vi.waitFor(() => expect(statuses).toEqual(['running']), { timeout: 3000 });
  });

  it('begins once the results it reads are marked as its own', async () => {
    attachCreatorOperation.mockImplementationOnce(async () => {
      await pause();
      expect(launches()).toBe(0);
    });
    await insideStep(starts['the result of a task']);
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(attachCreatorOperation).toHaveBeenCalledOnce();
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
      await pause();
      // The goal has not written yet what it started.
      expect(launches()).toBe(0);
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
    await pause();
    expect(launch).toHaveBeenCalledOnce();
  });
});

describe('a turn that any other request starts', () => {
  it('begins after the response', async () => {
    const app = new Hono().use('*', requestScope()).get('/', async (c) => {
      await message();
      await pause();
      expect(launches()).toBe(0);
      return c.text('ok');
    });
    const response = await app.request('/');
    expect(response.status).toBe(200);
    expect(launches()).toBe(0);
    await response.text();
    await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 3000 });
  });
});
