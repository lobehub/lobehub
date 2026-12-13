// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ForeignLiveRunError,
  TopicStartReservationError,
  TopicStartTopicNotFoundError,
} from '@/server/services/aiAgent/topicStartReservation';

import { dispatchClaimedAgentIntervention } from './interventionDispatch';

const businessV2 = vi.hoisted(() => ({
  onAgentInterventionResolutionPublished: vi.fn(),
  rollbackAgentInterventionResolution: vi.fn(),
}));
vi.mock('@/business/server/agent-run/agentInterventionReview', () => businessV2);

// The source tool row is still pending, so the dispatch probe reads the claim
// as never started and the dispatcher rolls it back.
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return { findMessagePlugin: vi.fn(async () => ({ intervention: { status: 'pending' } })) };
  }),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { findById: vi.fn(async () => undefined) };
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
});
