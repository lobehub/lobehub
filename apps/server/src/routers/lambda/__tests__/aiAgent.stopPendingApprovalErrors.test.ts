// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HumanApprovalAlreadyResolvedError } from '@/database/models/message';
import { InterventionController } from '@/server/services/aiAgent/intervention/InterventionController';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestUser } from './integration/setup';

const businessV2 = vi.hoisted(() => ({
  getAgentInterventionReview: vi.fn(),
  getAgentInterventionReviewBySource: vi.fn(),
  onAgentInterventionResolutionPublished: vi.fn(),
  resolveAgentIntervention: vi.fn(),
  resolveAgentInterventionBySource: vi.fn(),
  rollbackAgentInterventionResolution: vi.fn(),
}));
vi.mock('@/business/server/agent-run/agentInterventionReview', () => businessV2);

// The procedure runs against the real `InterventionController.stopPendingApproval`;
// only its data sources are stubbed, per test, through `controllerDeps`.
const controllerDeps = vi.hoisted(() => ({ current: undefined as unknown }));
const aiAgentService = vi.hoisted(() => ({
  stopPendingApproval: vi.fn(),
}));

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn().mockImplementation(function () {
    return aiAgentService;
  }),
}));
vi.mock('@/server/services/aiChat', () => ({
  AiChatService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('@/server/services/heterogeneousAgent', () => ({
  HeterogeneousAgentService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

const OPERATION_ID = 'op-parked-stop';
const BATCH_ID = 'batch-stop';
const TOPIC_ID = 'topic-stop';
const TOOL_MESSAGE_IDS = ['tool-stop-1', 'tool-stop-2'];

const pendingIntervention = { batchId: BATCH_ID, operationId: OPERATION_ID, status: 'pending' };

/** Stubbed data sources for a parked run whose whole batch is still pending. */
const parkedRunDeps = () => ({
  agentOperationModel: {
    findById: vi.fn(async () => ({
      id: OPERATION_ID,
      status: 'waiting_for_human',
      topicId: TOPIC_ID,
    })),
    recordCompletion: vi.fn(async () => undefined),
  },
  agentRuntimeService: {
    completeGroupActionMember: vi.fn(),
    interruptOperation: vi.fn(async () => true),
    loadGroupMemberBridge: vi.fn(async () => undefined),
  },
  db: {},
  messageModel: {
    findById: vi.fn(async (id: string) => ({ id, role: 'tool', topicId: TOPIC_ID })),
    findMessagePlugin: vi.fn(async () => ({ intervention: pendingIntervention })),
    listMessagePluginsByTopic: vi.fn(async () =>
      TOOL_MESSAGE_IDS.map((id) => ({ id, intervention: pendingIntervention })),
    ),
    resolveHumanApproval: vi.fn(async () => 'applied'),
  },
  resolveDeviceWorkspaceId: vi.fn(async () => undefined),
  threadModel: {},
  topicModel: {},
  userId: 'stubbed-user',
});

describe('aiAgent.stopPendingApproval — refused stops answer 4xx, not 500', () => {
  let serverDB: LobeChatDatabase;
  let userId: string;
  let deps: ReturnType<typeof parkedRunDeps>;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);

    deps = parkedRunDeps();
    controllerDeps.current = deps;
    aiAgentService.stopPendingApproval.mockImplementation((params) =>
      new InterventionController(controllerDeps.current as any).stopPendingApproval(params),
    );
    // OSS has no generic intervention store: the procedure falls back to the
    // message-row stop handled by the controller.
    businessV2.resolveAgentInterventionBySource.mockResolvedValue({ handled: false });
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await cleanupTestUser(serverDB, userId);
  });

  const stop = (toolMessageIds = TOOL_MESSAGE_IDS) =>
    aiAgentRouter
      .createCaller({ jwtPayload: { userId }, userId } as any)
      .stopPendingApproval({
        batchId: BATCH_ID,
        operationId: OPERATION_ID,
        toolMessageIds,
        topicId: TOPIC_ID,
      })
      .catch((error: unknown) => error);

  it('stops a parked run whose whole batch is pending', async () => {
    await expect(stop()).resolves.toEqual({
      operationId: OPERATION_ID,
      settledToolMessageIds: TOOL_MESSAGE_IDS,
      success: true,
    });
  });

  it.each([
    ['already finished', 'done'],
    ['already continued', 'running'],
  ])('answers CONFLICT when the operation is %s', async (_label, status) => {
    deps.agentOperationModel.findById.mockResolvedValue({
      id: OPERATION_ID,
      status,
      topicId: TOPIC_ID,
    });

    const error = await stop();

    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(deps.messageModel.resolveHumanApproval).not.toHaveBeenCalled();
  });

  it('answers CONFLICT when the operation no longer exists', async () => {
    deps.agentOperationModel.findById.mockResolvedValue(undefined as any);

    await expect(stop()).resolves.toMatchObject({ code: 'CONFLICT' });
  });

  it('answers NOT_FOUND when a tool message is gone', async () => {
    deps.messageModel.findById.mockResolvedValueOnce(undefined as any);

    await expect(stop()).resolves.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('answers BAD_REQUEST when an id is not a tool message', async () => {
    deps.messageModel.findById.mockResolvedValueOnce({
      id: TOOL_MESSAGE_IDS[0],
      role: 'assistant',
      topicId: TOPIC_ID,
    });

    await expect(stop()).resolves.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('answers BAD_REQUEST when a tool message belongs to another topic', async () => {
    deps.messageModel.findById.mockResolvedValueOnce({
      id: TOOL_MESSAGE_IDS[0],
      role: 'tool',
      topicId: 'another-topic',
    });

    await expect(stop()).resolves.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('answers CONFLICT when a target is not in the requested batch', async () => {
    deps.messageModel.findMessagePlugin.mockResolvedValueOnce({
      intervention: { ...pendingIntervention, batchId: 'newer-batch' },
    });

    await expect(stop()).resolves.toMatchObject({ code: 'CONFLICT' });
  });

  it('answers CONFLICT when the request does not cover the whole batch', async () => {
    await expect(stop([TOOL_MESSAGE_IDS[0]])).resolves.toMatchObject({ code: 'CONFLICT' });
  });

  it('answers CONFLICT when a batch member was already answered', async () => {
    deps.messageModel.findMessagePlugin.mockResolvedValueOnce({
      intervention: { ...pendingIntervention, status: 'approved' },
    });

    const error = await stop();

    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect((error as TRPCError).cause).toBeInstanceOf(HumanApprovalAlreadyResolvedError);
  });

  it('answers CONFLICT when the operation was interrupted with its batch unanswered', async () => {
    deps.agentOperationModel.findById.mockResolvedValue({
      id: OPERATION_ID,
      status: 'interrupted',
      topicId: TOPIC_ID,
    });

    await expect(stop()).resolves.toMatchObject({ code: 'CONFLICT' });
  });

  it('keeps a failing data source as a server fault', async () => {
    const fault = new Error('Connection terminated unexpectedly');
    deps.messageModel.listMessagePluginsByTopic.mockRejectedValueOnce(fault);

    const error = await stop();

    expect(error).toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect((error as TRPCError).cause).toBe(fault);
  });
});
