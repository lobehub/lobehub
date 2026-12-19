import { DEFAULT_AGENT_CONFIG } from '@lobechat/const';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { holdAgentRunFee, rebindAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { TopicModel } from '@/database/models/topic';
import { agentOperations, agents, aiModels, messages, topics, users } from '@/database/schemas';
import {
  assertLegacyMessageTargets,
  assertLegacyTopic,
} from '@/server/routers/lambda/_helpers/legacyTurnGuard';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { acceptLoopTurn } from './accept';
import { loopState } from './state';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('./outbox', () => ({ wakeTurn: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-accept-user';
const agentId = 'loop-accept-agent';
const topicId = 'tpc_loop_accept';
const userMessageId = 'msg_loop_user';
const assistantMessageId = 'msg_loop_assistant';
const send = (
  override: Partial<Parameters<typeof acceptLoopTurn>[1]> = {},
  selected = { model: 'model', provider: 'provider' },
) =>
  acceptLoopTurn(
    { db, userId } as Parameters<typeof acceptLoopTurn>[0],
    {
      agentId,
      clientCapabilities: ['go-v1'],
      clientIds: { assistantMessageId, topicId, userMessageId },
      commandId: 'command',
      interactiveStart: true,
      prompt: 'user input',
      trigger: RequestTrigger.Chat,
      ...override,
    } as Parameters<typeof acceptLoopTurn>[1],
    {
      agentConfig: {
        ...DEFAULT_AGENT_CONFIG,
        id: agentId,
        slug: null,
        userId,
        visibility: 'private',
        workspaceId: null,
        ...selected,
        chatConfig: {},
        systemRole: 'role',
      },
      assistantAgentId: agentId,
      conversationAgentId: agentId,
      deployment: {
        LOOP_DEPLOYMENT_ID: 'test',
        LOOP_ENABLED_AGENTS: [agentId],
        LOOP_ENABLED_USERS: [userId],
        LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
        LOOP_GATEWAY_URL: 'http://localhost:10001',
        LOOP_SERVICE_TOKEN: 's'.repeat(32),
        LOOP_WORKER_URL: 'http://localhost:10002',
      },
      resolvedAgentId: agentId,
      runFacts: {
        deviceSystemInfo: vi.fn(),
        invalidateTopic: vi.fn(),
        topic: vi.fn(),
        userSettings: vi.fn(),
        userPreference: vi.fn(),
      },
      runFee: {},
      runSlot: {},
      throwIfExecutionAborted: async () => {},
    },
  );

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
});

afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('admission through the original turn setup', () => {
  it('freezes a deployment override at admission without changing the logical billing model', async () => {
    const config = { deploymentName: 'east-deployment' };
    await db.insert(aiModels).values({ id: 'logical', providerId: 'azure', config, userId });
    const request = { model: 'logical', provider: 'azure' };
    const turn = await send({}, request);
    await db
      .update(aiModels)
      .set({ config: { deploymentName: 'west-deployment' } })
      .where(eq(aiModels.userId, userId));
    expect(await send({}, request)).toEqual(turn);
    const [row] = await db
      .select({ metadata: agentOperations.metadata, model: agentOperations.model })
      .from(agentOperations)
      .where(eq(agentOperations.id, turn.operationId));
    expect(row.model).toBe('logical');
    expect(loopState(row, 'test')?.modelDeployment).toBe('east-deployment');
  });

  it('returns the same operation IDs on replay and claims only one fee and run slot', async () => {
    const first = await send();
    expect(first).toMatchObject({
      agentId,
      assistantMessageId,
      engine: 'go-v1',
      topicId,
      userMessageId,
    });
    expect(await send()).toEqual(first);
    await expect(send({ prompt: 'different' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(acquireAgentRunSlot).toHaveBeenCalledTimes(1);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
    expect(rebindAgentRunFee).toHaveBeenCalledWith(userId, expect.any(String), first.operationId);
    const pair = await db
      .select()
      .from(messages)
      .where(eq(messages.topicId, topicId))
      .orderBy(messages.createdAt, messages.id);
    expect(pair.map((row) => row.id)).toEqual([userMessageId, assistantMessageId]);
    expect(pair[1].createdAt.getTime()).toBeGreaterThan(pair[0].createdAt.getTime());
    const topicModel = new TopicModel(db, userId);
    await topicModel.update(topicId, { metadata: {} });
    await topicModel.updateMetadata(topicId, { harness: 'legacy', runningOperation: null });
    expect(
      await topicModel.settleRunningOperation(topicId, first.operationId, 'active', {
        rejectInFlightOperation: true,
      }),
    ).toMatchObject({ status: 'in_flight' });
    expect((await topicModel.findById(topicId))?.metadata).toMatchObject({
      harness: 'go-v1',
      runningOperation: { engine: 'go-v1', operationId: first.operationId },
    });
    await expect(
      topicModel.resolveConversationMode(topicId, 'agent', assertLegacyTopic),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(assertLegacyMessageTargets({ db, userId }, [topicId])).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('rolls back all rows and defers the wake and signal until commit', async () => {
    vi.mocked(rebindAgentRunFee).mockRejectedValueOnce(new Error('fee unavailable'));
    await expect(send()).rejects.toThrow('fee unavailable');
    expect(await db.select().from(topics).where(eq(topics.id, topicId))).toHaveLength(0);
    expect(await db.select().from(messages).where(eq(messages.topicId, topicId))).toHaveLength(0);
    expect(
      await db.select().from(agentOperations).where(eq(agentOperations.userId, userId)),
    ).toHaveLength(0);
    expect(afterUnscoped).not.toHaveBeenCalled();
  });

  it('refuses attached content before reserving a text-only turn', async () => {
    const selection = { id: 'selection', content: 'explain this text' };
    const attachments = [
      {
        contextSelections: [
          { ...selection, source: 'message', messageId: 'msg_quoted', senderName: 'Author' },
        ],
      },
      { contextSelections: [{ ...selection, source: 'code', filePath: 'local.ts' }] },
      { contextSelections: [{ ...selection, source: 'page', pageId: 'page' }] },
      { pageSelections: [{ ...selection, pageId: 'legacy' }] },
      {
        localSystemToolSnapshots: [
          {
            apiName: 'readFile',
            arguments: {},
            capturedAt: '2026-01-01',
            content: 'snapshot',
            identifier: 'lobe-local-system',
            snapshotId: 'snapshot',
            success: true,
            toolCallId: 'tool',
          },
        ],
      },
    ] satisfies Array<
      NonNullable<NonNullable<Parameters<typeof acceptLoopTurn>[1]['userMessage']>['metadata']>
    >;
    for (const metadata of attachments) {
      await expect(send({ userMessage: { metadata } })).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
    }
    expect(acquireAgentRunSlot).not.toHaveBeenCalled();
    expect(holdAgentRunFee).not.toHaveBeenCalled();
    expect(afterUnscoped).not.toHaveBeenCalled();
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.topicId, topicId)),
    ).toEqual([]);
    expect(
      await send({
        userMessage: {
          metadata: { contextSelections: [], pageSelections: [], localSystemToolSnapshots: [] },
        },
      }),
    ).toMatchObject({ engine: 'go-v1' });
  });

  it('refuses missing capabilities, incompatible turns and legacy topics before a fee hold', async () => {
    await expect(send({ clientCapabilities: [] })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await expect(send({ fileIds: ['file'] })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await db.insert(topics).values({ agentId, id: topicId, userId });
    await expect(send({ appContext: { topicId } })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(holdAgentRunFee).not.toHaveBeenCalled();
  });
});
