import { HETEROGENEOUS_PROVIDER_BINDING_LOCAL_ONLY_ERROR } from '@lobechat/heterogeneous-agents';
import { CHANNEL_CLI_INSTRUCTIONS } from '@lobechat/prompts';
import { ChatErrorType } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HeteroSandboxSpawnError } from '@/server/services/heterogeneousAgent/sandboxSpawnError';

import { resolveDeviceDispatchError } from '../../helpers/deviceDispatchError';
import { humanizeHeteroDispatchError } from '../../helpers/heteroErrors';
import type { ExecRunContext } from '../../types';
import type { HeteroDispatchDeps, HeteroDispatchInput } from '.';
import { dispatchHeteroAgent } from '.';

const NOT_BOUND = { errorType: 'DeviceNotBound', message: 'No bound device for hetero agent' };
const DENIED = { errorType: 'DeviceAccessDenied', message: 'Device access denied' };

const codexSecret = { accountId: 'chatgpt-1', token: 'access-1', type: 'chatgpt-auth-tokens' };
const mocks = vi.hoisted(() => ({
  getCodexLogin: vi.fn(),
  completeOperation: vi.fn(),
  createOperationMetadata: vi.fn(),
  dispatchAgentRun: vi.fn(),
  isChannelEnabled: vi.fn(),
  executeToolCall: vi.fn(),
  mergeOperationMetadata: vi.fn(),
  finalizeHeteroDispatchError: vi.fn(),
  planDeviceRun: vi.fn(),
  publishAgentRuntimeInit: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
  recordStart: vi.fn(),
  waitForVerifyPlan: vi.fn(),
  resolveDeviceDispatchAuthorizationFailure: vi.fn(),
  resolveHeteroBrainRoute: vi.fn().mockResolvedValue(undefined),
  resolveSandboxSessionConfig: vi.fn(),
  scheduleTimedOutDispatchConfirmation: vi.fn(),
  selectCodexDeviceDispatch: vi.fn(),
  signHeteroOperationJWT: vi.fn(),
  signUserJWT: vi.fn(),
  spawnHeteroSandbox: vi.fn(),
}));

vi.mock('@/business/server/channel/featureGate', () => ({
  isChannelEnabled: mocks.isChannelEnabled,
}));

vi.mock('@/business/server/heteroBrainRoute', () => ({
  resolveHeteroBrainRoute: mocks.resolveHeteroBrainRoute,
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

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = mocks.mergeOperationMetadata;
  },
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createAgentStateManager: () => ({ createOperationMetadata: mocks.createOperationMetadata }),
  createStreamEventManager: () => ({ publishAgentRuntimeInit: mocks.publishAgentRuntimeInit }),
}));

vi.mock('@/server/services/agentQuota', () => ({
  AgentQuotaService: vi.fn(function () {
    return {
      planDeviceRun: mocks.planDeviceRun,
      resolveDeviceRowId: async (id?: string) => (id ? `row-${id}` : undefined),
    };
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

// The learned-expertise read is covered by `expertiseContext.test.ts`.
vi.mock('./expertiseContext', () => ({
  buildHeteroExpertiseContext: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('./timeoutConfirmation', () => ({
  scheduleTimedOutDispatchConfirmation: mocks.scheduleTimedOutDispatchConfirmation,
}));

vi.mock('@/server/services/codexHostedLogin', () => ({
  CodexHostedLoginExpiredError: class extends Error {},
  CodexHostedLoginService: class {
    getAccount = mocks.getCodexLogin;
    issueRunSecret = async () => codexSecret;
  },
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

const finalizeParams = (fields: Record<string, unknown>) => ({
  agentId: 'agent-1',
  assistantMessageId: 'asst-1',
  operationId: expect.stringMatching(/^op_/),
  topicId: 'topic-1',
  ...fields,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isChannelEnabled.mockResolvedValue(false);
  mocks.recordStart.mockResolvedValue(true);
  mocks.waitForVerifyPlan.mockResolvedValue(undefined);
  mocks.signHeteroOperationJWT.mockResolvedValue('op-jwt');
  mocks.signUserJWT.mockResolvedValue('user-jwt');
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue(undefined);
  mocks.resolveSandboxSessionConfig.mockResolvedValue(undefined);
  mocks.selectCodexDeviceDispatch.mockResolvedValue({ kind: 'exec' });
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.planDeviceRun.mockResolvedValue(null);
  mocks.executeToolCall.mockResolvedValue({ success: true });
  mocks.spawnHeteroSandbox.mockResolvedValue(undefined);
  mocks.publishAgentRuntimeInit.mockResolvedValue('init');
  mocks.createOperationMetadata.mockResolvedValue(undefined);
});

const deviceConfig = {
  boundDeviceId: 'dev-1',
  executionTarget: 'device',
  heterogeneousProvider: { type: 'claude-code' },
};

describe('Channel history context', () => {
  it.each([true, false])(
    'passes complete Channel instructions only for a reserved Channel run (%s)',
    async (channel) => {
      const { deps } = createDeps();
      const result = await dispatchHeteroAgent(
        deps,
        createCtx(deviceConfig, { trigger: channel ? 'channel' : 'user' }),
        createInput('claude-code', channel ? { reservedOperationId: 'op-channel' } : {}),
      );
      expect(result.success).toBe(true);
      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect((dispatched.systemContext ?? '').includes(CHANNEL_CLI_INSTRUCTIONS)).toBe(channel);
      const signed = mocks.signHeteroOperationJWT.mock.calls[0][0];
      expect(signed.capabilities.includes('channel:read')).toBe(channel);
    },
  );
});

describe('goal management capability', () => {
  it.each([
    // The user typed this turn, so "run a goal" works without the `/goal` prefix.
    ['a chat turn the user sent', { trigger: 'chat' }, true],
    ['a run the user scheduled', { trigger: 'scheduled', userMessageId: undefined }, true],
    // A server-started `chat` delivery (background results) writes no user row.
    ['a chat delivery with no user turn', { trigger: 'chat', userMessageId: undefined }, false],
    // Goal planning and supervision turns carry no trigger: no goal spawns goals.
    ['a goal planning turn', { trigger: undefined }, false],
    ['a bot message', { trigger: 'bot' }, false],
    ['an inbox wakeup', { trigger: 'inbox' }, false],
  ])('for %s: %s', async (_, overrides, granted) => {
    const { deps } = createDeps();
    await dispatchHeteroAgent(
      deps,
      createCtx(deviceConfig, { prompt: 'run a goal to polish the mailbox', ...overrides }),
      createInput('claude-code'),
    );
    const signed = mocks.signHeteroOperationJWT.mock.calls[0][0];
    expect(signed.capabilities.includes('goal:manage')).toBe(granted);
  });

  it('keeps it out of a Task run the user did not type', async () => {
    const { deps } = createDeps();
    await dispatchHeteroAgent(
      deps,
      createCtx(deviceConfig, { prompt: 'Implement this step of the goal', trigger: 'chat' }),
      createInput('claude-code', { operationTaskId: 'task_1' }),
    );
    const signed = mocks.signHeteroOperationJWT.mock.calls[0][0];
    expect(signed.capabilities).not.toContain('goal:manage');
  });
});

describe('dispatchHeteroAgent — preparation failures', () => {
  it('fails before dispatch when the operation JWT cannot be signed', async () => {
    mocks.signHeteroOperationJWT.mockRejectedValueOnce(new Error('no key'));
    const { deps } = createDeps();

    await expect(
      dispatchHeteroAgent(
        deps,
        createCtx({ heterogeneousProvider: { type: 'claude-code' } }),
        createInput('claude-code'),
      ),
    ).rejects.toThrow('Failed to sign operation JWT for hetero agent');
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
  });

  it('rejects a provider-bound (API auth) agent before any dispatch', async () => {
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx({
        executionTarget: 'sandbox',
        heterogeneousProvider: { authMode: 'api', type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({
        detail: HETEROGENEOUS_PROVIDER_BINDING_LOCAL_ONLY_ERROR,
        message: 'Provider-bound heterogeneous agents do not support this execution target',
      }),
    );
    expect(result).toStrictEqual(
      errorResult({
        error: HETEROGENEOUS_PROVIDER_BINDING_LOCAL_ONLY_ERROR,
        message: 'Heterogeneous agent provider binding requires Desktop local execution',
      }),
    );
    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
  });
});

describe('dispatchHeteroAgent — external agents', () => {
  const remoteConfig = (extra: Record<string, unknown> = {}) => ({
    executionTarget: 'device',
    heterogeneousProvider: { platformAgentId: 'platform-agent', type: 'openclaw' },
    ...extra,
  });

  it('refuses a sender without device access', async () => {
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig({ boundDeviceId: 'dev-1' }), { canUseDevice: false }),
      createInput('openclaw'),
    );

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({
        detail: 'This sender is not allowed to run agents on a bound device.',
        ...DENIED,
      }),
    );
    expect(result).toStrictEqual(
      errorResult({
        error: 'Device access denied',
        message: 'Remote hetero agent requires device access',
      }),
    );
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
  });

  it('names the channel when the device is limited to other channels', async () => {
    const { deps } = createDeps();

    await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig({ boundDeviceId: 'dev-1' }), {
        canUseDevice: false,
        deviceAccessReason: 'bot-channel-restricted',
      }),
      createInput('openclaw'),
    );

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({
        detail: 'Running agents on a bound device is not allowed in this channel.',
        ...DENIED,
      }),
    );
  });

  it('fails when no device is available', async () => {
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig()),
      createInput('openclaw'),
    );

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({
        detail: 'No local or connected device is available for this agent.',
        errorType: ChatErrorType.DeviceNotBound,
        message: 'No execution device for external agent',
      }),
    );
    expect(result).toStrictEqual(
      errorResult({
        error: 'No bound device',
        message: 'External agent requires a local or connected device',
      }),
    );
  });

  it('settles a failed device dispatch with the routed device on the error', async () => {
    const errorData = { code: 'DEVICE_NOT_FOUND', deviceId: 'dev-1', retryable: true };
    mocks.executeToolCall.mockResolvedValueOnce({
      error: 'DEVICE_NOT_FOUND',
      errorData,
      success: false,
    });
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig({ boundDeviceId: 'dev-1' })),
      createInput('openclaw'),
    );

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({
        detail: 'DEVICE_NOT_FOUND',
        deviceRoute: { deviceId: 'dev-1', userId: 'author-1' },
        errorData,
        ...resolveDeviceDispatchError({ device: null, raw: 'DEVICE_NOT_FOUND' }),
      }),
    );
    expect(result).toStrictEqual(
      errorResult({
        error: 'DEVICE_NOT_FOUND',
        errorData,
        message: 'Remote hetero agent dispatch failed',
      }),
    );
  });

  it('dispatches runHeteroTask to the bound device under the author principal', async () => {
    const { deps, topicModel } = createDeps({ workspaceId: 'ws-1' });

    const result = await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig({ boundDeviceId: 'dev-1' })),
      createInput('openclaw'),
    );

    expect(mocks.executeToolCall).toHaveBeenCalledWith(
      { deviceId: 'dev-1', userId: 'author-1', workspaceId: undefined },
      expect.objectContaining({ apiName: 'runHeteroTask', identifier: 'runHeteroTask' }),
      120_000,
    );
    const args = JSON.parse(mocks.executeToolCall.mock.calls[0][1].arguments);
    expect(args).toEqual({
      agentId: 'agent-1',
      agentType: 'openclaw',
      // Older device clients read the agent name from `platformAgentId`.
      externalAgentId: 'platform-agent',
      operationId: result.operationId,
      platformAgentId: 'platform-agent',
      prompt: 'hello',
      // The run's own identity on the device, scoped to posting its reply.
      runToken: 'op-jwt',
      taskId: result.operationId,
      topicId: 'topic-1',
      workspaceId: 'ws-1',
    });
    expect(mocks.signHeteroOperationJWT).toHaveBeenCalledWith(
      expect.objectContaining({
        capabilities: ['agent:notify'],
        deviceId: 'dev-1',
        operationId: result.operationId,
      }),
    );
    expect(topicModel.updateMetadata).toHaveBeenCalledWith(
      'topic-1',
      expect.objectContaining({
        runningOperation: expect.objectContaining({
          deviceId: 'dev-1',
          deviceUserId: 'author-1',
          heteroType: 'openclaw',
          operationId: result.operationId,
        }),
      }),
    );
    // Its reply lands on this placeholder, found later by the run's id (a group broadcast reads it).
    expect(deps.messageModel.updateMetadata).toHaveBeenCalledWith('asst-1', {
      operationId: result.operationId,
    });
    expect(mocks.publishAgentRuntimeInit).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      autoStarted: true,
      heteroType: 'openclaw',
      status: 'created',
      success: true,
      token: 'user-jwt',
    });
  });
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

describe('dispatchHeteroAgent — local CLI agents', () => {
  it.each([
    [
      'claude-code',
      'No device bound. Pick a device in the Execution Device switcher, or switch to Cloud sandbox.',
    ],
    ['amp', 'No device bound. Pick a local or connected device in the Execution Device switcher.'],
  ] as const)('fails an unrouted %s device run', async (heteroType, detail) => {
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx({ executionTarget: 'device', heterogeneousProvider: { type: heteroType } }),
      createInput(heteroType),
    );

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({ detail, ...NOT_BOUND }),
    );
    expect(result).toStrictEqual(
      errorResult({ error: 'No bound device', message: 'Hetero agent requires a bound device' }),
    );
  });

  it('settles a rejected native Codex selection', async () => {
    mocks.selectCodexDeviceDispatch.mockResolvedValueOnce({
      kind: 'error',
      message: 'Codex is too old',
    });
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'codex' },
      }),
      createInput('codex'),
    );

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({ detail: 'Codex is too old', message: 'Native Codex dispatch rejected' }),
    );
    expect(result).toStrictEqual(
      errorResult({ error: 'Codex is too old', message: 'Codex is too old' }),
    );
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
  });

  it('settles a device whose dispatch authorization was revoked', async () => {
    const errorData = { code: 'DEVICE_NOT_FOUND', deviceId: 'dev-1', retryable: true };
    mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValueOnce(errorData);
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({
        detail: 'DEVICE_NOT_FOUND',
        deviceRoute: { deviceId: 'dev-1', userId: 'user-1' },
        errorData,
        ...resolveDeviceDispatchError({ device: null, raw: 'DEVICE_NOT_FOUND' }),
      }),
    );
    expect(result).toStrictEqual(
      errorResult({
        error: 'DEVICE_NOT_FOUND',
        errorData,
        message: 'Hetero agent device dispatch failed',
      }),
    );
  });

  it('dispatches to the bound device and records the device route', async () => {
    const { deps, topicModel } = createDeps({ workspaceId: 'ws-1' });

    const result = await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        agentType: 'claude-code',
        deviceId: 'dev-1',
        ingestWorkspaceId: 'ws-1',
        jwt: 'op-jwt',
        operationId: result.operationId,
        prompt: 'hello',
        topicId: 'topic-1',
        userId: 'user-1',
        workspaceId: undefined,
      }),
    );
    expect(deps.bindTopicWorkingDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-1', topicId: 'topic-1' }),
    );
    expect(topicModel.patchRunningOperation).toHaveBeenCalledWith('topic-1', result.operationId, {
      deviceId: 'dev-1',
      deviceWorkspaceId: undefined,
      heteroType: 'claude-code',
    });
    expect(result).toMatchObject({ status: 'created', success: true, token: 'user-jwt' });
  });

  // Regression: every device send waited ~0.5 s for two market requests that
  // read a GitHub credential only the cloud sandbox receives.
  it('never reads the GitHub credential for a device run', async () => {
    const credsList = vi.fn().mockResolvedValue({ data: [{ id: 'cred-1', key: 'github' }] });
    const marketService = { market: { creds: { get: vi.fn(), list: credsList } } };
    const { deps } = createDeps({ getMarketService: vi.fn().mockResolvedValue(marketService) });

    await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-1' }),
    );
    expect(deps.getMarketService).not.toHaveBeenCalled();
    expect(credsList).not.toHaveBeenCalled();
  });

  // Regression: the plan was started without being waited for, so a dispatch that
  // returned first lost it and the builder's `plan state` read null all run.
  it('holds the dispatch until the verify plan has settled', async () => {
    const { deps } = createDeps();
    let settlePlan = () => {};
    mocks.waitForVerifyPlan.mockReturnValue(
      new Promise<void>((resolve) => {
        settlePlan = resolve;
      }),
    );

    const dispatch = dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );
    await vi.waitFor(() => expect(mocks.waitForVerifyPlan).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();

    settlePlan();
    await dispatch;
    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
  });

  it('dispatches to the selected device when the topic previously used a read-only drive', async () => {
    const { deps, topicModel } = createDeps();
    topicModel.findById.mockResolvedValue({ metadata: { sandboxWorkingDirectory: '.' } });
    mocks.resolveSandboxSessionConfig.mockResolvedValue({
      claim: null,
      drive: 'personal',
      executionBlocked: 'read-only',
      mode: 'ephemeral',
    });
    const result = await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );
    expect(result.success).toBe(true);
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-1' }),
    );
    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
  });

  it('sends the Claude Code account the agent is routed to', async () => {
    // Without it the device always spawned on its default login, so picking an
    // account in Manage accounts changed nothing for a device-bound agent.
    const routing = { candidates: [{ externalAccountId: 'acc-1' }], mode: 'pinned' };
    mocks.planDeviceRun.mockResolvedValueOnce({ accountIds: ['row-acc-1'], routing, skipped: [] });
    const { deps } = createDeps();
    await dispatchHeteroAgent(deps, createCtx(deviceConfig), createInput('claude-code'));

    // The routing is asked for this device, so its own account choice applies.
    expect(mocks.planDeviceRun).toHaveBeenCalledWith('agent-1', {
      deviceId: 'row-dev-1',
      provider: 'claude-code',
    });
    expect(mocks.dispatchAgentRun.mock.calls[0][0].claudeAccountRouting).toEqual(routing);
    expect(mocks.mergeOperationMetadata).toHaveBeenCalledWith(expect.any(String), {
      runAccount: expect.objectContaining({
        accountId: 'row-acc-1',
        deviceId: 'dev-1',
        source: 'device-choice',
      }),
    });
  });

  it('dispatches without account routing when the agent env picks the login or routing fails', async () => {
    const { deps } = createDeps();

    await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code', {
        heterogeneousProvider: { env: { ANTHROPIC_API_KEY: 'sk' }, type: 'claude-code' },
      }),
    );
    expect(mocks.planDeviceRun).not.toHaveBeenCalled();

    mocks.planDeviceRun.mockRejectedValueOnce(new Error('db down'));
    await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(2);
    for (const [params] of mocks.dispatchAgentRun.mock.calls)
      expect(params).not.toHaveProperty('claudeAccountRouting');
  });

  it('spawns in the source repo and names the active worktree in the context', async () => {
    // The agent created this worktree last turn and may have removed it since:
    // spawning in it failed every later turn with working_directory_not_found.
    const workingDirectoryConfig = {
      git: { activeWorktree: '/repo-wt-21058' },
      path: '/repo',
      repoType: 'github' as const,
    };
    const { deps, topicModel } = createDeps();
    topicModel.findById.mockResolvedValue({
      metadata: { boundDeviceId: 'dev-1', workingDirectory: '/repo', workingDirectoryConfig },
    });

    await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
    expect(dispatched.cwd).toBe('/repo');
    expect(dispatched.systemContext).toContain('/repo-wt-21058');
    // The worktree stays on the topic as the selected one; only the spawn cwd moved.
    expect(deps.bindTopicWorkingDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ config: workingDirectoryConfig }),
    );
  });

  it('spawns in a worktree the app created on the first send, without describing it', async () => {
    // Fixed before the first turn, so the CLI session starts — and stays — there.
    const workingDirectoryConfig = {
      git: { activeWorktree: '/wt/quiet-hill', autoCreated: true, branch: 'lobehub/quiet-hill' },
      path: '/repo',
      repoType: 'github' as const,
      sessionPath: '/wt/quiet-hill',
    };
    const { deps, topicModel } = createDeps();
    topicModel.findById.mockResolvedValue({
      metadata: {
        boundDeviceId: 'dev-1',
        workingDirectory: '/wt/quiet-hill',
        workingDirectoryConfig,
      },
    });

    await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
    expect(dispatched.cwd).toBe('/wt/quiet-hill');
    expect(dispatched.systemContext ?? '').not.toContain('<active_worktree>');
  });

  it('keeps a timed-out dispatch alive and settles it later as a device timeout', async () => {
    // Whether the run started is unknowable after a timeout: the device may
    // have received it before the ack was lost, and its CLI may already be
    // starting. Failing it now would refuse that CLI's first batch as
    // `operation-not-running`; asking the device now must not decide it either.
    const raw = JSON.stringify({ error: 'TIMEOUT', success: false, timeSinceHeartbeatMs: 70_000 });
    mocks.dispatchAgentRun.mockResolvedValueOnce({ error: raw, success: false });
    mocks.readDeviceSystemInfo.mockResolvedValue({ ok: false, reason: 'DEVICE_OFFLINE' });
    const { deps, topicModel } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx({
        boundDeviceId: 'dev-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      }),
      createInput('claude-code'),
    );

    expect(mocks.finalizeHeteroDispatchError).not.toHaveBeenCalled();
    expect(mocks.scheduleTimedOutDispatchConfirmation).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ operationId: result.operationId }),
      {
        dispatchedAt: expect.any(Date),
        finalize: expect.objectContaining({
          detail: raw,
          errorType: ChatErrorType.DeviceResponseTimeout,
          message: humanizeHeteroDispatchError('DEVICE_RESPONSE_TIMEOUT'),
        }),
        result: expect.objectContaining({ error: raw }),
      },
    );
    // Stop must still reach a run that may be live on the device.
    expect(topicModel.patchRunningOperation).toHaveBeenCalledWith(
      'topic-1',
      result.operationId,
      expect.objectContaining({ deviceId: 'dev-1' }),
    );
    expect(result).toMatchObject({ status: 'created', success: true });
    expect(mocks.readDeviceSystemInfo).not.toHaveBeenCalled();
  });

  it('never routes a device-only provider to the cloud sandbox', async () => {
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(
      deps,
      createCtx({ executionTarget: 'sandbox', heterogeneousProvider: { type: 'amp' } }),
      createInput('amp'),
    );

    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      finalizeParams({
        detail:
          'No device bound. Pick a local or connected device in the Execution Device switcher.',
        ...NOT_BOUND,
      }),
    );
    expect(result).toStrictEqual(
      errorResult({ error: 'No bound device', message: 'Hetero agent requires a bound device' }),
    );
  });
});

describe('dispatchHeteroAgent — Codex in the cloud sandbox', () => {
  const codexCtx = (over: object = {}) =>
    createCtx({ executionTarget: 'sandbox', heterogeneousProvider: { type: 'codex' } }, over);

  it('sends the run with the login kept for its user', async () => {
    mocks.getCodexLogin.mockResolvedValue({ id: 'acc-1' });
    const { deps } = createDeps({ getMarketService: vi.fn().mockResolvedValue({}) });

    const result = await dispatchHeteroAgent(deps, codexCtx(), createInput('codex'));

    expect(result.success).toBe(true);
    expect(mocks.spawnHeteroSandbox).toHaveBeenCalledWith(
      expect.objectContaining({ agentType: 'codex', codexLogin: codexSecret }),
    );
  });

  it('says to sign in instead of starting a sandbox without a login', async () => {
    mocks.getCodexLogin.mockResolvedValue(undefined);
    const { deps } = createDeps();

    const result = await dispatchHeteroAgent(deps, codexCtx(), createInput('codex'));

    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
    expect(result).toMatchObject({ error: expect.stringContaining('Sign in to Codex') });
  });

  it('keeps the login out of reach of a sender who may not use the devices', async () => {
    mocks.getCodexLogin.mockResolvedValue({ id: 'acc-1' });
    const { deps } = createDeps();

    await dispatchHeteroAgent(deps, codexCtx({ canUseDevice: false }), createInput('codex'));

    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
    expect(mocks.getCodexLogin).not.toHaveBeenCalled();
  });
});

describe('dispatchHeteroAgent — cloud sandbox', () => {
  const sandboxCtx = (env?: Record<string, string>) =>
    createCtx({
      executionTarget: 'sandbox',
      heterogeneousProvider: { env, type: 'claude-code' },
    });

  it.each([true, false, 'unavailable'] as const)(
    'gates Topic posting in sandbox dispatch (Channels availability: %s)',
    async (availability) => {
      const enabled = availability === true;
      if (availability === 'unavailable')
        mocks.isChannelEnabled.mockRejectedValueOnce(new Error('offline'));
      else mocks.isChannelEnabled.mockResolvedValueOnce(availability);
      const credsList = vi.fn().mockResolvedValue({ data: [{ id: 'cred-1', key: 'github' }] });
      const credsGet = vi.fn().mockResolvedValue({ plaintext: { access_token: 'gh-token' } });
      const marketService = { market: { creds: { get: credsGet, list: credsList } } };
      const { deps } = createDeps({ getMarketService: vi.fn().mockResolvedValue(marketService) });
      const ctx = { ...sandboxCtx(), trigger: 'chat' as const };
      const result = await dispatchHeteroAgent(deps, ctx, createInput('claude-code'));
      expect(mocks.isChannelEnabled).toHaveBeenCalledWith(deps.userId);
      const signed = mocks.signHeteroOperationJWT.mock.calls[0][0];
      expect(signed.capabilities.includes('channel:post')).toBe(enabled);
      const context = mocks.spawnHeteroSandbox.mock.calls[0][0].systemContext ?? '';
      expect(context.includes('lh channel post')).toBe(enabled);
      expect(context.includes('lh channel list')).toBe(enabled);
      const grant = {
        ...(enabled && { channelPostOperationId: result.operationId }),
        deviceExecOperationId: result.operationId,
        deviceExecWorkspaceId: deps.workspaceId,
      };
      expect(credsGet).toHaveBeenCalledWith('cred-1', { decrypt: true });
      expect(mocks.signUserJWT).toHaveBeenCalledWith('user-1', '4h', grant);
      expect(mocks.spawnHeteroSandbox).toHaveBeenCalledWith(
        expect.objectContaining({
          agentType: 'claude-code',
          githubToken: 'gh-token',
          jwt: 'user-jwt',
          marketService,
          operationId: result.operationId,
          sandbox: undefined,
        }),
      );
      expect(result).toMatchObject({ status: 'created', success: true, token: 'user-jwt' });
    },
  );

  it('skips disabled GitHub access and refuses automatic injection of a disabled login token', async () => {
    const list = vi.fn();
    const { deps } = createDeps({
      getMarketService: vi.fn().mockResolvedValue({ market: { creds: { list } } }),
    });
    const ctx = sandboxCtx({ GITHUB_CRED_KEY: 'gh-org' });
    ctx.agentConfig.chatConfig = { disabledCredentialKeys: ['gh-org', 'CLAUDE_CODE_OAUTH_TOKEN'] };
    const result = await dispatchHeteroAgent(deps, ctx, createInput('claude-code'));

    expect(list).not.toHaveBeenCalled();
    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
  });

  it('reads the GitHub credential from the workspace under a custom key', async () => {
    const credsList = vi.fn().mockResolvedValue({ data: [{ id: 'cred-2', key: 'gh-org' }] });
    const credsGet = vi.fn().mockResolvedValue({ values: { token: 'org-token' } });
    const organizationCreds = vi.fn().mockReturnValue({ get: credsGet, list: credsList });
    const marketService = { market: { organizations: { creds: organizationCreds } } };
    const { deps } = createDeps({
      getMarketService: vi.fn().mockResolvedValue(marketService),
      workspaceId: 'ws-1',
    });

    await dispatchHeteroAgent(
      deps,
      sandboxCtx({ GITHUB_CRED_KEY: 'gh-org' }),
      createInput('claude-code'),
    );

    expect(organizationCreds).toHaveBeenCalledWith({ workspaceId: 'ws-1' });
    expect(credsGet).toHaveBeenCalledWith('cred-2', { decrypt: true });
    expect(mocks.spawnHeteroSandbox).toHaveBeenCalledWith(
      expect.objectContaining({ githubToken: 'org-token', workspaceId: 'ws-1' }),
    );
  });

  it('withholds the gateway token when asked to', async () => {
    const marketService = { market: { creds: { list: vi.fn().mockResolvedValue({ data: [] }) } } };
    const { deps } = createDeps({
      getMarketService: vi.fn().mockResolvedValue(marketService),
      withholdGatewayToken: true,
    });

    const result = await dispatchHeteroAgent(deps, sandboxCtx(), createInput('claude-code'));

    expect(mocks.signUserJWT).toHaveBeenCalledTimes(1);
    expect(mocks.signUserJWT).toHaveBeenCalledWith('user-1', '4h', {
      deviceExecOperationId: result.operationId,
      deviceExecWorkspaceId: deps.workspaceId,
    });
    expect(result).toMatchObject({ success: true, token: undefined });
  });

  describe('spawn failure', () => {
    const marketService = { market: { creds: { list: vi.fn().mockResolvedValue({ data: [] }) } } };
    const credentialMissing =
      'CLAUDE_CODE_OAUTH_TOKEN 未设置。请先在凭证管理中添加该凭证后再运行 claude-code。';
    const spawnFailure = async (
      ctx: ExecRunContext,
      failure: Error | string = credentialMissing,
    ) => {
      mocks.spawnHeteroSandbox.mockRejectedValueOnce(
        typeof failure === 'string' ? new Error(failure) : failure,
      );
      const { deps } = createDeps({ getMarketService: vi.fn().mockResolvedValue(marketService) });
      await dispatchHeteroAgent(deps, ctx, createInput('claude-code'));
      await vi.waitFor(() => expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalled());
      return mocks.finalizeHeteroDispatchError.mock.calls.at(-1)![1];
    };

    /**
     * A sender without device access on a device-bound agent is degraded to the
     * sandbox. When the sandbox then fails, the reply must say why the run was
     * there at all — otherwise "the sandbox is missing a credential" reads as
     * nonsense to someone who expected the owner's device.
     */
    it('marks a sandbox run that replaced a denied device', async () => {
      const params = await spawnFailure(
        createCtx(
          {
            boundDeviceId: 'dev-1',
            executionTarget: 'device',
            heterogeneousProvider: { type: 'claude-code' },
          },
          { canUseDevice: false, deviceAccessReason: 'bot-external-sender' },
        ),
      );

      expect(params).toMatchObject({
        detail: credentialMissing,
        dispatch: {
          agentType: 'claude-code',
          deviceAccessDenied: true,
          missingCredential: 'CLAUDE_CODE_OAUTH_TOKEN',
          stage: 'sandbox_spawn',
        },
        message: 'Hetero sandbox spawn failed',
      });
    });

    const sandboxAgent = () =>
      createCtx(
        { executionTarget: 'sandbox', heterogeneousProvider: { type: 'claude-code' } },
        { canUseDevice: false },
      );

    it('keeps the code and status of a refused spawn, not its text', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const params = await spawnFailure(
        sandboxAgent(),
        new HeteroSandboxSpawnError({
          code: 'sandbox_capacity_exceeded',
          message: 'No sandbox for user_secret',
          name: 'MarketAPIError',
          status: 503,
        }),
      );

      expect(params.dispatch).toEqual({
        agentType: 'claude-code',
        errorCode: 'sandbox_capacity_exceeded',
        httpStatus: 503,
        stage: 'sandbox_spawn',
      });
      expect(consoleError).toHaveBeenCalledWith(
        '[hetero:sandbox-spawn]',
        expect.objectContaining({ errorCode: 'sandbox_capacity_exceeded', httpStatus: 503 }),
      );
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('user_secret');
      consoleError.mockRestore();
    });

    it('drops a code that is really free-form text', async () => {
      const params = await spawnFailure(
        sandboxAgent(),
        new HeteroSandboxSpawnError({ message: 'x', name: 'token abc is invalid' }),
      );

      expect(params.dispatch).toEqual({ agentType: 'claude-code', stage: 'sandbox_spawn' });
    });

    it('reads the credential from English wording too', async () => {
      const params = await spawnFailure(
        sandboxAgent(),
        'CLAUDE_CODE_OAUTH_TOKEN is not set. Add it under Credentials and retry.',
      );

      expect(params.dispatch.missingCredential).toBe('CLAUDE_CODE_OAUTH_TOKEN');
    });

    it('does not blame device access for an agent that targets the sandbox', async () => {
      const params = await spawnFailure(sandboxAgent());

      expect(params.dispatch).toEqual({
        agentType: 'claude-code',
        missingCredential: 'CLAUDE_CODE_OAUTH_TOKEN',
        stage: 'sandbox_spawn',
      });
    });

    it.each([
      'E2B_API_KEY is not set; sandbox credential configuration is incomplete',
      'Gateway Timeout',
    ])('names no credential for a failure that is not about one (%s)', async (detail) => {
      const params = await spawnFailure(sandboxAgent(), detail);

      expect(params.dispatch).toEqual({ agentType: 'claude-code', stage: 'sandbox_spawn' });
    });
  });
});

describe('explicit topic-status opt-in', () => {
  const remoteConfig = (extra: Record<string, unknown> = {}) => ({
    executionTarget: 'device',
    heterogeneousProvider: { platformAgentId: 'platform-agent', type: 'openclaw' },
    ...extra,
  });
  it('installs running with its marker before dispatch for an opted-in root event run', async () => {
    const { deps, topicModel } = createDeps();
    await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig({ boundDeviceId: 'dev-1' })),
      createInput('openclaw', { markTopicRunning: true }),
    );
    expect(topicModel.updateMetadata).toHaveBeenCalledWith(
      'topic-1',
      expect.objectContaining({
        runningOperation: expect.objectContaining({ operationId: expect.any(String) }),
      }),
      { status: 'running' },
    );
    expect(topicModel.updateMetadata.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.executeToolCall.mock.invocationCallOrder[0],
    );
  });

  it('cleans up an opted-in dispatch error through operation ownership', async () => {
    const { deps, topicModel } = createDeps();
    mocks.executeToolCall.mockResolvedValueOnce({
      success: false,
      error: 'device refused dispatch',
    });
    const result = await dispatchHeteroAgent(
      deps,
      createCtx(remoteConfig({ boundDeviceId: 'dev-1' })),
      createInput('openclaw', { markTopicRunning: true }),
    );
    expect(result.error).toBeTruthy();
    expect(topicModel.settleRunningOperation).toHaveBeenCalledWith(
      'topic-1',
      result.operationId,
      'active',
    );
  });

  it('settles an opted-in network exception before rethrowing it', async () => {
    const { deps, topicModel } = createDeps();
    mocks.executeToolCall.mockRejectedValueOnce(new Error('device connection failed'));
    await expect(
      dispatchHeteroAgent(
        deps,
        createCtx(remoteConfig({ boundDeviceId: 'dev-1' })),
        createInput('openclaw', { markTopicRunning: true }),
      ),
    ).rejects.toThrow('device connection failed');
    expect(topicModel.settleRunningOperation).toHaveBeenCalledWith(
      'topic-1',
      expect.stringMatching(/^op_/),
      'active',
    );
  });

  it('settles an opted-in marker write failure before propagating it', async () => {
    const { deps, topicModel } = createDeps();
    topicModel.updateMetadata.mockRejectedValueOnce(new Error('marker persistence failed'));
    await expect(
      dispatchHeteroAgent(
        deps,
        createCtx(remoteConfig({ boundDeviceId: 'dev-1' })),
        createInput('openclaw', { markTopicRunning: true }),
      ),
    ).rejects.toThrow('marker persistence failed');
    expect(topicModel.settleRunningOperation).toHaveBeenCalledWith(
      'topic-1',
      expect.stringMatching(/^op_/),
      'active',
    );
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
  });
});

describe('Brain-Hand topic run-account device matching', () => {
  const emptyMarketService = {
    market: { creds: { list: vi.fn().mockResolvedValue({ data: [] }) } },
  };

  it('ignores stale topic heteroRunAccount from another device when resolving brain route', async () => {
    mocks.resolveHeteroBrainRoute.mockClear();
    mocks.resolveHeteroBrainRoute.mockResolvedValue(undefined);
    const { deps, topicModel } = createDeps({
      getMarketService: vi.fn().mockResolvedValue(emptyMarketService),
    });
    topicModel.findById.mockResolvedValue({
      metadata: {
        heteroRunAccount: { accountId: 'device-login', deviceId: 'dev-old' },
      },
    });
    mocks.planDeviceRun.mockResolvedValueOnce({ kind: 'sandbox' });

    await dispatchHeteroAgent(
      deps,
      createCtx({ executionTarget: 'sandbox', heterogeneousProvider: { type: 'claude-code' } }),
      createInput('claude-code'),
    );

    expect(mocks.resolveHeteroBrainRoute).toHaveBeenCalledWith(
      expect.not.objectContaining({ accountId: expect.anything() }),
    );
  });

  it('forwards topic heteroRunAccount when its deviceId matches the current target', async () => {
    mocks.resolveHeteroBrainRoute.mockClear();
    mocks.resolveHeteroBrainRoute.mockResolvedValue(undefined);
    const { deps, topicModel } = createDeps({
      getMarketService: vi.fn().mockResolvedValue(emptyMarketService),
    });
    topicModel.findById.mockResolvedValue({
      metadata: {
        heteroRunAccount: { accountId: 'pur-pinned', deviceId: '__agent__' },
      },
    });
    mocks.planDeviceRun.mockResolvedValueOnce({ kind: 'sandbox' });

    await dispatchHeteroAgent(
      deps,
      createCtx({ executionTarget: 'sandbox', heterogeneousProvider: { type: 'claude-code' } }),
      createInput('claude-code'),
    );

    expect(mocks.resolveHeteroBrainRoute).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'pur-pinned' }),
    );
  });
});
