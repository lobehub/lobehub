import { ChatErrorType } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExecRunContext } from '../../types';
import type { HeteroDispatchDeps, HeteroDispatchInput } from '.';
import { dispatchHeteroAgent } from '.';

const mocks = vi.hoisted(() => ({
  completeOperation: vi.fn(),
  createOperationMetadata: vi.fn(),
  dispatchAgentRun: vi.fn(),
  executeToolCall: vi.fn(),
  finalizeHeteroDispatchError: vi.fn(),
  planDeviceRouting: vi.fn(),
  poolSchedule: vi.fn(),
  publishAgentRuntimeInit: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
  recordStart: vi.fn(),
  waitForVerifyPlan: vi.fn(),
  resolveDeviceDispatchAuthorizationFailure: vi.fn(),
  resolveSandboxSessionConfig: vi.fn(),
  scheduleTimedOutDispatchConfirmation: vi.fn(),
  selectCodexDeviceDispatch: vi.fn(),
  signHeteroOperationJWT: vi.fn(),
  signUserJWT: vi.fn(),
  spawnHeteroSandbox: vi.fn(),
}));

vi.mock('@/server/services/agentRuntime/CompletionLifecycle', () => ({
  CompletionLifecycle: vi.fn().mockImplementation(function () {
    return {
      completeOperation: mocks.completeOperation,
      recordStart: mocks.recordStart,
      waitForVerifyPlan: mocks.waitForVerifyPlan,
    };
  }),
}));

vi.mock('@/server/services/agentRuntime/hooks', () => ({
  hookDispatcher: {
    canDeliver: vi.fn().mockReturnValue(false),
    getSerializedHooks: vi.fn().mockReturnValue([]),
    register: vi.fn(),
    unregister: vi.fn(),
  },
}));

vi.mock('@/server/services/heterogeneousAgent', () => ({
  HeterogeneousAgentService: vi.fn().mockImplementation(function () {
    return {
      getHeterogeneousResumeSessionId: vi.fn().mockResolvedValue(undefined),
      getThreadResumeSessionId: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signHeteroOperationJWT: mocks.signHeteroOperationJWT,
  signUserJWT: mocks.signUserJWT,
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createAgentStateManager: () => ({ createOperationMetadata: mocks.createOperationMetadata }),
  createStreamEventManager: () => ({ publishAgentRuntimeInit: mocks.publishAgentRuntimeInit }),
}));

vi.mock('@/server/services/agentQuota', () => ({
  AgentQuotaService: vi.fn(function () {
    return {
      planDeviceRouting: mocks.planDeviceRouting,
      resolveDeviceRowId: async (id?: string) => (id ? `row-${id}` : undefined),
    };
  }),
}));

vi.mock('@/server/services/agentQuota/accountPool', () => ({
  AgentAccountPoolService: vi.fn(function () {
    return { schedule: mocks.poolSchedule };
  }),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    dispatchAgentRun: mocks.dispatchAgentRun,
    executeToolCall: mocks.executeToolCall,
    readDeviceSystemInfo: mocks.readDeviceSystemInfo,
  },
}));

vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: mocks.resolveDeviceDispatchAuthorizationFailure,
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      findByDeviceId: vi.fn().mockResolvedValue(undefined),
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('@/server/services/sandbox/session', () => ({
  resolveSandboxSessionConfig: mocks.resolveSandboxSessionConfig,
}));

vi.mock('@/server/services/heterogeneousAgent/sandboxRunner', () => ({
  spawnHeteroSandbox: mocks.spawnHeteroSandbox,
}));

vi.mock('../finalizeHeteroDispatchError', () => ({
  finalizeHeteroDispatchError: mocks.finalizeHeteroDispatchError,
}));

vi.mock('./timeoutConfirmation', () => ({
  scheduleTimedOutDispatchConfirmation: mocks.scheduleTimedOutDispatchConfirmation,
}));

vi.mock('../codexDeviceRuntime', () => ({
  selectCodexDeviceDispatch: mocks.selectCodexDeviceDispatch,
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordStart.mockResolvedValue(true);
  mocks.waitForVerifyPlan.mockResolvedValue(undefined);
  mocks.signHeteroOperationJWT.mockResolvedValue('op-jwt');
  mocks.signUserJWT.mockResolvedValue('user-jwt');
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue(undefined);
  mocks.resolveSandboxSessionConfig.mockResolvedValue(undefined);
  mocks.selectCodexDeviceDispatch.mockResolvedValue({ kind: 'exec' });
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.planDeviceRouting.mockResolvedValue(null);
  mocks.executeToolCall.mockResolvedValue({ success: true });
  mocks.spawnHeteroSandbox.mockResolvedValue(undefined);
  mocks.publishAgentRuntimeInit.mockResolvedValue('init');
  mocks.createOperationMetadata.mockResolvedValue(undefined);
});

// Split from index.branches.test.ts: a run of an agent bound to a subscription account pool.
describe('dispatchHeteroAgent — account pool runs', () => {
  it('dispatches a pool-bound agent to the scheduled device with only the scheduled account', async () => {
    mocks.poolSchedule.mockResolvedValueOnce({
      assignment: {
        accountId: 'acc-row',
        deviceId: 'pool-box',
        poolId: 'pool-1',
        routed: { externalAccountId: 'ext-1', name: 'Team 20x' },
      },
      ok: true,
    });
    const { deps } = createDeps();

    await dispatchHeteroAgent(
      deps,
      createCtx(
        {
          accountPoolId: 'pool-1',
          boundDeviceId: 'dev-1',
          executionTarget: 'device',
          heterogeneousProvider: { type: 'claude-code' },
        },
        { deviceAccessReason: 'first-party' },
      ),
      createInput('claude-code'),
    );

    expect(mocks.planDeviceRouting).not.toHaveBeenCalled();
    const [params] = mocks.dispatchAgentRun.mock.calls[0];
    expect(params.deviceId).toBe('pool-box');
    expect(params.claudeAccountRouting).toEqual({
      candidates: [{ externalAccountId: 'ext-1', name: 'Team 20x' }],
      mode: 'pinned',
      // The device drops its env API keys for a pool run.
      poolRouted: true,
    });
  });

  it('sends a Codex pool run its pinned account as Codex routing', async () => {
    mocks.poolSchedule.mockResolvedValueOnce({
      assignment: {
        accountId: 'acc-row',
        deviceId: 'pool-box',
        poolId: 'pool-1',
        clientKinds: ['cli'],
        routed: { externalAccountId: 'seat-1', name: 'seat@example.com' },
      },
      ok: true,
    });
    const { deps } = createDeps();

    await dispatchHeteroAgent(
      deps,
      createCtx(
        {
          accountPoolId: 'pool-1',
          executionTarget: 'device',
          heterogeneousProvider: { type: 'codex' },
        },
        { deviceAccessReason: 'first-party' },
      ),
      createInput('codex'),
    );

    const [params] = mocks.dispatchAgentRun.mock.calls[0];
    expect(params.deviceId).toBe('pool-box');
    expect(params.codexAccountRouting).toEqual({
      candidates: [{ externalAccountId: 'seat-1', name: 'seat@example.com' }],
      mode: 'pinned',
      poolRouted: true,
    });
    expect(params).not.toHaveProperty('claudeAccountRouting');
    // Only the connection the pool checked may take the run.
    expect(params.clientKinds).toEqual(['cli']);
  });

  it('judges native Codex support only on the connection the pool pinned', async () => {
    mocks.poolSchedule.mockResolvedValueOnce({
      assignment: {
        accountId: 'acc-row',
        clientKinds: ['desktop'],
        deviceId: 'pool-box',
        poolId: 'pool-1',
        routed: { externalAccountId: 'seat-1' },
      },
      ok: true,
    });
    mocks.readDeviceSystemInfo.mockResolvedValue({ ok: true, systemInfo: {} });
    const { deps } = createDeps();

    await dispatchHeteroAgent(
      deps,
      createCtx(
        {
          accountPoolId: 'pool-1',
          executionTarget: 'device',
          heterogeneousProvider: { type: 'codex' },
        },
        { deviceAccessReason: 'first-party' },
      ),
      createInput('codex'),
    );

    const { readSystemInfo } = mocks.selectCodexDeviceDispatch.mock.calls[0][0];
    // An older `lh connect` on the same machine must not win the native probe.
    await expect(readSystemInfo(['cli'])).resolves.toEqual({
      ok: false,
      reason: 'NO_CAPABLE_CONNECTION',
    });
    expect(mocks.readDeviceSystemInfo).not.toHaveBeenCalled();
    await readSystemInfo(['desktop']);
    expect(mocks.readDeviceSystemInfo).toHaveBeenCalledWith('user-1', 'pool-box', undefined, {
      clientKinds: ['desktop'],
    });
  });

  it('fails a pool-bound run with the pool reason when no account can take it', async () => {
    mocks.poolSchedule.mockResolvedValueOnce({ ok: false, poolId: 'pool-1', reason: 'offline' });
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(
        {
          accountPoolId: 'pool-1',
          executionTarget: 'device',
          heterogeneousProvider: { type: 'claude-code' },
        },
        { deviceAccessReason: 'first-party' },
      ),
      createInput('claude-code'),
    );

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: false });
    // Its own error type and data, so the client shows the pool card.
    expect(mocks.finalizeHeteroDispatchError.mock.calls[0][1]).toMatchObject({
      detail: expect.stringContaining('No device signed in'),
      errorData: { code: 'ACCOUNT_POOL_UNAVAILABLE', poolId: 'pool-1', reason: 'offline' },
      errorType: ChatErrorType.AccountPoolUnavailable,
    });
  });

  it('keeps a device-mode agent on its device and leaves the pool unscheduled', async () => {
    const { deps } = createDeps();

    await dispatchHeteroAgent(
      deps,
      createCtx(
        {
          accountPoolId: 'pool-1',
          boundDeviceId: 'dev-1',
          executionTarget: 'device',
          heterogeneousProvider: { type: 'claude-code' },
          subscriptionMode: 'device',
        },
        { deviceAccessReason: 'first-party' },
      ),
      createInput('claude-code'),
    );

    expect(mocks.poolSchedule).not.toHaveBeenCalled();
    const [params] = mocks.dispatchAgentRun.mock.calls[0];
    expect(params.deviceId).toBe('dev-1');
    expect(params.claudeAccountRouting?.poolRouted).toBeUndefined();
  });

  it('records the pool account and device on the assistant message', async () => {
    mocks.poolSchedule.mockResolvedValueOnce({
      assignment: {
        accountId: 'acc-row',
        deviceId: 'pool-box',
        poolId: 'pool-1',
        routed: { externalAccountId: 'ext-1', name: 'Team 20x' },
      },
      ok: true,
    });
    const { deps } = createDeps();

    await dispatchHeteroAgent(
      deps,
      createCtx(
        { accountPoolId: 'pool-1', heterogeneousProvider: { type: 'claude-code' } },
        { deviceAccessReason: 'first-party' },
      ),
      createInput('claude-code'),
    );

    expect(deps.messageModel.updateMetadata).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        subscriptionRoute: expect.objectContaining({
          accountName: 'Team 20x',
          deviceId: 'pool-box',
          mode: 'pool',
        }),
      }),
    );
  });
});
