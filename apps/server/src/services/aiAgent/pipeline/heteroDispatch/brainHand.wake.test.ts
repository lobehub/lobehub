import { HETERO_BRAIN_EXEC_RUNTIME } from '@lobechat/types';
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

const { dispatchBrainHandRun, HAND_PREFLIGHT_TIMEOUT_MS } = await import('./brainHand');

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

const relayCredential = {
  provider: 'claude-code' as const,
  secret: {
    baseUrl: 'https://relay.lobe.test/claude',
    expiresAt: '2027-01-01T00:00:00Z',
    token: 'relay-run-jwt',
    type: 'anthropic-relay' as const,
  },
};

describe('dispatchBrainHandRun async managed wake and preflight degradation', () => {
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

  it('returns immediately when Brain wake is accepted, then waits, re-probes, and dispatches after response', async () => {
    mocks.readDeviceSystemInfo
      .mockResolvedValueOnce({ ok: false, reason: 'unreachable' })
      .mockResolvedValueOnce({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'dev_brain_1', scope: 'personal' },
    ]);
    mocks.wakeManagedDeviceOrReason.mockResolvedValue(undefined);
    mocks.waitForManagedDeviceOnline.mockResolvedValue(true);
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
    expect(deps.topicModel.patchRunningOperation).toHaveBeenCalledWith('tpc_1', 'op_1', {
      pendingWake: true,
    });
    expect(mocks.wakeManagedDeviceOrReason).toHaveBeenCalledTimes(1);
    expect(mocks.waitForManagedDeviceOnline).not.toHaveBeenCalled();
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.afterWork).toHaveLength(1);

    await runAfterResponse();

    expect(deps.topicModel.patchRunningOperation).toHaveBeenCalledWith('tpc_1', 'op_1', {
      deviceId: 'dev_brain_1',
      deviceWorkspaceId: undefined,
      heteroType: 'claude-code',
      pendingWake: false,
    });

    expect(mocks.waitForManagedDeviceOnline).toHaveBeenCalledWith(
      'u_1',
      { deviceId: 'dev_brain_1', scope: 'personal' },
      expect.objectContaining({
        shouldStop: expect.any(Function),
        source: 'hetero_dispatch',
      }),
    );
    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
  });

  it('aborts wake dispatch when the run is stopped before online wait finishes', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValueOnce({ ok: false, reason: 'unreachable' });
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'dev_brain_1', scope: 'personal' },
    ]);
    mocks.wakeManagedDeviceOrReason.mockResolvedValue(undefined);
    mocks.waitForManagedDeviceOnline.mockResolvedValue(true);
    mocks.isRunningOnTopic.mockResolvedValue(false);
    const { deps, prepared, run } = createBaseInput();

    await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
      handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
      heteroType: 'claude-code',
      prepared,
    });
    await runAfterResponse();

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.failHeteroDispatch).not.toHaveBeenCalled();
  });

  it('cancels on the Brain when Stop lands during the post-wake dispatch hop', async () => {
    mocks.readDeviceSystemInfo
      .mockResolvedValueOnce({ ok: false, reason: 'unreachable' })
      .mockResolvedValueOnce({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'dev_brain_1', scope: 'personal' },
    ]);
    mocks.wakeManagedDeviceOrReason.mockResolvedValue(undefined);
    mocks.waitForManagedDeviceOnline.mockResolvedValue(true);
    mocks.isRunningOnTopic
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const { deps, prepared, run } = createBaseInput();

    await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
      handPlan: { deviceId: 'dev_hand_mac', kind: 'device', target: 'local' },
      heteroType: 'claude-code',
      prepared,
    });
    await runAfterResponse();

    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
    expect(mocks.executeToolCall).toHaveBeenCalledWith(
      { deviceId: 'dev_brain_1', userId: 'u_1', workspaceId: undefined },
      expect.objectContaining({ apiName: 'cancelHeteroTask' }),
      10_000,
    );
    expect(mocks.recordHeteroDeviceRoute).not.toHaveBeenCalled();
  });

  it('auto-wakes a sleeping managed cloud Hand, upgrades it to device, and runs live Hand preflight', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
    });
    mocks.wakeManagedDeviceOrReason.mockResolvedValue(undefined);
    mocks.waitForManagedDeviceOnline.mockResolvedValue(true);
    mocks.findByDeviceId.mockResolvedValue({
      defaultCwd: '/home/cloud/repo',
      deviceId: 'dev_hand_cloud',
      friendlyName: 'Cloud Dev Box',
      platform: 'linux',
    });
    mocks.queryDeviceSystemInfo.mockResolvedValue({
      arch: 'x64',
      defaultShell: '/bin/bash',
      homePath: '/home/cloud',
    });
    mocks.gitBranch.mockResolvedValue({ branch: 'main' });
    mocks.gitWorkingTreeStatus.mockResolvedValue({ clean: false, total: 2 });
    const { deps, prepared, run } = createBaseInput();
    prepared.topic = { id: 'tpc_1', metadata: {}, projectId: 'proj_1' };
    const wakeableHandDevice = { deviceId: 'dev_hand_cloud', scope: 'personal' as const };

    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: {
        brainDeviceId: 'dev_brain_1',
        mode: 'device-exec',
        runCredential: relayCredential,
      },
      handPlan: { deviceId: 'dev_hand_cloud', kind: 'device-wakeable', target: 'device' },
      heteroType: 'claude-code',
      prepared,
      wakeableHandDevice,
    });

    expect(result).toBeUndefined();
    expect(mocks.wakeManagedDeviceOrReason).toHaveBeenCalledWith('u_1', wakeableHandDevice, {
      source: 'hetero_dispatch',
    });
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.afterWork).toHaveLength(1);

    await runAfterResponse();

    expect(mocks.waitForManagedDeviceOnline).toHaveBeenCalledWith(
      'u_1',
      wakeableHandDevice,
      expect.objectContaining({ shouldStop: expect.any(Function), source: 'hetero_dispatch' }),
    );
    expect(mocks.queryDeviceSystemInfo).toHaveBeenCalledWith('u_1', 'dev_hand_cloud', undefined, {
      maxAgeMs: expect.any(Number),
    });
    expect(mocks.gitBranch).toHaveBeenCalled();
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        brainExec: expect.objectContaining({
          deviceName: 'Cloud Dev Box',
          handDeviceId: 'dev_hand_cloud',
          handSystemInfo: expect.objectContaining({ arch: 'x64', platform: 'linux' }),
          handWorkingDirectory: '/home/cloud/repo',
          mode: 'local-system',
        }),
        deviceId: 'dev_brain_1',
      }),
    );
  });

  it('discovers and wakes a sleeping managed cloud Hand when wakeableHandDevice is omitted', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
    });
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'dev_hand_cloud', scope: 'personal' },
    ]);
    mocks.wakeManagedDeviceOrReason.mockResolvedValue(undefined);
    mocks.waitForManagedDeviceOnline.mockResolvedValue(true);
    const { deps, prepared, run } = createBaseInput();

    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
      handPlan: { deviceId: 'dev_hand_cloud', kind: 'device-wakeable', target: 'device' },
      heteroType: 'claude-code',
      prepared,
    });

    expect(result).toBeUndefined();
    expect(mocks.wakeManagedDeviceOrReason).toHaveBeenCalledWith(
      'u_1',
      { deviceId: 'dev_hand_cloud', scope: 'personal' },
      { source: 'hetero_dispatch' },
    );
    await runAfterResponse();
    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['quota', 'ManagedDeviceConcurrencyLimitExceeded'],
    ['funds', 'ManagedDeviceFundsExhausted'],
    ['provider_error', 'ManagedDeviceWakeFailed'],
  ] as const)(
    'fails synchronously when sleeping Hand wake is refused with %s',
    async (reason, errorType) => {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.wakeManagedDeviceOrReason.mockResolvedValue(reason);
      const { deps, prepared, run } = createBaseInput();

      const result = await dispatchBrainHandRun(deps, run, {
        agentConfig: { agencyConfig: {}, systemRole: '' } as any,
        appContext: undefined,
        brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
        handPlan: { deviceId: 'dev_hand_cloud', kind: 'device-wakeable', target: 'device' },
        heteroType: 'claude-code',
        prepared,
        wakeableHandDevice: { deviceId: 'dev_hand_cloud', scope: 'personal' },
      });

      expect(result).toMatchObject({ success: false });
      expect(mocks.afterWork).toHaveLength(0);
      expect(mocks.failHeteroDispatch.mock.calls[0][2]).toMatchObject({ errorType });
      expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    },
  );

  it('fails asynchronously with ManagedDeviceWakeFailed when sleeping Hand times out', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
    });
    mocks.wakeManagedDeviceOrReason.mockResolvedValue(undefined);
    mocks.waitForManagedDeviceOnline.mockResolvedValue(false);
    const { deps, prepared, run } = createBaseInput();

    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
      handPlan: { deviceId: 'dev_hand_cloud', kind: 'device-wakeable', target: 'device' },
      heteroType: 'claude-code',
      prepared,
      wakeableHandDevice: { deviceId: 'dev_hand_cloud', scope: 'personal' },
    });

    expect(result).toBeUndefined();
    await runAfterResponse();

    expect(mocks.failHeteroDispatch.mock.calls[0][2]).toMatchObject({
      errorType: 'ManagedDeviceWakeFailed',
    });
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
  });

  it('wakes and waits for both Brain and Hand in parallel when both are sleeping', async () => {
    mocks.readDeviceSystemInfo
      .mockResolvedValueOnce({ ok: false, reason: 'unreachable' })
      .mockResolvedValueOnce({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'dev_brain_1', scope: 'personal' },
    ]);

    const wakeStarted: string[] = [];
    let releaseWake!: () => void;
    const wakeBarrier = new Promise<void>((r) => {
      releaseWake = r;
    });
    mocks.wakeManagedDeviceOrReason.mockImplementation(async (_uid, target) => {
      wakeStarted.push(target.deviceId);
      if (wakeStarted.length >= 2) releaseWake();
      await wakeBarrier;
      return undefined;
    });

    const waitStarted: string[] = [];
    let releaseWait!: () => void;
    const waitBarrier = new Promise<void>((r) => {
      releaseWait = r;
    });
    mocks.waitForManagedDeviceOnline.mockImplementation(async (_uid, target) => {
      waitStarted.push(target.deviceId);
      if (waitStarted.length >= 2) releaseWait();
      await waitBarrier;
      return true;
    });

    const { deps, prepared, run } = createBaseInput();
    const result = await dispatchBrainHandRun(deps, run, {
      agentConfig: { agencyConfig: {}, systemRole: '' } as any,
      appContext: undefined,
      brainRoute: { brainDeviceId: 'dev_brain_1', mode: 'device-exec' },
      handPlan: { deviceId: 'dev_hand_cloud', kind: 'device-wakeable', target: 'device' },
      heteroType: 'claude-code',
      prepared,
      wakeableHandDevice: { deviceId: 'dev_hand_cloud', scope: 'personal' },
    });

    expect(result).toBeUndefined();
    expect(wakeStarted).toEqual(['dev_brain_1', 'dev_hand_cloud']);

    await runAfterResponse();

    expect(waitStarted).toEqual(['dev_brain_1', 'dev_hand_cloud']);
    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
  });

  it('degrades slow Hand system info and git preflight RPCs after HAND_PREFLIGHT_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    try {
      mocks.readDeviceSystemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
      });
      mocks.queryDeviceSystemInfo.mockImplementation(() => new Promise(() => {}));
      mocks.gitBranch.mockImplementation(() => new Promise(() => {}));
      mocks.gitWorkingTreeStatus.mockImplementation(() => new Promise(() => {}));
      const { deps, prepared, run } = createBaseInput();
      prepared.topic = { id: 'tpc_1', metadata: {}, projectId: 'proj_1' };

      const pending = dispatchBrainHandRun(deps, run, {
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

      await vi.advanceTimersByTimeAsync(HAND_PREFLIGHT_TIMEOUT_MS + 50);
      await vi.advanceTimersByTimeAsync(HAND_PREFLIGHT_TIMEOUT_MS + 50);
      const result = await pending;

      expect(result).toBeUndefined();
      expect(mocks.queryDeviceSystemInfo).toHaveBeenCalledTimes(1);
      expect(mocks.gitBranch).toHaveBeenCalledTimes(1);
      expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
      expect(mocks.dispatchAgentRun.mock.calls[0][0].brainExec).toEqual({
        handDeviceId: 'dev_hand_mac',
        handSystemInfo: { platform: 'darwin' },
        handWorkingDirectory: '/Users/dev/project',
        mode: 'local-system',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
