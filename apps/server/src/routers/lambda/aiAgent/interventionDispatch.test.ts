// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  deriveAgentInterventionContinuationMessageId,
  deriveAgentInterventionContinuationOperationId,
  deriveAgentInterventionQueueDeduplicationId,
} from '@/business/server/agent-run/agentInterventionIdentity';
import type * as MessageModelModule from '@/database/models/message';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { InterventionController } from '@/server/services/aiAgent/intervention/InterventionController';
import {
  ForeignLiveRunError,
  TopicStartReservationError,
  TopicStartTopicNotFoundError,
} from '@/server/services/aiAgent/topicStartReservation';

import { dispatchClaimedAgentIntervention } from './interventionDispatch';

const go = vi.hoisted(() => ({ dispatchTurnResolution: vi.fn() }));
vi.mock('@/server/services/goAgentRuntime/turn/decide', () => go);
vi.mock('@/server/services/goAgentRuntime/turn/services', () => ({ turnServices: vi.fn() }));

const businessV2 = vi.hoisted(() => ({
  onAgentInterventionResolutionPublished: vi.fn(),
  rollbackAgentInterventionResolution: vi.fn(),
}));
vi.mock('@/business/server/agent-run/agentInterventionReview', () => businessV2);

const handover = vi.hoisted(() => ({
  hooks: [],
  onOperationCreated: vi.fn(),
  onStartSettled: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runHandover', () => ({
  claimRunContinuation: vi.fn(async () => handover),
}));

// By default the source tool row is still pending, so the dispatch probe reads
// the claim as never started and the dispatcher rolls it back. A test can swap
// in a claimed row and a scheduled continuation operation instead.
const probe = vi.hoisted(() => ({
  continuationOperation: undefined as unknown,
  sourceIntervention: { status: 'pending' } as Record<string, unknown>,
}));
vi.mock('@/database/models/message', async (importOriginal) => ({
  ...(await importOriginal<typeof MessageModelModule>()),
  MessageModel: vi.fn().mockImplementation(function () {
    return { findMessagePlugin: vi.fn(async () => ({ intervention: probe.sourceIntervention })) };
  }),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { findById: vi.fn(async () => probe.continuationOperation) };
  }),
}));
vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn().mockImplementation(function () {
    return { getUserSettings: vi.fn(async () => undefined) };
  }),
}));
vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: vi.fn(),
}));

const OWNER = 'owner-1';

const resolution = {
  claimId: 'claim-2',
  contractVersion: 2 as const,
  handled: true as const,
  ownerUserId: OWNER,
  resolutionRequestId: '018fbd8e-7baf-7c6d-8000-000000000002',
  runtimeAction: {
    agentId: 'agent-1',
    appContext: { scope: 'main' as const, topicId: 'topic-1' },
    decisions: [
      {
        decision: 'approved' as const,
        parentMessageId: 'tool-message-2',
        toolCallId: 'tool-call-2',
      },
    ],
    operationId: 'operation-source',
    parentMessageId: 'tool-message-2',
    type: 'resume_approval' as const,
  },
  state: 'claimed' as const,
};

const dispatchWith = (execAgent: () => Promise<unknown>) =>
  dispatchClaimedAgentIntervention(resolution, {
    aiAgentService: {
      execAgent: vi.fn(execAgent),
      loadInterventionContinuationState: vi.fn(async () => null),
    } as any,
    serverDB: {} as any,
    userId: OWNER,
  });

describe('dispatchClaimedAgentIntervention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    businessV2.rollbackAgentInterventionResolution.mockResolvedValue(undefined);
    probe.continuationOperation = undefined;
    probe.sourceIntervention = { status: 'pending' };
  });

  it('rolls back and reports a busy topic as a conflict instead of a server fault', async () => {
    const busy = new TopicStartReservationError('Topic topic-1 remained busy');

    const error = await dispatchWith(async () => {
      throw busy;
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({ cause: busy, code: 'CONFLICT' });
    expect(businessV2.rollbackAgentInterventionResolution).toHaveBeenCalledWith(
      expect.objectContaining({
        claimId: 'claim-2',
        resolutionRequestId: resolution.resolutionRequestId,
      }),
    );
    expect(businessV2.onAgentInterventionResolutionPublished).not.toHaveBeenCalled();
  });

  it('hands what waits for the answer back only when the continuation is built again', async () => {
    await dispatchWith(async () => {
      throw new Error('before anything was written');
    }).catch(() => {});
    expect(handover.onStartSettled).toHaveBeenCalledExactlyOnceWith({ success: false });

    // The continuation is complete and only its queue message was lost: the next try sends that
    // message again and builds nothing, so what it was handed has to stay with it.
    handover.onStartSettled.mockClear();
    const identity = { resolutionRequestId: resolution.resolutionRequestId, userId: OWNER };
    const id = deriveAgentInterventionContinuationOperationId(identity);
    const continuation = {
      resolutionRequestId: resolution.resolutionRequestId,
      sourceOperationId: 'operation-source',
      sourceToolMessageIds: ['tool-message-2'],
    };
    const prepared = {
      agentInterventionPreparation: {
        deduplicationId: deriveAgentInterventionQueueDeduplicationId(id, 0),
        resolutionRequestId: resolution.resolutionRequestId,
        state: 'ready',
        stepIndex: 0,
      },
    };
    const state = {
      metadata: prepared,
      operationId: id,
      origin: {
        agentId: 'agent-1',
        continuation,
        scope: 'main',
        sourceMessageId: 'tool-message-2',
        topicId: 'topic-1',
        userId: OWNER,
      },
      status: 'idle',
    };
    await dispatchClaimedAgentIntervention(resolution, {
      aiAgentService: {
        execAgent: async () => {
          probe.sourceIntervention = {
            resolutionRequestId: resolution.resolutionRequestId,
            status: 'approved',
          };
          probe.continuationOperation = {
            agentId: 'agent-1',
            appContext: { scope: 'main', sourceMessageId: 'tool-message-2' },
            id,
            metadata: { agentInterventionContinuation: continuation, ...prepared },
            status: 'running',
            topicId: 'topic-1',
          };
          throw new Error('the queue did not answer');
        },
        loadInterventionContinuationState: vi.fn(async () => state),
      } as any,
      serverDB: {} as any,
      userId: OWNER,
    }).catch(() => {});
    expect(handover.onStartSettled).not.toHaveBeenCalled();
  });

  it('reports a topic driven by another member as a conflict', async () => {
    await expect(
      dispatchWith(async () => {
        throw new ForeignLiveRunError('Topic topic-1 is driven by another member');
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('reports a deleted topic as not found instead of a busy conflict', async () => {
    await expect(
      dispatchWith(async () => {
        throw new TopicStartTopicNotFoundError('topic-1');
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps an unexpected dispatch failure as a server fault', async () => {
    const fault = new Error('Connection terminated unexpectedly');

    await expect(
      dispatchWith(async () => {
        throw fault;
      }),
    ).rejects.toBe(fault);
  });

  it('reports a topic held by a foreign running operation as a conflict, not a server fault', async () => {
    // The continuation is already scheduled (a retry of the same request, or a
    // first call whose topic repair lost to another run): the probe reports
    // `dispatched` and only the topic anchor repair is left to do.
    const identity = { resolutionRequestId: resolution.resolutionRequestId, userId: OWNER };
    const continuationOperationId = deriveAgentInterventionContinuationOperationId(identity);
    const assistantMessageId = deriveAgentInterventionContinuationMessageId(identity);
    probe.sourceIntervention = {
      resolutionRequestId: resolution.resolutionRequestId,
      status: 'approved',
    };
    probe.continuationOperation = {
      agentId: 'agent-1',
      appContext: { scope: 'main', sourceMessageId: 'tool-message-2' },
      id: continuationOperationId,
      metadata: {
        agentInterventionContinuation: {
          resolutionRequestId: resolution.resolutionRequestId,
          sourceOperationId: 'operation-source',
          sourceToolMessageIds: ['tool-message-2'],
        },
        agentInterventionDispatch: {
          deduplicationId: deriveAgentInterventionQueueDeduplicationId(continuationOperationId, 0),
          resolutionRequestId: resolution.resolutionRequestId,
          state: 'scheduled',
        },
      },
      startedAt: new Date('2026-12-17T00:00:00.000Z'),
      status: 'running',
      topicId: 'topic-1',
    };

    // The real topic repair, with the topic's running-operation slot owned by another run.
    const repairAgentInterventionContinuation = vi.fn(async () => 'conflict' as const);
    const controller = new InterventionController({
      agentOperationModel: { findById: vi.fn(async () => probe.continuationOperation) },
      agentRuntimeService: { loadInterventionContinuationState: vi.fn(async () => null) },
      db: {},
      messageModel: {
        findById: vi.fn(async () => ({
          id: assistantMessageId,
          role: 'assistant',
          topicId: 'topic-1',
        })),
      },
      resolveDeviceWorkspaceId: vi.fn(async () => undefined),
      threadModel: {},
      topicModel: { repairAgentInterventionContinuation },
      userId: OWNER,
    } as any);
    const retirePendingApprovalOperation = vi.fn();

    const error = await dispatchClaimedAgentIntervention(resolution, {
      aiAgentService: {
        execAgent: vi.fn(),
        loadInterventionContinuationState: vi.fn(async () => null),
        repairInterventionContinuationTopicAnchor: (
          params: Parameters<
            InterventionController['repairInterventionContinuationTopicAnchor']
          >[0],
        ) => controller.repairInterventionContinuationTopicAnchor(params),
        retirePendingApprovalOperation,
      } as any,
      serverDB: {} as any,
      userId: OWNER,
    }).catch((caught: unknown) => caught);

    expect(repairAgentInterventionContinuation).toHaveBeenCalled();
    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({ code: 'CONFLICT' });
    // Only the error code changes: the source is not retired, nothing is
    // rolled back and nothing is published.
    expect(retirePendingApprovalOperation).not.toHaveBeenCalled();
    expect(businessV2.rollbackAgentInterventionResolution).not.toHaveBeenCalled();
    expect(businessV2.onAgentInterventionResolutionPublished).not.toHaveBeenCalled();
  });
});

describe('an answer to a turn of the Go engine', () => {
  useGoDeployment();
  const operationId = 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef';
  const answer = (shareGate?: { visitorUserId: string }) =>
    dispatchClaimedAgentIntervention(
      { ...resolution, runtimeAction: { ...resolution.runtimeAction, operationId } },
      {
        aiAgentService: {
          signStreamToken: async (visitor = OWNER) => `jwt of ${visitor}`,
        } as never,
        serverDB: {} as never,
        shareGate: shareGate as never,
        userId: shareGate?.visitorUserId ?? OWNER,
      },
    );

  it('gives whoever answered a token of their own to go on watching', async () => {
    go.dispatchTurnResolution.mockResolvedValue({ execution: { operationId }, status: 'approved' });
    expect(await answer()).toEqual({
      execution: { operationId, token: `jwt of ${OWNER}` },
      status: 'approved',
    });
    expect((await answer({ visitorUserId: 'visitor' })).execution?.token).toBe('jwt of visitor');
  });

  it('gives none when the turn ended', async () => {
    go.dispatchTurnResolution.mockResolvedValue({ status: 'cancelled' });
    expect(await answer()).toEqual({ status: 'cancelled' });
  });
});
