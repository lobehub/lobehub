import { computerUsePrompt, lobeHubIdentityPrompt } from '@lobechat/heterogeneous-agents';
import { HETERO_CALLER_TOOLS_RUNTIME } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { redisService } from '@/server/services/redis';

import type { ExecRunContext } from '../../types';
import type { HeteroDispatchDeps, HeteroDispatchInput } from '.';
import { dispatchHeteroAgent } from '.';

const mocks = vi.hoisted(() => ({
  createOperationMetadata: vi.fn(),
  dispatchAgentRun: vi.fn(),
  dispatchToPlatformDevice: vi.fn(),
  queueToExternalInbox: vi.fn(),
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
vi.mock('./inbox', () => ({ queueToExternalInbox: mocks.queueToExternalInbox }));
vi.mock('./expertiseContext', () => ({
  buildHeteroExpertiseContext: vi.fn(async () => 'LEARNED EXPERTISE'),
}));
vi.mock('./remote', () => ({ dispatchToPlatformDevice: mocks.dispatchToPlatformDevice }));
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

const createCtx = (agencyConfig: Record<string, unknown>): ExecRunContext =>
  ({
    agentConfig: { agencyConfig, id: 'agent-1', systemRole: 'You model parts.', userId: 'user-1' },
    assistantMessageId: 'asst-1',
    autoSkillIds: [],
    canUseDevice: true,
    deviceAccessReason: 'first-party',
    disabledPluginIds: [],
    model: 'model',
    parentMessageId: 'parent-1',
    persistAgentId: 'agent-1',
    prompt: 'make a bracket',
    provider: 'provider',
    resolvedAgentId: 'agent-1',
    runFacts: {} as any,
    topicId: 'topic-1',
    userMessageId: 'user-msg-1',
  }) as unknown as ExecRunContext;

const cadStep = {
  description: 'Run one CAD step.',
  name: 'cad_step',
  parameters: { type: 'object' },
};
const input: HeteroDispatchInput = {
  callerContexts: [
    {
      content: { text: 'Forge rules', type: 'text' },
      placement: 'stable_prefix',
      wrapper: { tag: 'forge_system' },
    },
    {
      content: { text: 'boards: 2', type: 'text' },
      placement: 'virtual_tail',
      wrapper: { tag: 'canvas' },
    },
  ],
  callerTools: [cadStep],
  canManageAgent: true,
  heteroType: 'claude-code',
  isPublicWorkspaceAgent: false,
  runAttachments: { audioList: [], fileList: [], imageList: [], videoList: [] },
  runtimePrompt: 'none',
  selfMessageIds: new Set(),
};

const deviceConfig = {
  boundDeviceId: 'dev-1',
  executionTarget: 'device',
  heterogeneousProvider: { type: 'claude-code' },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(redisService.heteroCallerTools, 'available').mockResolvedValue(true);
  mocks.recordStart.mockResolvedValue(true);
  mocks.signHeteroOperationJWT.mockResolvedValue('op-jwt');
  mocks.signUserJWT.mockResolvedValue('user-jwt');
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue(undefined);
  mocks.resolveSandboxSessionConfig.mockResolvedValue(undefined);
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.readDeviceSystemInfo.mockResolvedValue({
    ok: true,
    systemInfo: { supportedAgentRuntimes: [HETERO_CALLER_TOOLS_RUNTIME] },
  });
  mocks.publishAgentRuntimeInit.mockResolvedValue('init');
  mocks.createOperationMetadata.mockResolvedValue(undefined);
});

describe('dispatchHeteroAgent — caller tools', () => {
  it('sends the caller tools to a device that mounts them, with built-in tools off', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), input);

    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        builtinTools: 'none',
        callerTools: [cadStep],
        clientKinds: expect.any(Array),
        deviceId: 'dev-1',
      }),
    );
    expect(mocks.recordStart).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ heteroCallerTools: true }) }),
    );
  });

  it('records the API key and OAuth client that started the run on its operation row', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), {
      ...input,
      apiKeyId: 'key-1',
      oauthClientId: 'client-1',
    });

    expect(mocks.recordStart).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ apiKeyId: 'key-1', clientId: 'client-1' }),
      }),
    );
  });

  it('gives the agent only its role, the caller contexts and the request with runtimePrompt none', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), input);

    const sent = mocks.dispatchAgentRun.mock.calls[0][0];
    expect(sent.systemPrompt).toBe(
      'You model parts.\n\n<forge_system>\nForge rules\n</forge_system>',
    );
    expect(sent.systemContext).toContain('<canvas>\nboards: 2\n</canvas>');
    expect(sent.systemContext).not.toContain('<forge_system>');
    expect(sent.systemPrompt).not.toContain(lobeHubIdentityPrompt);
  });

  it('keeps LobeHub’s identity but promises no built-in tool when caller tools turn them off', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), {
      ...input,
      runtimePrompt: undefined,
    });

    const sent = mocks.dispatchAgentRun.mock.calls[0]![0];
    expect(sent.systemPrompt).toContain(lobeHubIdentityPrompt);
    expect(sent.systemPrompt).not.toContain(computerUsePrompt);
  });

  it('leaves the topic’s repositories out of a runtimePrompt none run', async () => {
    const deps = createDeps();
    (deps.topicModel.findById as any).mockResolvedValue({ metadata: { repos: ['acme/widgets'] } });

    await dispatchHeteroAgent(deps, createCtx(deviceConfig), input);

    expect(mocks.dispatchAgentRun.mock.calls[0]![0].systemContext).not.toContain('acme/widgets');
  });

  it('keeps the agent’s learned expertise, like its memory, out of a runtimePrompt none run', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), input);
    expect(mocks.dispatchAgentRun.mock.calls[0]![0].systemContext).not.toContain(
      'LEARNED EXPERTISE',
    );

    mocks.dispatchAgentRun.mockClear();
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), {
      ...input,
      runtimePrompt: undefined,
    });
    expect(mocks.dispatchAgentRun.mock.calls[0]![0].systemContext).toContain('LEARNED EXPERTISE');
  });

  it('still tells an agent that can edit files which worktree the topic works in', async () => {
    const deps = createDeps();
    (deps.topicModel.findById as any).mockResolvedValue({
      metadata: {
        boundDeviceId: 'dev-1',
        workingDirectory: '/repos/src',
        workingDirectoryConfig: {
          git: { activeWorktree: '/repos/src-worktree', branch: 'main' },
          path: '/repos/src',
        },
      },
    });

    await dispatchHeteroAgent(deps, createCtx(deviceConfig), { ...input, builtinTools: 'default' });

    expect(mocks.dispatchAgentRun.mock.calls[0]![0].systemContext).toContain('/repos/src-worktree');
  });

  it('gives no lh goal instructions to an agent without a shell', async () => {
    await dispatchHeteroAgent(
      createDeps(),
      { ...createCtx(deviceConfig), prompt: '/goal build a circuit' },
      { ...input, runtimePrompt: undefined },
    );

    expect(mocks.dispatchAgentRun.mock.calls[0]![0].systemContext).not.toContain('lh goal');
  });

  it('refuses a device whose lh cannot mount caller tools', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [] },
    });

    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), input);

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalled();
  });

  it('refuses caller tools when there is no Redis to track their calls', async () => {
    vi.spyOn(redisService.heteroCallerTools, 'available').mockResolvedValue(false);

    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), input);

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        message: 'Caller tools need Redis, which this server does not have',
      }),
    );
  });

  it('never falls back to the cloud sandbox', async () => {
    await dispatchHeteroAgent(
      createDeps(),
      createCtx({ heterogeneousProvider: { type: 'claude-code' } }),
      input,
    );

    expect(mocks.spawnHeteroSandbox).not.toHaveBeenCalled();
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
  });

  it('refuses caller tools on an agent whose runtime does not mount them yet', async () => {
    await dispatchHeteroAgent(
      createDeps(),
      createCtx({ ...deviceConfig, heterogeneousProvider: { type: 'codex' } }),
      { ...input, heteroType: 'codex' },
    );

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalled();
  });

  it('refuses caller tools on Qoder, which cannot turn its own tools off', async () => {
    await dispatchHeteroAgent(
      createDeps(),
      createCtx({ ...deviceConfig, heterogeneousProvider: { type: 'qoder' } }),
      { ...input, heteroType: 'qoder' },
    );

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalled();
  });

  it('refuses caller tools on an external agent instead of dropping them', async () => {
    await dispatchHeteroAgent(
      createDeps(),
      createCtx({ heterogeneousProvider: { type: 'openclaw' } }),
      { ...input, heteroType: 'openclaw' as never },
    );

    expect(mocks.dispatchToPlatformDevice).not.toHaveBeenCalled();
    expect(mocks.queueToExternalInbox).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalled();
  });

  it('turns built-in tools off on request even when the caller sends no tools', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), {
      ...input,
      builtinTools: 'none',
      callerTools: undefined,
    });

    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({ builtinTools: 'none' }),
    );
  });

  it('refuses built-in tools off on a device whose lh would ignore it', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [] },
    });

    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), {
      ...input,
      builtinTools: 'none',
      callerTools: undefined,
    });

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
  });

  it('refuses built-in tools off on a runtime that cannot turn them off', async () => {
    await dispatchHeteroAgent(
      createDeps(),
      createCtx({ ...deviceConfig, heterogeneousProvider: { type: 'codex' } }),
      { ...input, builtinTools: 'none', callerTools: undefined, heteroType: 'codex' },
    );

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
  });

  it('tells the device to drop the lh guide only on a runtimePrompt none run', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), input);
    expect(mocks.dispatchAgentRun.mock.calls[0]![0].runtimePrompt).toBe('none');

    mocks.dispatchAgentRun.mockClear();
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), {
      ...input,
      runtimePrompt: undefined,
    });
    expect(mocks.dispatchAgentRun.mock.calls[0]![0]).not.toHaveProperty('runtimePrompt');
  });

  it('runs a Codex agent with its own tools and no lh guide on runtimePrompt none', async () => {
    await dispatchHeteroAgent(
      createDeps(),
      createCtx({ ...deviceConfig, heterogeneousProvider: { type: 'codex' } }),
      { ...input, callerContexts: undefined, callerTools: undefined, heteroType: 'codex' },
    );

    expect(mocks.finalizeHeteroDispatchError).not.toHaveBeenCalled();
    const sent = mocks.dispatchAgentRun.mock.calls[0]![0];
    expect(sent).toMatchObject({ agentType: 'codex', runtimePrompt: 'none' });
    expect(sent).not.toHaveProperty('builtinTools');
  });

  it('tells the cloud sandbox to drop the lh guide on a runtimePrompt none run', async () => {
    const deps = createDeps();
    deps.getMarketService = vi.fn().mockResolvedValue({});
    mocks.spawnHeteroSandbox.mockResolvedValue(undefined);

    await dispatchHeteroAgent(deps, createCtx({ heterogeneousProvider: { type: 'claude-code' } }), {
      ...input,
      callerContexts: undefined,
      callerTools: undefined,
    });

    expect(mocks.spawnHeteroSandbox).toHaveBeenCalledWith(
      expect.objectContaining({ runtimePrompt: 'none' }),
    );
  });

  it('refuses caller tools named like the lobe_cc tools mounted next to them', async () => {
    await dispatchHeteroAgent(createDeps(), createCtx(deviceConfig), {
      ...input,
      builtinTools: 'default',
      callerTools: [{ name: 'ask_user_question' }],
    });

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalled();
  });
});
