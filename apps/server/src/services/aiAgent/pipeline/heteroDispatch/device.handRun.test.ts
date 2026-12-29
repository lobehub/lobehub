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
  mergeMetadata: vi.fn(),
  recordStart: vi.fn(),
  resolveRunPlacement: vi.fn(),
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
      findByDeviceId: vi.fn().mockResolvedValue({
        defaultCwd: '/Users/lobehub/app',
        deviceId: 'dev-cloud-1',
        friendlyName: 'M4 Pro',
      }),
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
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn(function () {
    return { mergeMetadata: mocks.mergeMetadata };
  }),
}));
vi.mock('./handPlacement', () => ({ resolveRunPlacement: mocks.resolveRunPlacement }));
vi.mock('./handWorkspaceContext', () => ({
  formatHandWorkspaceContext: () => '<project_instructions>from the hand</project_instructions>',
  formatSelectedHandSkillsContext: () => undefined,
  resolveHandWorkspaceInit: vi.fn(),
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

const hand = {
  brainClientKinds: ['desktop'],
  device: { deviceId: 'studio', friendlyName: 'Mac Studio' },
  picked: true,
  target: {
    brainDeviceId: 'dev-cloud-1',
    deviceId: 'studio',
    deviceWorkspaceId: 'ws-1',
    path: '/Users/me/app',
  },
};

const dispatched = () => mocks.dispatchAgentRun.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordStart.mockResolvedValue(true);
  mocks.signHeteroOperationJWT.mockResolvedValue('op-jwt');
  mocks.signUserJWT.mockResolvedValue('user-jwt');
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.publishAgentRuntimeInit.mockResolvedValue('init');
  mocks.mergeMetadata.mockResolvedValue(true);
});

describe('dispatchToCliDevice — commands on another machine', () => {
  it('starts the agent on its own device, pointed at the other machine', async () => {
    mocks.resolveRunPlacement.mockResolvedValue({ hand });

    await dispatchHeteroAgent(createDeps(), createCtx(), input);

    expect(dispatched()).toMatchObject({
      brainExec: {
        deviceName: 'Mac Studio',
        handDeviceId: 'studio',
        handDeviceWorkspaceId: 'ws-1',
        handWorkingDirectory: '/Users/me/app',
        mode: 'local-system',
      },
      clientKinds: ['desktop'],
      deviceId: 'dev-cloud-1',
    });
    // No project folder: it would find a copy of the project on the busy machine.
    expect(dispatched().cwd).toBeUndefined();
    expect(dispatched().systemPrompt).toContain('run on "M4 Pro"');
    expect(dispatched().systemPrompt).toContain('device "Mac Studio"');
    expect(dispatched().systemContext).toContain('from the hand');
    // The load count reads this to charge the run to the machine it uses.
    expect(mocks.mergeMetadata).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ heteroHand: expect.objectContaining({ deviceId: 'studio' }) }),
    );
  });

  it('tells an agent that takes no system prompt through its turn instead', async () => {
    mocks.resolveRunPlacement.mockResolvedValue({ hand });
    const ctx = createCtx();
    ctx.agentConfig.agencyConfig!.heterogeneousProvider = { type: 'codex' };

    await dispatchHeteroAgent(createDeps(), ctx, { ...input, heteroType: 'codex' });

    expect(dispatched().systemPrompt).toBeUndefined();
    expect(dispatched().systemContext).toContain('lh device exec');
    expect(dispatched().systemContext).toContain('"M4 Pro"');
  });

  it('tells a run that stays how loaded its machine is, and only while it is', async () => {
    mocks.resolveRunPlacement.mockResolvedValue({
      load: { cap: 8, loadPercent: 230, runs: 9, state: 'full' },
    });
    await dispatchHeteroAgent(createDeps(), createCtx(), input);
    expect(dispatched().brainExec).toBeUndefined();
    expect(dispatched().cwd).toBe('/Users/lobehub/app');
    expect(dispatched().systemContext).toContain('9 other agent runs (it is meant to carry 8)');
    expect(dispatched().systemContext).toContain('lh device list');

    mocks.dispatchAgentRun.mockClear();
    mocks.resolveRunPlacement.mockResolvedValue({
      load: { cap: 8, loadPercent: 20, runs: 1, state: 'idle' },
    });
    await dispatchHeteroAgent(createDeps(), createCtx(), input);
    expect(dispatched().systemContext ?? '').not.toContain('is busy');
  });
});
