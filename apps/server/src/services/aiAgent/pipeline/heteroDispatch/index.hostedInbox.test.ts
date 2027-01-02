import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExecRunContext } from '../../types';
import type { HeteroDispatchDeps, HeteroDispatchInput } from '.';
import { dispatchHeteroAgent } from '.';

// Hosted External Agents: a run is queued in the agent inbox and never reaches a device.

const mocks = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
  mergeOperationMetadata: vi.fn(),
  publishAgentRuntimeInit: vi.fn(async () => 'init'),
}));

vi.mock('@/server/services/agentRuntime/CompletionLifecycle', () => ({
  CompletionLifecycle: vi.fn(function () {
    return {
      completeOperation: vi.fn(),
      recordStart: vi.fn(async () => true),
      waitForVerifyPlan: vi.fn(async () => {}),
    };
  }),
}));

vi.mock('@/server/services/agentRuntime/hooks', () => ({
  hookDispatcher: {
    canDeliver: vi.fn(() => false),
    getSerializedHooks: vi.fn(() => []),
    register: vi.fn(),
    unregister: vi.fn(),
  },
}));

vi.mock('@/server/services/heterogeneousAgent', () => ({
  HeterogeneousAgentService: vi.fn(function () {
    return {
      getHeterogeneousResumeSessionId: vi.fn(async () => undefined),
      getThreadResumeSessionId: vi.fn(async () => undefined),
    };
  }),
}));

vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signHeteroOperationJWT: vi.fn(async () => 'op-jwt'),
  signUserJWT: vi.fn(async () => 'user-jwt'),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = mocks.mergeOperationMetadata;
  },
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createAgentStateManager: () => ({ createOperationMetadata: vi.fn(async () => {}) }),
  createStreamEventManager: () => ({ publishAgentRuntimeInit: mocks.publishAgentRuntimeInit }),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { executeToolCall: mocks.executeToolCall },
}));

vi.mock('../finalizeHeteroDispatchError', () => ({
  finalizeHeteroDispatchError: vi.fn(async () => true),
}));

// The learned-expertise read is covered by `expertiseContext.test.ts`.
vi.mock('./expertiseContext', () => ({
  buildHeteroExpertiseContext: vi.fn(async () => undefined),
}));

const createDeps = (overrides: Partial<HeteroDispatchDeps> = {}) => {
  const topicModel = {
    appendRunningOperationChild: vi.fn().mockResolvedValue(true),
    findById: vi.fn().mockResolvedValue({ metadata: {} }),
    patchRunningOperation: vi.fn().mockResolvedValue(true),
    updateMetadata: vi.fn().mockResolvedValue(undefined),
    settleRunningOperation: vi.fn().mockResolvedValue({ status: 'settled' }),
  };
  const deps = {
    bindTopicWorkingDirectory: vi.fn().mockResolvedValue(undefined),
    db: {} as any,
    getMarketService: vi.fn().mockRejectedValue(new Error('market unavailable')),
    messageModel: {
      query: vi.fn().mockResolvedValue([]),
      updateMetadata: vi.fn().mockResolvedValue(undefined),
    } as any,
    resolveDeviceWorkspaceId: vi.fn().mockResolvedValue(undefined),
    topicModel: topicModel as any,
    userId: 'user-1',
    withholdGatewayToken: false,
    ...overrides,
  } satisfies HeteroDispatchDeps;
  return { deps, topicModel };
};

const createCtx = (
  agencyConfig: Record<string, unknown>,
  overrides: Partial<ExecRunContext> = {},
): ExecRunContext =>
  ({
    agentConfig: { agencyConfig, id: 'agent-1', userId: 'author-1' },
    assistantMessageId: 'asst-1',
    canUseDevice: true,
    deviceAccessReason: 'owner',
    model: 'model',
    parentMessageId: 'parent-1',
    persistAgentId: 'agent-1',
    prompt: 'hello',
    provider: 'provider',
    resolvedAgentId: 'agent-1',
    runFacts: {} as any,
    topicId: 'topic-1',
    userMessageId: 'user-msg-1',
    ...overrides,
  }) as ExecRunContext;

const createInput = (
  heteroType: HeteroDispatchInput['heteroType'],
  overrides: Partial<HeteroDispatchInput> = {},
): HeteroDispatchInput => ({
  canManageAgent: true,
  heteroType,
  isPublicWorkspaceAgent: false,
  runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [] },
  selfMessageIds: new Set(),
  ...overrides,
});

const errorResult = (fields: Record<string, unknown>) => ({
  agentId: 'agent-1',
  assistantMessageId: 'asst-1',
  autoStarted: false,
  createdAt: expect.any(String),
  operationId: expect.stringMatching(/^op_\d+_agent-1_topic-1_/),
  status: 'error',
  success: false,
  terminalReported: true,
  timestamp: expect.any(String),
  topicId: 'topic-1',
  userMessageId: 'user-msg-1',
  ...fields,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('dispatchHeteroAgent — hosted external agents', () => {
  const hostedConfig = {
    heterogeneousProvider: { delivery: 'inbox', externalAgentId: 'dot', type: 'external' },
  };

  it('queues the run in the agent inbox instead of reaching any device', async () => {
    mocks.mergeOperationMetadata.mockResolvedValue(true);
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      // No device, and a sender who may not use one: nothing here runs on a device.
      createCtx(hostedConfig, { canUseDevice: false }),
      createInput('external'),
    );

    expect(mocks.mergeOperationMetadata).toHaveBeenCalledWith(result.operationId, {
      externalInbox: {
        channel: false,
        // What the reply needs to land, whatever happens to the topic marker meanwhile.
        marker: expect.objectContaining({
          assistantMessageId: 'asst-1',
          operationId: result.operationId,
        }),
        prompt: 'hello',
        queuedAt: expect.any(String),
        state: 'pending',
      },
    });
    // The reply is written to this placeholder; it carries the run's id like a device run's turns.
    expect(deps.messageModel.updateMetadata).toHaveBeenCalledWith('asst-1', {
      operationId: result.operationId,
    });
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
    expect(mocks.publishAgentRuntimeInit).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ heteroType: 'external', status: 'created', success: true });
  });

  it('fails the run when it cannot be queued', async () => {
    mocks.mergeOperationMetadata.mockResolvedValue(false);
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(hostedConfig),
      createInput('external'),
    );

    expect(result).toStrictEqual(
      errorResult({
        error: 'Agent inbox unavailable',
        message: 'Hosted external agent queue failed',
      }),
    );
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
  });
});
