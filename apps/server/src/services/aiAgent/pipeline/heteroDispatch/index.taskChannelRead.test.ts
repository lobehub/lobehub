import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExecRunContext } from '../../types';
import type { HeteroDispatchDeps, HeteroDispatchInput } from '.';
import { dispatchHeteroAgent } from '.';

const mocks = vi.hoisted(() => ({
  createOperationMetadata: vi.fn(),
  dispatchAgentRun: vi.fn(),
  finalizeHeteroDispatchError: vi.fn(),
  publishAgentRuntimeInit: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
  recordStart: vi.fn(),
  resolveDeviceDispatchAuthorizationFailure: vi.fn(),
  resolveSandboxSessionConfig: vi.fn(),
  signHeteroOperationJWT: vi.fn(),
  signUserJWT: vi.fn(),
  spawnHeteroSandbox: vi.fn(),
}));

vi.mock('@/server/services/agentRuntime/CompletionLifecycle', () => ({
  CompletionLifecycle: vi.fn().mockImplementation(function () {
    return {
      completeOperation: vi.fn(),
      recordStart: mocks.recordStart,
      waitForVerifyPlan: vi.fn().mockResolvedValue(undefined),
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
    return { getHeterogeneousResumeSessionId: vi.fn().mockResolvedValue(undefined) };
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
      planDeviceRun: vi.fn().mockResolvedValue(null),
      resolveDeviceRowId: async (id?: string) => (id ? `row-${id}` : undefined),
    };
  }),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    dispatchAgentRun: mocks.dispatchAgentRun,
    executeToolCall: vi.fn().mockResolvedValue({ success: true }),
    readDeviceSystemInfo: mocks.readDeviceSystemInfo,
  },
}));
vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: mocks.resolveDeviceDispatchAuthorizationFailure,
}));
vi.mock('@/business/server/channel/featureGate', () => ({
  isChannelEnabled: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = vi.fn();
  },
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

vi.mock('./timeoutConfirmation', () => ({ scheduleTimedOutDispatchConfirmation: vi.fn() }));
vi.mock('../codexDeviceRuntime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  selectCodexDeviceDispatch: vi.fn().mockResolvedValue({ kind: 'exec' }),
}));

const createDeps = (): HeteroDispatchDeps =>
  ({
    bindTopicWorkingDirectory: vi.fn().mockResolvedValue(undefined),
    db: {} as any,
    getMarketService: vi.fn().mockRejectedValue(new Error('market unavailable')),
    messageModel: { query: vi.fn().mockResolvedValue([]) } as any,
    resolveDeviceWorkspaceId: vi.fn().mockResolvedValue(undefined),
    topicModel: {
      appendRunningOperationChild: vi.fn().mockResolvedValue(true),
      findById: vi.fn().mockResolvedValue({ metadata: {} }),
      patchRunningOperation: vi.fn().mockResolvedValue(true),
      settleRunningOperation: vi.fn().mockResolvedValue({ status: 'settled' }),
      updateMetadata: vi.fn().mockResolvedValue(undefined),
    } as any,
    userId: 'creator-1',
    withholdGatewayToken: false,
  }) satisfies HeteroDispatchDeps;

const createCtx = (agencyConfig: Record<string, unknown>): ExecRunContext =>
  ({
    agentConfig: { agencyConfig, id: 'agent-1', userId: 'creator-1' },
    assistantMessageId: 'asst-1',
    autoSkillIds: [],
    canUseDevice: true,
    deviceAccessReason: 'owner',
    disabledPluginIds: [],
    model: 'model',
    parentMessageId: 'parent-1',
    persistAgentId: 'agent-1',
    prompt: 'hello',
    provider: 'provider',
    resolvedAgentId: 'agent-1',
    runFacts: {} as any,
    topicId: 'topic-1',
    trigger: 'task',
    userMessageId: 'user-msg-1',
  }) as unknown as ExecRunContext;

const input: HeteroDispatchInput = {
  canManageAgent: false,
  heteroType: 'claude-code',
  isPublicWorkspaceAgent: false,
  operationTaskId: 'task-1',
  runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [] },
  selfMessageIds: new Set(),
};

const deviceConfig = {
  boundDeviceId: 'dev-1',
  executionTarget: 'device',
  heterogeneousProvider: { type: 'claude-code' },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordStart.mockResolvedValue(true);
  mocks.signHeteroOperationJWT.mockResolvedValue('op-jwt');
  mocks.signUserJWT.mockResolvedValue('user-jwt');
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue(undefined);
  mocks.resolveSandboxSessionConfig.mockResolvedValue(undefined);
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.readDeviceSystemInfo.mockResolvedValue({ ok: true, systemInfo: {} });
  mocks.publishAgentRuntimeInit.mockResolvedValue('init');
  mocks.createOperationMetadata.mockResolvedValue(undefined);
});

describe('dispatchHeteroAgent — Task run', () => {
  it.each(['task', 'chat'])(
    'lets only a run the Task started read Channels (%s)',
    async (trigger) => {
      const ctx = { ...createCtx(deviceConfig), trigger };
      await dispatchHeteroAgent(createDeps(), ctx as ExecRunContext, input);

      const reads = trigger === 'task';
      const { capabilities } = mocks.signHeteroOperationJWT.mock.calls[0][0];
      expect(capabilities.includes('channel:browse')).toBe(reads);
      expect(capabilities).not.toContain('channel:read');
      expect(capabilities).toContain('channel:post');
      const [run] = mocks.dispatchAgentRun.mock.calls[0];
      expect((run.systemContext ?? '').includes('lh channel history --channel')).toBe(reads);
      expect(run.systemContext).toContain('lh channel post');
    },
  );

  it.each([
    ['another agent', { userMessageMetadata: { agentSender: { agentId: 'a' } } }, true],
    ['a bot’s owner', { botContext: { isOwner: true }, trigger: 'bot' }, true],
    ['a bot’s guest', { botContext: { isOwner: false }, trigger: 'bot' }, false],
    ['a webhook', { trigger: 'webhook' }, true],
  ])('decides whether a run started by %s may post to Channels', async (_, facts, posts) => {
    const ctx = { ...createCtx(deviceConfig), trigger: 'cli', ...facts };
    await dispatchHeteroAgent(createDeps(), ctx as unknown as ExecRunContext, {
      ...input,
      operationTaskId: undefined,
    });
    const { capabilities } = mocks.signHeteroOperationJWT.mock.calls[0][0];
    expect(capabilities.includes('channel:post')).toBe(posts);
  });
});
