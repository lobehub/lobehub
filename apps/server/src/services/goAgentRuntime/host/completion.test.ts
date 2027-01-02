// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { TurnEventSchema } from '@lobechat/proto/agent-runtime/host';
import { SignalResponseSchema, SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notifyAgentRunCompleted } from '@/business/server/agent-run/notifyAgentRunCompleted';
import { MessageModel } from '@/database/models/message';
import { VerifyRunModel } from '@/database/models/verifyRun';
import { WorkModel } from '@/database/models/work';
import { agentOperations, messagePlugins, messages, verifyRuns } from '@/database/schemas';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';
import { scheduleVerifyOnCompletion } from '@/server/services/verify/completionDispatch';
import { drainAfterTasks } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, cleanOnceBeforeCases, deployment, ids, scope, seed } from './host.testHelper';
import { TurnEvents } from './turnEvents';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/business/server/agent-run/notifyAgentRunCompleted', () => ({
  notifyAgentRunCompleted: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({ emitAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/services/verify/completionDispatch', () => ({
  scheduleVerifyOnCompletion: vi.fn(),
}));

const db = await getTestDB();
const command = {
  apiName: 'runCommand',
  arguments: JSON.stringify({ command: `gh pr create --title 'Fix tray' --body 'Body'` }),
  id: ids.toolCall,
  identifier: 'lobe-local-system',
  type: 'builtin' as const,
};
const url = 'https://github.com/lobehub/lobehub/pull/4321';

/** The rows of a turn that ran a command on a device, as Go commits them. */
async function ended(operation: Partial<typeof agentOperations.$inferInsert> = {}) {
  const now = Date.now();
  await seed(db, {
    operation: {
      appContext: { sourceMessageId: 'host-question' },
      completedAt: new Date(now + 60_000),
      completionReason: 'done',
      model: 'model',
      provider: 'provider',
      startedAt: new Date(now - 1000),
      status: 'done',
      ...operation,
    },
    tool: command,
  });
  const model = new MessageModel(db, ids.user);
  const inTopic = { agentId: ids.agent, topicId: ids.topic };
  await model.create({ ...inTopic, content: 'Question', role: 'user' }, 'host-question');
  await db
    .update(messages)
    .set({ createdAt: new Date(now - 2000) })
    .where(eq(messages.id, 'host-question'));
  await db.update(messages).set({ content: url }).where(eq(messages.id, ids.tool));
  await db
    .update(messagePlugins)
    .set({ state: { exitCode: 0, stdout: url, success: true } })
    .where(eq(messagePlugins.id, ids.tool));
  await model.create(
    {
      ...inTopic,
      content: 'Answer',
      metadata: { operationId: ids.turn } as never,
      parentId: ids.tool,
      role: 'assistant',
    },
    'host-answer',
  );
}

async function planned(operationId: string) {
  const runs = new VerifyRunModel(db, ids.user);
  const run = await runs.ensureForOperation(operationId);
  await runs.setPlan(run.id, [
    {
      id: 'check',
      onFail: 'auto_repair',
      required: true,
      title: 'Works',
      verifierConfig: {},
      verifierType: 'agent',
    },
  ] as never);
  await runs.confirmPlan(run.id);
  return run.id;
}

async function finish(reason: string, status = 'done') {
  await new TurnEvents({
    attachTrace: async () => ({}),
    cancelTools: async () => {},
    db,
    deployment,
    followUps: { deliverBackgroundResults: async () => {}, startNext: async () => {} },
    signal: async () => create(SignalResponseSchema, { status: SignalStatus.ACCEPTED }),
    stores: hostStores(memoryStore()),
  }).handle(
    create(TurnEventSchema, {
      epoch: 1n,
      eventId: `end-${reason}`,
      kind: {
        case: 'finished',
        value: { elapsedMs: 4000n, finalMessageId: 'host-answer', reason, status },
      },
      occurredAtMs: 5000n,
      scope,
      turnId: ids.turn,
    }),
  );
  await drainAfterTasks();
}
const cards = () => db.select().from(messages).where(eq(messages.role, 'verify'));

cleanOnceBeforeCases(db);
beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => hookDispatcher.unregister(ids.turn));
afterAll(() => clean(db));

describe('what an ended turn hands to the rest of the product', () => {
  it('registers what a command on a device produced', async () => {
    await ended();
    await finish('done');
    expect(
      await new WorkModel(db, ids.user).listByRootOperation({
        includeFileWorks: true,
        rootOperationId: ids.turn,
      }),
    ).toMatchObject([{ resourceId: expect.stringContaining('4321') }]);
    expect(
      await db
        .select({ id: messages.id, work: sql`${messages.metadata}->'work'` })
        .from(messages)
        .where(sql`jsonb_exists(${messages.metadata}, 'work')`),
    ).toEqual([
      {
        id: 'host-answer',
        work: { rootOperationId: ids.turn, userMessageId: 'host-question' },
      },
    ]);
  });

  it.each(['done', 'max_steps', 'tool_name_unresolved'])(
    'judges a delivery that ended with %s',
    async (reason) => {
      await ended({ completionReason: reason as never });
      await planned(ids.turn);
      await finish(reason);
      expect(await cards()).toMatchObject([
        { metadata: { verifyOperationId: ids.turn }, parentId: 'host-answer' },
      ]);
      expect(scheduleVerifyOnCompletion).toHaveBeenCalledExactlyOnceWith(
        db,
        ids.user,
        { deliverable: 'Answer', goal: 'Question', operationId: ids.turn },
        undefined,
      );
    },
  );

  it('tells what an answer without a reply says, so that no one is notified of it', async () => {
    await ended();
    await db.update(messages).set({ content: 'NO_REPLY' }).where(eq(messages.id, 'host-answer'));

    await finish('done');

    expect(notifyAgentRunCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ lastAssistantContent: 'NO_REPLY' }),
    );
  });

  it('closes the round of a repair that failed, and does not call the user back', async () => {
    const error = { message: 'provider failed', type: 'AgentRuntimeError' };
    await ended({ completionReason: 'error', error: error as never, status: 'error' });
    await db
      .insert(agentOperations)
      .values({ id: 'op_delivery', status: 'done', topicId: ids.topic, userId: ids.user });
    await planned('op_delivery');
    const round = await planned(ids.turn);
    await db
      .update(agentOperations)
      .set({ parentOperationId: 'op_delivery', trigger: 'verify' })
      .where(eq(agentOperations.id, ids.turn));
    await finish('error', 'error');
    expect(await db.select().from(verifyRuns).where(eq(verifyRuns.id, round))).toMatchObject([
      { status: 'errored' },
    ]);
    expect(notifyAgentRunCompleted).not.toHaveBeenCalled();
    expect(await cards()).toEqual([]);
  });
});
