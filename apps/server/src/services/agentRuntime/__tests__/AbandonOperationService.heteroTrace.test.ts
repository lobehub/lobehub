// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AbandonOperationService } from '../AbandonOperationService';

const mocks = vi.hoisted(() => ({
  completeOperation: vi.fn(async () => undefined),
  finishAgentRunMeter: vi.fn(async () => undefined),
  recordCompletion: vi.fn(async () => undefined),
  settleHeteroTrace: vi.fn(async () => true),
  settleRunResources: vi.fn(),
}));

vi.mock('../settleRunResources', () => ({ settleRunResources: mocks.settleRunResources }));
vi.mock('@/business/server/agent-run/runMeter', () => ({
  finishAgentRunMeter: mocks.finishAgentRunMeter,
}));
vi.mock('@/server/services/heterogeneousAgent/finalizeTrace', () => ({
  settleHeteroTrace: mocks.settleHeteroTrace,
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return { getLatestSpineMessageId: vi.fn(), update: vi.fn() };
  }),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return {
      claimForAbandonment: vi.fn(async () => true),
      findById: vi.fn(async () => null),
      markAbandonmentFinalized: vi.fn(async () => undefined),
      recordCompletion: mocks.recordCompletion,
      settleLive: vi.fn(async () => true),
    };
  }),
}));
vi.mock('../CompletionLifecycle', () => ({
  CompletionLifecycle: vi.fn().mockImplementation(function () {
    return { completeOperation: mocks.completeOperation, dispatchHooks: vi.fn() };
  }),
}));
vi.mock('@/database/models/thread', () => ({
  ThreadModel: vi.fn().mockImplementation(function () {
    return { findById: vi.fn(async () => null) };
  }),
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return {
      settleRunningOperation: vi.fn(async () => ({
        assistantMessageId: undefined,
        status: 'missing',
      })),
    };
  }),
}));

const deviceRow = (metadata: Record<string, unknown>) => ({
  agentId: 'agt_x',
  id: 'op_x',
  metadata,
  provider: 'claude-code',
  startedAt: new Date('2026-12-17T00:00:00.000Z'),
  status: 'running',
  topicId: 'tpc_x',
  userId: 'user_x',
  workspaceId: 'ws_x',
});

const abandon = (operationRow: unknown) => {
  const db = {
    query: {
      agentOperations: { findFirst: vi.fn(async () => operationRow) },
      messages: { findFirst: vi.fn(async () => null) },
    },
  } as any;
  return new AbandonOperationService(db, {
    coordinator: {
      deleteAgentOperation: vi.fn(async () => undefined),
      loadAgentState: vi.fn(async () => null),
    } as any,
    snapshotStore: null,
  }).finalizeAbandoned('op_x', 'device_stopped');
};

describe('AbandonOperationService — device run trace', () => {
  beforeEach(() => {
    mocks.settleHeteroTrace.mockClear();
    mocks.recordCompletion.mockClear();
    mocks.completeOperation.mockClear();
    mocks.settleRunResources.mockClear();
  });

  it('returns the visitor’s own resources when neither snapshot nor hooks survive', async () => {
    const visitorRunOwner = { userId: 'visitor', workspaceId: null };
    await abandon(deviceRow({ visitorRunOwner }));
    expect(mocks.completeOperation).not.toHaveBeenCalled();
    expect(mocks.settleRunResources).toHaveBeenCalledExactlyOnceWith(
      visitorRunOwner,
      'op_x',
      'error',
    );
  });

  it('passes the original Workspace to the terminal lifecycle without settling it twice', async () => {
    const visitorRunOwner = { userId: 'visitor', workspaceId: 'visitor-ws' };
    await abandon(deviceRow({ _hooks: [{ id: 'task', type: 'onComplete' }], visitorRunOwner }));
    expect(mocks.completeOperation).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_x' }),
      'error',
      expect.objectContaining({ visitorRunOwner }),
    );
    expect(mocks.settleRunResources).not.toHaveBeenCalled();
  });

  it('writes the trace and totals of an abandoned device run', async () => {
    await abandon(deviceRow({ heterogeneousRuntimeConfig: { fields: [] } }));

    expect(mocks.settleHeteroTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'op_x',
        params: expect.objectContaining({
          agentId: 'agt_x',
          completionReason: 'error',
          error: expect.objectContaining({ type: 'OperationInactivityTimeout' }),
          topicId: 'tpc_x',
        }),
        userId: 'user_x',
        workspaceId: 'ws_x',
      }),
    );
  });

  it('ends the run time of a run without hooks at its last sign of life', async () => {
    await abandon(deviceRow({}));

    expect(mocks.completeOperation).not.toHaveBeenCalled();
    expect(mocks.finishAgentRunMeter).toHaveBeenCalledWith({
      lost: true,
      operationId: 'op_x',
      reason: 'error',
      userId: 'user_x',
    });
  });

  it('writes the totals after the terminal hooks, whose write would clear them', async () => {
    await abandon(
      deviceRow({
        _hooks: [{ id: 'task', type: 'onComplete' }],
        heterogeneousRuntimeConfig: { fields: [] },
      }),
    );

    expect(mocks.completeOperation).toHaveBeenCalledTimes(1);
    expect(mocks.settleHeteroTrace).toHaveBeenCalledTimes(1);
    expect(mocks.settleHeteroTrace.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.completeOperation.mock.invocationCallOrder[0],
    );
  });

  it('leaves a server run without a device trace alone', async () => {
    await abandon(deviceRow({}));

    expect(mocks.settleHeteroTrace).not.toHaveBeenCalled();
  });
});
