import { ChatErrorType, HETERO_BRAIN_LOCAL_PROXY_RUNTIME } from '@lobechat/types';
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
  resolveDeviceAgentRunCredential: vi.fn(),
  resolveDeviceDispatchAuthorizationFailure: vi.fn(),
  signHeteroOperationJWT: vi.fn(),
  signUserJWT: vi.fn(),
}));

vi.mock('@/business/server/deviceAgentRunCredential', () => ({
  resolveDeviceAgentRunCredential: mocks.resolveDeviceAgentRunCredential,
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
vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      findByDeviceId: vi.fn().mockResolvedValue(undefined),
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));
vi.mock('@/server/services/managedDeviceCredential/run', () => ({
  issueRunCredentialTicket: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../finalizeHeteroDispatchError', () => ({
  finalizeHeteroDispatchError: mocks.finalizeHeteroDispatchError,
}));
vi.mock('./expertiseContext', () => ({
  buildHeteroExpertiseContext: vi.fn(async () => undefined),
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
    userId: 'user-1',
    withholdGatewayToken: false,
  }) satisfies HeteroDispatchDeps;

const createCtx = (): ExecRunContext =>
  ({
    agentConfig: {
      agencyConfig: {
        boundDeviceId: 'dev-cloud-1',
        executionTarget: 'device',
        heterogeneousProvider: { type: 'claude-code' },
      },
      id: 'agent-1',
      systemRole: '',
      userId: 'user-1',
    },
    assistantMessageId: 'asst-1',
    autoSkillIds: [],
    canUseDevice: true,
    deviceAccessReason: 'first-party',
    disabledPluginIds: [],
    model: 'claude-code',
    parentMessageId: 'parent-1',
    persistAgentId: 'agent-1',
    prompt: 'hello',
    provider: 'claude-code',
    resolvedAgentId: 'agent-1',
    runFacts: {} as any,
    topicId: 'topic-1',
    userMessageId: 'user-msg-1',
  }) as unknown as ExecRunContext;

const input: HeteroDispatchInput = {
  canManageAgent: true,
  heteroType: 'claude-code',
  isPublicWorkspaceAgent: false,
  runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [] },
  selfMessageIds: new Set(),
};

const LOCAL_PROXY_CREDENTIAL = {
  provider: 'claude-code' as const,
  secret: {
    expiresAt: '2027-01-01T00:00:00.000Z',
    token: 'sk-ant-oat-secret',
    type: 'claude-oauth-local-proxy' as const,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordStart.mockResolvedValue(true);
  mocks.signHeteroOperationJWT.mockResolvedValue('op-jwt');
  mocks.signUserJWT.mockResolvedValue('user-jwt');
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue(undefined);
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.publishAgentRuntimeInit.mockResolvedValue('init');
  mocks.createOperationMetadata.mockResolvedValue(undefined);
  mocks.resolveDeviceAgentRunCredential.mockResolvedValue(LOCAL_PROXY_CREDENTIAL);
});

describe('dispatchToCliDevice — local credential proxy capability gate', () => {
  it('dispatches claude-oauth-local-proxy and pins clientKinds when the device advertises hetero-brain-local-proxy-v1', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_LOCAL_PROXY_RUNTIME] },
    });

    await dispatchHeteroAgent(createDeps(), createCtx(), input);

    expect(mocks.readDeviceSystemInfo).toHaveBeenCalledWith('user-1', 'dev-cloud-1', undefined, {
      clientKinds: ['cli'],
    });
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        clientKinds: ['cli'],
        deviceId: 'dev-cloud-1',
        runCredential: LOCAL_PROXY_CREDENTIAL,
      }),
    );
  });

  it('fails closed with DeviceClientUnsupported when the device CLI does not advertise hetero-brain-local-proxy-v1', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: ['deny-tool-permissions-v1'] },
    });

    const result = await dispatchHeteroAgent(createDeps(), createCtx(), input);

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        errorType: ChatErrorType.DeviceClientUnsupported,
      }),
    );
    expect(result).toMatchObject({
      error: expect.stringContaining('lh update'),
    });
  });

  it('fails closed without dispatching when the device is unreachable during local-proxy capability probe', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: false,
      reason: 'DEVICE_NOT_FOUND',
    });

    const result = await dispatchHeteroAgent(createDeps(), createCtx(), input);

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        detail: expect.stringContaining('local credential proxy isolation'),
      }),
    );
    expect(result).toMatchObject({
      error: expect.stringContaining('local credential proxy isolation'),
    });
  });

  it('does not probe local-proxy capability when no claude-oauth-local-proxy credential is dispatched', async () => {
    mocks.resolveDeviceAgentRunCredential.mockResolvedValue(undefined);

    await dispatchHeteroAgent(createDeps(), createCtx(), input);

    expect(mocks.readDeviceSystemInfo).not.toHaveBeenCalled();
    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
  });
});
