import {
  HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME,
  HETERO_BRAIN_EXEC_RUNTIME,
  HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
  HETERO_CODEX_LOCAL_PROXY_RUNTIME,
  HETERO_HAND_PROXY_RUNTIME,
} from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as DispatchUtils from './utils';

const mocks = vi.hoisted(() => ({
  afterWork: [] as (() => Promise<unknown> | unknown)[],
  dispatchAgentRun: vi.fn(),
  executeToolCall: vi.fn(),
  failHeteroDispatch: vi.fn(),
  findByDeviceId: vi.fn(),
  findWakeableManagedDevices: vi.fn(),
  findWorkspaceDeviceById: vi.fn(),
  gitBranch: vi.fn(),
  gitWorkingTreeStatus: vi.fn(),
  initWorkspace: vi.fn(),
  isRunningOnTopic: vi.fn(),
  issueHandExecEnvTicket: vi.fn(),
  mergeMetadata: vi.fn(),
  mutatePersonalDeviceWorkingDirs: vi.fn(),
  mutateWorkspaceDeviceWorkingDirs: vi.fn(),
  queryDeviceSystemInfo: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
  recordHeteroDeviceRoute: vi.fn(),
  registerDeviceRunWorkingDirectory: vi.fn(),
  resolveAuthFailure: vi.fn(),
  waitForManagedDeviceOnline: vi.fn(),
  wakeManagedDeviceOrReason: vi.fn(),
}));

vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (work: () => Promise<unknown> | unknown) => {
    mocks.afterWork.push(work);
  },
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    isRunningOnTopic = mocks.isRunningOnTopic;
    mergeMetadata = mocks.mergeMetadata;
  },
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findByDeviceId = mocks.findByDeviceId;
    findWorkspaceDeviceById = mocks.findWorkspaceDeviceById;
    mutatePersonalDeviceWorkingDirs = mocks.mutatePersonalDeviceWorkingDirs;
    mutateWorkspaceDeviceWorkingDirs = mocks.mutateWorkspaceDeviceWorkingDirs;
  },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    dispatchAgentRun: mocks.dispatchAgentRun,
    executeToolCall: mocks.executeToolCall,
    gitBranch: mocks.gitBranch,
    gitWorkingTreeStatus: mocks.gitWorkingTreeStatus,
    initWorkspace: mocks.initWorkspace,
    queryDeviceSystemInfo: mocks.queryDeviceSystemInfo,
    readDeviceSystemInfo: mocks.readDeviceSystemInfo,
  },
}));
vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: mocks.resolveAuthFailure,
}));
vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  findWakeableManagedDevices: mocks.findWakeableManagedDevices,
  waitForManagedDeviceOnline: mocks.waitForManagedDeviceOnline,
  wakeManagedDeviceOrReason: mocks.wakeManagedDeviceOrReason,
}));
vi.mock('@/server/services/deviceGateway/managedDeviceUnavailable', () => ({
  describeUnavailableManagedDevice: vi.fn(),
}));
vi.mock('@/server/services/managedDeviceCredential/run', () => ({
  issueHandExecEnvTicket: mocks.issueHandExecEnvTicket,
}));
vi.mock('@/server/services/worktreeCleanup', () => ({
  restoreOwnedWorktreeBeforeServerRun: vi.fn(),
}));
vi.mock('../deviceRunWorkingDirectory', () => ({
  registerDeviceRunWorkingDirectory: mocks.registerDeviceRunWorkingDirectory,
}));
vi.mock('./deviceRoute', () => ({
  recordHeteroDeviceRoute: mocks.recordHeteroDeviceRoute,
}));
vi.mock('./utils', async (importOriginal) => {
  const actual = await importOriginal<typeof DispatchUtils>();
  return { ...actual, failHeteroDispatch: mocks.failHeteroDispatch };
});

const { dispatchBrainHandRun } = await import('./brainHand');

const runAfterResponse = async () => {
  const work = mocks.afterWork.splice(0);
  for (const fn of work) await fn();
};

const createBaseInput = () => ({
  deps: {
    bindTopicWorkingDirectory: vi.fn().mockResolvedValue(undefined),
    db: {} as any,
    getMarketService: vi.fn(),
    messageModel: {} as any,
    resolveDeviceWorkspaceId: vi.fn(),
    topicModel: { patchRunningOperation: vi.fn().mockResolvedValue(true) } as any,
    userId: 'u_1',
    withholdGatewayToken: true,
  },
  prepared: {
    agentSystemContext: undefined,
    bareRuntime: false,
    callerToolConflict: undefined,
    channelPost: false,
    conversationHistory: undefined,
    expertiseContext: undefined,
    heteroExecArgs: ['--model', 'claude-sonnet-4-6'],
    heteroParams: {
      agentType: 'claude-code' as const,
      assistantMessageId: 'msg_asst',
      jwt: 'op_jwt',
      operationId: 'op_1',
      prompt: 'Inspect the repo',
      topicId: 'tpc_1',
      userId: 'u_1',
    },
    resumeSessionId: undefined,
    sandbox: { cwd: '/workspace', mode: 'ephemeral' as const },
    topic: { id: 'tpc_1', metadata: {} },
    topicRepos: [],
    unansweredUserTurns: undefined,
  } as any,
  run: {
    agentId: 'agt_1',
    assistantMessageId: 'msg_asst',
    operationId: 'op_1',
    topicId: 'tpc_1',
    userMessageId: 'msg_u1',
  },
});

describe('dispatchBrainHandRun', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.afterWork.length = 0;
    mocks.isRunningOnTopic.mockResolvedValue(true);
    mocks.findWakeableManagedDevices.mockResolvedValue([]);
    mocks.resolveAuthFailure.mockResolvedValue(undefined);
    mocks.findByDeviceId.mockResolvedValue({
      defaultCwd: '/Users/dev/project',
      deviceId: 'dev_hand_mac',
      platform: 'darwin',
    });
    mocks.queryDeviceSystemInfo.mockResolvedValue(undefined);
    mocks.gitBranch.mockResolvedValue(undefined);
    mocks.gitWorkingTreeStatus.mockResolvedValue(undefined);
    mocks.dispatchAgentRun.mockResolvedValue({ success: true });
    mocks.executeToolCall.mockResolvedValue({ success: true });
    mocks.failHeteroDispatch.mockResolvedValue({ error: 'failed', success: false });
    mocks.initWorkspace.mockResolvedValue(undefined);
    mocks.mutatePersonalDeviceWorkingDirs.mockResolvedValue([]);
    mocks.mutateWorkspaceDeviceWorkingDirs.mockResolvedValue([]);
  });

  it('fails closed when the Brain node does not advertise hetero-hand-proxy-v1', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: ['hetero-caller-tools-v1'] },
    });
    const { deps, prepared, run } = createBaseInput();

    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'hand-proxy' },
      handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
      heteroType: 'claude-code',
      prepared,
    });

    expect(result).toMatchObject({ success: false });
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.mergeMetadata).not.toHaveBeenCalled();
  });

  it('persists heteroHand on the operation and dispatches locked-down Claude Code to the Brain while binding cwd to the Hand', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [HETERO_HAND_PROXY_RUNTIME] },
    });
    const { deps, prepared, run } = createBaseInput();
    const runCredential = {
      provider: 'claude-code' as const,
      secret: {
        expiresAt: '2027-01-01T00:00:00Z',
        token: 'sk-ant-oat-secret',
        type: 'claude-oauth-token' as const,
      },
    };

    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: 'Be concise.' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'hand-proxy', runCredential },
      handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
      heteroType: 'claude-code',
      prepared,
    });

    expect(result).toBeUndefined();
    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op_1', {
      heteroHand: {
        deviceId: 'dev_hand_mac',
        mode: 'local-system',
        workingDirectory: '/Users/dev/project',
      },
    });
    expect(deps.bindTopicWorkingDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev_hand_mac', topicId: 'tpc_1' }),
    );
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: undefined,
        deviceId: 'dev_brain_1',
        handTools: 'local-system',
        runCredential,
      }),
    );
    expect(mocks.recordHeteroDeviceRoute).toHaveBeenCalledWith(
      deps,
      'op_1',
      expect.objectContaining({ deviceId: 'dev_brain_1', heteroType: 'claude-code' }),
    );
  });

  it('routes sandbox Hand plan to cloud-sandbox handTools on the Brain', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [HETERO_HAND_PROXY_RUNTIME] },
    });
    const { deps, prepared, run } = createBaseInput();

    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'hand-proxy' },
      handPlan: { kind: 'sandbox', target: 'sandbox' },
      heteroType: 'claude-code',
      prepared,
    });

    expect(result).toBeUndefined();
    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op_1', {
      heteroHand: { mode: 'cloud-sandbox' },
    });
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: undefined,
        deviceId: 'dev_brain_1',
        handTools: 'cloud-sandbox',
      }),
    );
  });

  it('degrades Hand to cloud-sandbox when handPlan targets the Brain device itself and records planPurchaseId', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [HETERO_HAND_PROXY_RUNTIME] },
    });
    const { deps, prepared, run } = createBaseInput();
    const runCredential = {
      provider: 'claude-code' as const,
      secret: {
        expiresAt: '2027-01-01T00:00:00Z',
        token: 'sk-ant-oat-secret',
        type: 'claude-oauth-token' as const,
      },
    };

    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: {
        brainDeviceId: 'dev_brain_1',
        mode: 'hand-proxy',
        planPurchaseId: 'pur_claude_1',
        runCredential,
      },
      handPlan: { deviceId: 'dev_brain_1', kind: 'device', target: 'device' },
      heteroType: 'claude-code',
      prepared,
    });

    expect(result).toBeUndefined();
    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op_1', {
      heteroHand: { mode: 'cloud-sandbox' },
    });
    expect(mocks.mergeMetadata).toHaveBeenCalledWith(
      'op_1',
      expect.objectContaining({
        runAccount: expect.objectContaining({
          deviceId: 'dev_brain_1',
          purchaseId: 'pur_claude_1',
          source: 'plan',
        }),
      }),
    );
    expect(deps.bindTopicWorkingDirectory).not.toHaveBeenCalled();
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: undefined,
        deviceId: 'dev_brain_1',
        handTools: 'cloud-sandbox',
        runCredential,
      }),
    );
  });

  describe('failure type', () => {
    const dispatch = () => {
      const { deps, prepared, run } = createBaseInput();
      return dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: { brainDeviceId: 'dev_brain_1' },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });
    };
    const failure = () => mocks.failHeteroDispatch.mock.calls[0][2];

    beforeEach(() => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
    });

    it.each([
      ['has no live connection', 'DEVICE_OFFLINE', 'ManagedDeviceUnreachable'],
      ['has no capable client', 'NO_CAPABLE_CONNECTION', 'ManagedDeviceUnreachable'],
      [
        'cannot be reached through a gateway',
        'GATEWAY_NOT_CONFIGURED',
        'DeviceGatewayNotConfigured',
      ],
    ])('counts a Brain that %s as a platform failure', async (_, error, errorType) => {
      mocks.dispatchAgentRun.mockResolvedValue({ error, success: false });
      await dispatch();

      expect(failure()).toMatchObject({ errorType });
    });

    it.each([
      ['is refused for the plan limit', 'quota', 'ManagedDeviceConcurrencyLimitExceeded'],
      ['fails', 'provider_error', 'ManagedDeviceWakeFailed'],
      ['is accepted but never comes online', undefined, 'ManagedDeviceWakeFailed'],
    ])('names an unreachable Brain whose wake %s', async (_, reason, errorType) => {
      mocks.readDeviceSystemInfo.mockResolvedValue({ ok: false, reason: 'unreachable' });
      mocks.findWakeableManagedDevices.mockResolvedValue([
        { deviceId: 'dev_brain_1', scope: 'personal' },
      ]);
      mocks.wakeManagedDeviceOrReason.mockResolvedValue(reason);
      mocks.waitForManagedDeviceOnline.mockResolvedValue(false);
      const result = await dispatch();

      if (reason === undefined) {
        // Accepted wake returns immediately and waits asynchronously after the HTTP response.
        expect(result).toBeUndefined();
        expect(mocks.afterWork).toHaveLength(1);
        await runAfterResponse();
      } else {
        expect(mocks.afterWork).toHaveLength(0);
      }

      expect(failure()).toMatchObject({ errorType });
      expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    });

    it('asks for a new binding when the Hand device is gone', async () => {
      mocks.resolveAuthFailure.mockResolvedValue({ code: 'DEVICE_NOT_FOUND' });
      await dispatch();

      expect(failure()).toMatchObject({ errorType: 'DeviceBindingStale' });
    });
  });

  describe('device-exec mode', () => {
    const relayCredential = {
      provider: 'claude-code' as const,
      secret: {
        baseUrl: 'https://relay.lobe.test/claude',
        expiresAt: '2027-01-01T00:00:00Z',
        token: 'relay-run-jwt',
        type: 'anthropic-relay' as const,
      },
    };

    it('fails closed if given a raw claude-oauth-token in device-exec mode', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      const { deps, prepared, run } = createBaseInput();

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: {
            provider: 'claude-code',
            secret: {
              expiresAt: '2027-01-01T00:00:00Z',
              token: 'sk-ant-oat-raw',
              type: 'claude-oauth-token',
            },
          },
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toMatchObject({ success: false });
      expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    });

    it('fails closed when the Brain node does not advertise hetero-brain-exec-v1', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_HAND_PROXY_RUNTIME] },
      });
      const { deps, prepared, run } = createBaseInput();

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: relayCredential,
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toMatchObject({ success: false });
      expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    });

    it('dispatches pre-bound brainExec without handTools using relay credential and native harness', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.findByDeviceId.mockResolvedValue({
        defaultCwd: '/Users/dev/project',
        deviceId: 'dev_hand_mac',
        friendlyName: 'MacBook Pro',
        platform: 'darwin',
      });
      const { deps, prepared, run } = createBaseInput();

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: 'Be crisp.' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          planPurchaseId: 'pur_claude_1',
          runCredential: relayCredential,
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toBeUndefined();
      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect(dispatched).toMatchObject({
        brainExec: {
          deviceName: 'MacBook Pro',
          handDeviceId: 'dev_hand_mac',
          handWorkingDirectory: '/Users/dev/project',
          mode: 'local-system',
        },
        cwd: undefined,
        deviceId: 'dev_brain_1',
        runCredential: relayCredential,
      });
      expect(dispatched.handTools).toBeUndefined();
      expect(dispatched.systemPrompt).toContain('lh device read');
      expect(dispatched.systemPrompt).toContain('MacBook Pro');
    });

    it('fails closed when claude-oauth-local-proxy is dispatched to a Brain node without hetero-brain-local-proxy-v1', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      const { deps, prepared, run } = createBaseInput();

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: {
            provider: 'claude-code',
            secret: {
              expiresAt: '2027-01-01T00:00:00Z',
              token: 'sk-ant-oat-local-proxy',
              type: 'claude-oauth-local-proxy',
            },
          },
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toMatchObject({ success: false });
      expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    });

    it('dispatches claude-oauth-local-proxy when the Brain node advertises hetero-brain-local-proxy-v1', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: {
          supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME, HETERO_BRAIN_LOCAL_PROXY_RUNTIME],
        },
      });
      mocks.findByDeviceId.mockResolvedValue({
        defaultCwd: '/Users/dev/project',
        deviceId: 'dev_hand_mac',
        friendlyName: 'MacBook Pro',
        platform: 'darwin',
      });
      const { deps, prepared, run } = createBaseInput();
      const localProxyCredential = {
        provider: 'claude-code' as const,
        secret: {
          expiresAt: '2027-01-01T00:00:00Z',
          token: 'sk-ant-oat-local-proxy',
          type: 'claude-oauth-local-proxy' as const,
        },
      };

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          planPurchaseId: 'pur_claude_1',
          runCredential: localProxyCredential,
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toBeUndefined();
      expect(mocks.dispatchAgentRun.mock.calls[0][0]).toMatchObject({
        deviceId: 'dev_brain_1',
        runCredential: localProxyCredential,
      });
    });

    it('fails closed on a raw Codex ChatGPT token in device-exec mode', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: {
          supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME, HETERO_CODEX_LOCAL_PROXY_RUNTIME],
        },
      });
      const { deps, prepared, run } = createBaseInput();

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: {
            provider: 'codex',
            secret: {
              accountId: 'acct_1',
              expiresAt: '2027-01-01T00:00:00Z',
              token: 'chatgpt-raw',
              type: 'chatgpt-auth-tokens',
            },
          },
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'codex',
        prepared,
      });

      expect(result).toMatchObject({ success: false });
      expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    });

    it.each([
      {
        credential: {
          provider: 'codex' as const,
          secret: {
            accountId: 'acct_1',
            expiresAt: '2027-01-01T00:00:00Z',
            token: 'chatgpt-local-proxy',
            type: 'codex-chatgpt-local-proxy' as const,
          },
        },
        heteroType: 'codex' as const,
        runtime: HETERO_CODEX_LOCAL_PROXY_RUNTIME,
      },
      {
        credential: {
          provider: 'antigravity' as const,
          secret: {
            expiresAt: '2027-01-01T00:00:00Z',
            token: 'ya29.local-proxy',
            type: 'antigravity-oauth-local-proxy' as const,
          },
        },
        heteroType: 'antigravity' as const,
        runtime: HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME,
      },
    ])(
      'dispatches a $heteroType local-proxy credential only to a Brain advertising $runtime',
      async ({ credential, heteroType, runtime }) => {
        mocks.findByDeviceId.mockResolvedValue({
          defaultCwd: '/Users/dev/project',
          deviceId: 'dev_hand_mac',
          friendlyName: 'MacBook Pro',
          platform: 'darwin',
        });
        const dispatch = () => {
          const { deps, prepared, run } = createBaseInput();
          return dispatchBrainHandRun(deps, run, {
            agentConfig: { agencyConfig: {}, systemRole: '' } as any,
            appContext: undefined,
            brainRoute: {
              brainDeviceId: 'dev_brain_1',
              mode: 'device-exec',
              planPurchaseId: 'pur_1',
              runCredential: credential,
            },
            handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
            heteroType,
            prepared,
          });
        };

        // The Claude proxy capability alone is not enough for another provider's proxy.
        mocks.readDeviceSystemInfo.mockResolvedValue({
          ok: true,
          systemInfo: {
            supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME, HETERO_BRAIN_LOCAL_PROXY_RUNTIME],
          },
        });
        expect(await dispatch()).toMatchObject({ success: false });
        expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();

        mocks.readDeviceSystemInfo.mockResolvedValue({
          ok: true,
          systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME, runtime] },
        });
        expect(await dispatch()).toBeUndefined();
        expect(mocks.dispatchAgentRun.mock.calls[0][0]).toMatchObject({
          deviceId: 'dev_brain_1',
          runCredential: credential,
        });
      },
    );

    it('injects lh device exec guidance into systemContext for non-Claude providers (e.g. Codex)', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      const { deps, prepared, run } = createBaseInput();
      prepared.heteroParams.agentType = 'codex';

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'codex',
        prepared,
      });

      expect(result).toBeUndefined();
      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect(dispatched.systemPrompt).toBeUndefined();
      expect(dispatched.systemContext).toContain('lh device read');
      expect(dispatched.brainExec).toMatchObject({
        handDeviceId: 'dev_hand_mac',
        handWorkingDirectory: '/Users/dev/project',
        mode: 'local-system',
      });
    });

    it('injects Hand device global skills, project skills, and project instructions on Turn 1', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.findByDeviceId.mockResolvedValue({
        defaultCwd: '/Users/dev/project',
        deviceId: 'dev_hand_mac',
        friendlyName: 'MacBook Pro',
        platform: 'darwin',
        workingDirs: [{ path: '/Users/dev/project' }],
      });
      mocks.initWorkspace.mockResolvedValue({
        instructions: [
          {
            content: 'Always run pnpm test.',
            path: '/Users/dev/project/AGENTS.md',
            source: 'AGENTS.md',
          },
        ],
        skills: [
          {
            description: 'Release checklist',
            name: 'release',
            path: '/Users/dev/project/.agents/skills/release/SKILL.md',
            scope: 'project',
          },
          {
            description: 'Personal global skill',
            name: 'my-global-skill',
            path: '/Users/dev/.claude/skills/my-global-skill/SKILL.md',
            scope: 'device',
          },
        ],
      });
      const { deps, prepared, run } = createBaseInput();

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toBeUndefined();
      expect(mocks.initWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceId: 'dev_hand_mac',
          scope: '/Users/dev/project',
          userId: 'u_1',
        }),
      );
      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect(dispatched.systemContext).toContain('<hand_device_workspace device="MacBook Pro">');
      expect(dispatched.systemContext).toContain('Always run pnpm test.');
      expect(dispatched.systemContext).toContain(
        'name="my-global-skill" source="device" path="/Users/dev/.claude/skills/my-global-skill/SKILL.md"',
      );
      expect(dispatched.systemContext).toContain(
        'name="release" source="project" path="/Users/dev/project/.agents/skills/release/SKILL.md"',
      );
      expect(dispatched.systemContext).toContain('lh device read <path>');
    });

    it('still discovers and injects Hand device global skills when no working directory is bound', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.findByDeviceId.mockResolvedValue({
        defaultCwd: undefined,
        deviceId: 'dev_hand_mac',
        friendlyName: 'MacBook Pro',
        platform: 'darwin',
      });
      mocks.initWorkspace.mockResolvedValue({
        instructions: [],
        skills: [
          {
            description: 'Global home skill',
            name: 'home-skill',
            path: '/Users/dev/.agents/skills/home-skill/SKILL.md',
            scope: 'device',
          },
        ],
      });
      const { deps, prepared, run } = createBaseInput();

      await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(mocks.initWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: 'dev_hand_mac', userId: 'u_1' }),
      );
      expect(mocks.initWorkspace.mock.calls[0][0].scope).toBeUndefined();
      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect(dispatched.systemContext).toContain('name="home-skill" source="device"');
    });

    it('withholds full workspace context on resumed turns while supplying it on resumeFallbackSystemContext', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.findByDeviceId.mockResolvedValue({
        defaultCwd: '/Users/dev/project',
        deviceId: 'dev_hand_mac',
        friendlyName: 'MacBook Pro',
        platform: 'darwin',
        workingDirs: [
          {
            path: '/Users/dev/project',
            workspace: {
              instructions: [],
              skills: [
                {
                  description: 'Personal global skill',
                  name: 'my-global-skill',
                  path: '/Users/dev/.claude/skills/my-global-skill/SKILL.md',
                  scope: 'device',
                },
              ],
            },
            workspaceScannedAt: Date.now(),
          },
        ],
      });
      const { deps, prepared, run } = createBaseInput();
      prepared.resumeSessionId = 'sess_existing';
      prepared.selectedSkillIds = ['projectSkill:my-global-skill'];

      await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(mocks.initWorkspace).not.toHaveBeenCalled();
      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect(dispatched.systemContext).toContain('<selected_hand_skills>');
      expect(dispatched.systemContext).not.toContain('<hand_device_workspace');
      expect(dispatched.resumeFallbackSystemContext).toContain('<hand_device_workspace');
      expect(dispatched.resumeFallbackSystemContext).toContain('name="my-global-skill"');
    });

    it('injects Hand DeviceSystemInfo and credentialRequests into brainExec and systemPrompt even without a selected working directory', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.findByDeviceId.mockResolvedValue({
        defaultCwd: null,
        deviceId: 'dev_hand_mac',
        friendlyName: 'MacBook Pro',
        platform: 'darwin',
      });
      mocks.queryDeviceSystemInfo.mockResolvedValue({
        arch: 'arm64',
        defaultShell: '/bin/zsh',
        desktopPath: '/Users/dev/Desktop',
        documentsPath: '/Users/dev/Documents',
        downloadsPath: '/Users/dev/Downloads',
        homePath: '/Users/dev',
        userDataPath: '/Users/dev/.lobehub',
        workingDirectory: '/',
      });
      const { deps, prepared, run } = createBaseInput();
      prepared.credentialRequests = true;

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: relayCredential,
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toBeUndefined();
      expect(mocks.queryDeviceSystemInfo).toHaveBeenCalledWith('u_1', 'dev_hand_mac', undefined, {
        maxAgeMs: expect.any(Number),
      });
      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect(dispatched.brainExec).toEqual({
        deviceName: 'MacBook Pro',
        handDeviceId: 'dev_hand_mac',
        handSystemInfo: {
          arch: 'arm64',
          defaultShell: '/bin/zsh',
          desktopPath: '/Users/dev/Desktop',
          documentsPath: '/Users/dev/Documents',
          downloadsPath: '/Users/dev/Downloads',
          homePath: '/Users/dev',
          platform: 'darwin',
        },
        mode: 'local-system',
      });
      expect(dispatched.systemPrompt).toContain('default working directory `/Users/dev`');
      expect(dispatched.systemPrompt).toContain('Desktop: `/Users/dev/Desktop`');
      expect(dispatched.systemPrompt).toContain('Downloads: `/Users/dev/Downloads`');
      expect(dispatched.systemPrompt).toContain('darwin (arm64), default shell: /bin/zsh');
      expect(dispatched.systemPrompt).toContain('lh vault request');
    });

    it('degrades gracefully when Hand system info query rejects and skips live query for wakeable Hand', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.queryDeviceSystemInfo.mockRejectedValue(new Error('TIMEOUT'));
      const { deps, prepared, run } = createBaseInput();

      const res1 = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: relayCredential,
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
        heteroType: 'claude-code',
        prepared,
      });
      expect(res1).toBeUndefined();
      expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);

      mocks.queryDeviceSystemInfo.mockClear();
      mocks.gitBranch.mockClear();
      mocks.gitWorkingTreeStatus.mockClear();
      prepared.topic = { id: 'tpc_1', metadata: {}, projectId: 'proj_1' };
      const res2 = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: relayCredential,
        },
        handPlan: { deviceId: 'dev_hand_mac', kind: 'device-wakeable', target: 'device' },
        heteroType: 'claude-code',
        prepared,
      });
      expect(res2).toBeUndefined();
      expect(mocks.queryDeviceSystemInfo).not.toHaveBeenCalled();
      expect(mocks.gitBranch).not.toHaveBeenCalled();
      expect(mocks.gitWorkingTreeStatus).not.toHaveBeenCalled();
    });

    it('strips agentEnv from the Brain dispatch and issues a Hand-scoped handEnvTicket onto brainExec', async () => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.issueHandExecEnvTicket.mockResolvedValue('hand-env-ticket-123');
      const { deps, prepared, run } = createBaseInput();
      prepared.heteroParams = {
        ...prepared.heteroParams,
        agentEnv: { CUSTOM_KEY: 'custom-val', GITHUB_TOKEN: 'ghp_secret' },
      } as any;

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: {
          brainDeviceId: 'dev_brain_1',
          mode: 'device-exec',
          runCredential: relayCredential,
        },
        cliDeviceWorkspaceId: 'ws_hand',
        handPlan: { deviceId: 'dev_hand_cloud', kind: 'device', target: 'device' },
        heteroType: 'claude-code',
        prepared,
      });

      expect(result).toBeUndefined();
      expect(mocks.issueHandExecEnvTicket).toHaveBeenCalledWith(deps.db, {
        agentType: 'claude-code',
        deviceId: 'dev_hand_cloud',
        hasAgentEnv: true,
        operationId: run.operationId,
        userId: deps.userId,
        workspaceId: 'ws_hand',
      });
      // mergeMetadata (heteroHand) must be persisted before issuing the Hand env ticket.
      expect(mocks.mergeMetadata.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.issueHandExecEnvTicket.mock.invocationCallOrder[0],
      );

      const dispatched = mocks.dispatchAgentRun.mock.calls[0][0];
      expect(dispatched).not.toHaveProperty('agentEnv');
      expect(dispatched).not.toHaveProperty('credentialTicket');
      expect(dispatched.brainExec).toMatchObject({
        handDeviceId: 'dev_hand_cloud',
        handDeviceWorkspaceId: 'ws_hand',
        handEnvTicket: 'hand-env-ticket-123',
        mode: 'local-system',
      });
      expect(dispatched.systemPrompt).toContain('injected on the execution device');
    });
  });
});
