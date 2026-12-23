import './recoveryMocks.testHelper';

import { create, toBinary } from '@bufbuild/protobuf';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { notifyAgentRunCompleted } from '@/business/server/agent-run/notifyAgentRunCompleted';
import { analyzeOperation } from '@/business/server/operationAnalysis';
import { TaskModel } from '@/database/models/task';
import { VerifyRunModel } from '@/database/models/verifyRun';
import { WorkModel } from '@/database/models/work';
import { agentOperations, messages, verifyRuns } from '@/database/schemas';
import { ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import {
  CommitRequestSchema,
  ModelResultSchema,
  RunRecordSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { after, afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { hookDispatcher } from '../agentRuntime/hooks';
import { runVerifyOnCompletion } from '../verify/lifecycle';
import { readTool } from './execution/toolRequests';
import { drainFollowUps } from './followUps';
import { deliverCompletion } from './hostHooks';
import { drainOutbox } from './outbox';
import { storePlan } from './plan';
import { saveProgress } from './progress';
import {
  agentId,
  db,
  deployment,
  fixture,
  operation,
  send,
  store,
  topicId,
  userId,
} from './recovery.testHelper';
import { sha256 } from './state';
import { finishToolCard, openToolCard } from './toolCard';
import { readPlan, withLockedTurn } from './transaction';
import { actionPhases, runBrowserAction } from './turnCost.testHelper';
import { runtimeFixture } from './turnFixture';

const scheduled: Promise<unknown>[] = [];
const run = (work: () => unknown) => {
  scheduled.push(Promise.resolve().then(work));
};
vi.mock('@/business/server/agent-run/notifyAgentRunCompleted', () => ({
  notifyAgentRunCompleted: vi.fn(),
}));
vi.mock('@/business/server/operationAnalysis', async (original) => ({
  ...(await original<object>()),
  analyzeOperation: vi.fn(),
  isOperationAnalysisEnabled: () => true,
}));
vi.mock('./followUps', async (original) => ({
  ...(await original<object>()),
  drainFollowUps: vi.fn(),
}));
vi.mock('../verify/lifecycle', async (original) => ({
  ...(await original<object>()),
  runVerifyOnCompletion: vi.fn(),
}));

const flush = async () => {
  while (scheduled.length) await Promise.allSettled(scheduled.splice(0));
};
const drain = async () => {
  await drainOutbox(db, deployment);
  await flush();
};
const cards = () => db.select().from(messages).where(eq(messages.role, 'verify'));
const plan = [
  {
    id: 'check',
    onFail: 'auto_repair',
    required: true,
    title: 'Works',
    verifierConfig: {},
    verifierType: 'agent',
  },
];
const planned = async (operationId: string) => {
  const runs = new VerifyRunModel(db, userId);
  const run = await runs.ensureForOperation(operationId);
  await runs.setPlan(run.id, plan as never);
  await runs.confirmPlan(run.id);
  return run.id;
};

beforeEach(() => {
  scheduled.length = 0;
  vi.mocked(after).mockImplementation(run);
  vi.mocked(afterUnscoped).mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('what a finished turn hands to the rest of the product', () => {
  it('recalls the user, classifies the turn and judges its confirmed plan', async () => {
    const { turnId, dispatch, commit } = await fixture();
    await planned(turnId);
    await dispatch();
    await commit(1n);
    await drain();
    expect(notifyAgentRunCompleted).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        agentId,
        lastAssistantContent: 'answer',
        operationId: turnId,
        topicId,
        userId,
      }),
    );
    expect(analyzeOperation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ operationId: turnId, topicId, userId }),
    );
    const { metadata } = await operation(turnId);
    const link = metadata!.loop as { tailMessageId: string };
    expect(await cards()).toMatchObject([
      { metadata: { verifyOperationId: turnId }, parentId: link.tailMessageId, topicId },
    ]);
    expect(runVerifyOnCompletion).toHaveBeenCalledExactlyOnceWith(
      db,
      userId,
      { deliverable: 'answer', goal: 'user input', operationId: turnId },
      undefined,
    );
    // A redelivered event must not stack another card.
    await deliverCompletion(db, deployment, turnId);
    expect(await cards()).toHaveLength(1);
  });

  it.each(['max_steps', 'tool_name_unresolved'])(
    'judges a delivery stopped by %s',
    async (reason) => {
      const { turnId, dispatch, commit } = await fixture();
      await planned(turnId);
      await dispatch();
      await commit(1n, 1n, undefined, { finishReason: reason });
      await drain();
      expect(await operation(turnId)).toMatchObject({ completionReason: reason, status: 'done' });
      expect(await cards()).toHaveLength(1);
      expect(runVerifyOnCompletion).toHaveBeenCalledTimes(1);
    },
  );

  it('turns the acceptance policy of a task into a plan when its turn starts', async () => {
    const task = await new TaskModel(db, userId).create({
      assigneeAgentId: agentId,
      instruction: 'Build it',
      name: 'Build',
      config: { verify: { enabled: true } },
    } as never);
    vi.mocked(afterUnscoped).mockImplementation(run);
    const { operationId } = await send({ taskId: task.id } as never);
    await flush();
    expect(
      await db.select().from(verifyRuns).where(eq(verifyRuns.operationId, operationId)),
    ).toMatchObject([{ planConfirmedAt: expect.any(Date) }]);
  });

  it('closes the round of a repair that failed and reports the error', async () => {
    const callback = vi.spyOn(hookDispatcher, 'dispatch');
    const { turnId, dispatch, commit } = await fixture();
    const [parent] = await db
      .insert(agentOperations)
      .values({ id: 'op-parent-' + turnId, status: 'done', topicId, userId })
      .returning();
    await planned(parent.id);
    const runId = await planned(turnId);
    await db
      .update(agentOperations)
      .set({ parentOperationId: parent.id })
      .where(eq(agentOperations.id, turnId));
    await dispatch();
    await commit(1n, 1n, undefined, { errorMessage: 'provider failed' });
    await drain();
    expect(await db.select().from(verifyRuns).where(eq(verifyRuns.id, runId))).toMatchObject([
      { status: 'errored' },
    ]);
    expect(callback).toHaveBeenCalledWith(
      turnId,
      'onError',
      expect.objectContaining({
        errorMessage: expect.any(String),
        errorType: 'AgentRuntimeError',
        reason: 'error',
      }),
      undefined,
    );
    expect(notifyAgentRunCompleted).not.toHaveBeenCalled();
    expect(analyzeOperation).not.toHaveBeenCalled();
    expect(await cards()).toEqual([]);
  });

  it('registers what a shell command of the turn produced', async () => {
    const { turnId, acquired, dispatch, commit } = await fixture();
    const command = `gh pr create --title 'Fix tray' --body 'Body'`;
    const call = { id: 'shell', name: 'shell', argumentsJson: JSON.stringify({ command }) };
    const actionId = 'shell-' + turnId;
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const stored = await readPlan(turn);
      stored.tools.push(
        create(ToolDefinitionSchema, {
          apiName: 'runCommand',
          executor: 'browser',
          name: 'shell',
          namespace: 'lobe-local-system',
          schemaJson: '{"type":"object"}',
          target: 'reader',
          timeoutMs: 60000n,
          version: 1n,
          waitInTurn: true,
        }),
      );
      await storePlan(turn.db, turnId, turn.state.branchId!, stored);
    });
    await dispatch();
    await saveProgress(
      db,
      deployment,
      create(SaveProgressRequestSchema, {
        epoch: 1n,
        historyRev: acquired.historyRev,
        proposals: [
          {
            actionId,
            argsDigest: Buffer.from(sha256(call.argumentsJson), 'hex'),
            attemptId: 'model-1',
            call,
            deadlineMs: BigInt(Date.now() + 120000),
            definitionVersion: 1n,
            dispatchId: 'dispatch',
            iterationNo: 1,
            originTurn: turnId,
            ownerTurn: turnId,
            target: 'reader',
          },
        ],
        registrationId: 'reg',
        run: {
          attemptId: 'model-1',
          iterationNo: 1,
          model: acquired.model,
          provider: acquired.provider,
          requestKey: 'request1',
          response: { id: 'response', role: 'assistant', toolCalls: [call] },
        },
        turnId,
        versions: acquired.plan?.versions,
      }),
    );
    const resultJson = JSON.stringify({
      content: 'https://github.com/lobehub/lobehub/pull/4321',
      state: { exitCode: 0, stdout: 'https://github.com/lobehub/lobehub/pull/4321', success: true },
      success: true,
    });
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const action = (await readTool(db, turnId, actionId))!;
      const tool = (await readPlan(turn)).tools.find((item) => item.name === call.name)!;
      await openToolCard(turn, action, tool);
      await finishToolCard(
        turn,
        { ...action, status: 'completed', version: action.version + 1 },
        create(ReceiptSchema, {
          actionId,
          dispatchId: 'dispatch',
          receiptId: 'receipt',
          resultDigest: Buffer.from(sha256(resultJson), 'hex'),
          resultJson,
          status: 'completed',
        }),
      );
    });
    await commit(1n);
    await drain();
    expect(
      await new WorkModel(db, userId).listByRootOperation({
        includeFileWorks: true,
        rootOperationId: turnId,
      }),
    ).toMatchObject([{ resourceId: expect.stringContaining('4321') }]);
    const [source] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.role, 'user'));
    expect(
      await db
        .select({ role: messages.role, work: sql`${messages.metadata}->'work'` })
        .from(messages)
        .where(sql`jsonb_exists(${messages.metadata}, 'work')`),
    ).toEqual([{ role: 'assistant', work: { rootOperationId: turnId, userMessageId: source.id } }]);
  });

  it.each([
    ['used a tool', true, false],
    ['used a tool and looked for follow-ups', true, true],
    ['only talked', false, false],
  ])('marks where the works of a turn are shown once it %s', async (_name, used, saved) => {
    const { turnId, acquired, dispatch, request } = await fixture(true);
    await dispatch();
    const { historyRev, model, provider } = acquired;
    const call = { argumentsJson: '{}', id: 'call', name: 'read' };
    const response = (iterationNo: number, toolCalls = [] as (typeof call)[]) =>
      create(RunRecordSchema, {
        attemptId: 'model-' + iterationNo,
        iterationNo,
        model,
        provider,
        response: { content: 'answer', id: 'reply-' + iterationNo, role: 'assistant', toolCalls },
      });
    const seenSeq = used
      ? await runBrowserAction({
          approval: true,
          call,
          db,
          deployment,
          epoch: 1n,
          historyRev,
          iterationNo: 1,
          lastApplied: 1n,
          measure: (_phase, work) => work(),
          phases: actionPhases(),
          run: response(1, [call]),
          turnId,
          userId,
          versions: acquired.plan!.versions,
        })
      : 1n;
    if (saved) {
      await dispatch({
        ...request,
        attemptId: 'model-2',
        iterationNo: 2,
        requestKey: 'request2',
      });
      await saveProgress(
        db,
        deployment,
        create(SaveProgressRequestSchema, {
          epoch: 1n,
          historyRev,
          registrationId: 'run-model-2',
          run: response(2),
          turnId,
        }),
      );
    }
    // Everything before the last answer has already been saved.
    const result = create(ModelResultSchema, {
      attemptId: 'model-2',
      causeId: acquired.plan!.causeId,
      finishReason: 'stop',
      outputText: 'answer',
      runs: [response(used ? 2 : 1)],
    });
    await store.commit(
      create(CommitRequestSchema, {
        commitId: 'commit',
        delta: { case: 'result', value: result },
        digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
        epoch: 1n,
        historyRev,
        seenSeq,
        turnId,
      }),
    );
    const { appContext, metadata } = await operation(turnId);
    const { tailMessageId } = metadata!.loop as { tailMessageId: string };
    const [last] = await db.select().from(messages).where(eq(messages.id, tailMessageId));
    expect(last.metadata?.work).toEqual(
      used ? { rootOperationId: turnId, userMessageId: appContext!.sourceMessageId } : undefined,
    );
  });

  it('sends the next queued message without waiting for the next poll', async () => {
    const { turnId, dispatch, commit } = await fixture();
    await dispatch();
    vi.mocked(drainFollowUps).mockClear();
    vi.mocked(afterUnscoped).mockImplementation(run);
    await commit(1n);
    runtimeFixture.heads.get(turnId)!.phase = 'notifying';
    await flush();
    expect(drainFollowUps).toHaveBeenCalledExactlyOnceWith(db, turnId);
    // The poller finds nothing left to repeat.
    await drain();
    expect(drainFollowUps).toHaveBeenCalledTimes(1);
  });
});
