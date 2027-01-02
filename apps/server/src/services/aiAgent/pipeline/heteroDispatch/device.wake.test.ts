import {
  DEVICE_LOGIN_RUN_ACCOUNT_ID,
  MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  RUN_ACCOUNT_METADATA_KEY,
} from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExecRunContext } from '../../types';
import { dispatchToWakingCliDevice } from './device';
import type { PreparedHeteroRun } from './prepare';
import type { HeteroDispatchDeps, HeteroRun } from './types';

const mocks = vi.hoisted(() => ({
  afterWork: [] as (() => Promise<unknown> | unknown)[],
  describeDeviceAgentRunAccount: vi.fn(),
  dispatchAgentRun: vi.fn(),
  finalizeHeteroDispatchError: vi.fn(),
  findByDeviceId: vi.fn(),
  mutateWorkspaceDeviceWorkingDirs: vi.fn(),
  isRunningOnTopic: vi.fn(),
  mergeMetadata: vi.fn(),
  prepareCodexHostedLogin: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
  resolveDeviceAgentRunAccountDefault: vi.fn(),
  resolveDeviceAgentRunCredential: vi.fn(),
  resolveDeviceDispatchAuthorizationFailure: vi.fn(),
  selectCodexDeviceDispatch: vi.fn(),
  waitForManagedDeviceOnline: vi.fn(),
  describeUnavailable: vi.fn(),
  wakeManagedDeviceOrReason: vi.fn(),
}));

vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (work: () => Promise<unknown> | unknown) => {
    mocks.afterWork.push(work);
  },
}));

vi.mock('@/business/server/deviceAgentRunCredential', () => ({
  resolveDeviceAgentRunCredential: mocks.resolveDeviceAgentRunCredential,
}));

vi.mock('@/business/server/deviceAgentRunAccountDescription', () => ({
  describeDeviceAgentRunAccount: mocks.describeDeviceAgentRunAccount,
}));

vi.mock('@/business/server/deviceAgentRunAccount', () => ({
  resolveDeviceAgentRunAccountDefault: mocks.resolveDeviceAgentRunAccountDefault,
}));

vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  waitForManagedDeviceOnline: mocks.waitForManagedDeviceOnline,
  wakeManagedDeviceOrReason: mocks.wakeManagedDeviceOrReason,
}));

vi.mock('@/server/services/deviceGateway/managedDeviceUnavailable', () => ({
  describeUnavailableManagedDevice: mocks.describeUnavailable,
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { isRunningOnTopic: mocks.isRunningOnTopic, mergeMetadata: mocks.mergeMetadata };
  }),
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      findByDeviceId: mocks.findByDeviceId,
      findWorkspaceDeviceById: vi.fn().mockResolvedValue(undefined),
      mutateWorkspaceDeviceWorkingDirs: mocks.mutateWorkspaceDeviceWorkingDirs,
    };
  }),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    dispatchAgentRun: mocks.dispatchAgentRun,
    readDeviceSystemInfo: mocks.readDeviceSystemInfo,
  },
}));

vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: mocks.resolveDeviceDispatchAuthorizationFailure,
}));

vi.mock('@/server/services/agentQuota', () => ({
  AgentQuotaService: vi.fn(function () {
    return {
      planDeviceRun: vi.fn().mockResolvedValue(null),
      resolveDeviceRowId: async (id?: string) => id,
    };
  }),
}));

vi.mock('../codexDeviceRuntime', () => ({
  selectCodexDeviceDispatch: mocks.selectCodexDeviceDispatch,
}));

vi.mock('./codexHostedLogin', () => ({
  prepareCodexHostedLogin: mocks.prepareCodexHostedLogin,
}));

vi.mock('../finalizeHeteroDispatchError', () => ({
  finalizeHeteroDispatchError: mocks.finalizeHeteroDispatchError,
}));

const device = { deviceId: 'managed-a', scope: 'personal' as const };
const run: HeteroRun = {
  agentId: 'agent-1',
  assistantMessageId: 'asst-1',
  operationId: 'op-1',
  topicId: 'topic-1',
  userMessageId: 'user-msg-1',
};

const createDeps = () => {
  const topicModel = {
    patchRunningOperation: vi.fn().mockResolvedValue(true),
    updateMetadata: vi.fn().mockResolvedValue([]),
  };
  const deps = {
    bindTopicWorkingDirectory: vi.fn().mockResolvedValue(undefined),
    db: {} as any,
    getMarketService: vi.fn(),
    messageModel: {} as any,
    resolveDeviceWorkspaceId: vi.fn().mockResolvedValue(undefined),
    topicModel: topicModel as any,
    userId: 'user-1',
    withholdGatewayToken: false,
  } satisfies HeteroDispatchDeps;
  return { deps, topicModel };
};

const dispatch = (
  deps: HeteroDispatchDeps,
  heteroParams: Partial<PreparedHeteroRun['heteroParams']> = {},
  agencyConfig: Record<string, unknown> = {},
) =>
  dispatchToWakingCliDevice(deps, run, {
    agentConfig: { agencyConfig, id: 'agent-1' } as unknown as ExecRunContext['agentConfig'],
    appContext: undefined,
    device,
    heteroPlan: { deviceId: 'managed-a', kind: 'device-wakeable', target: 'device' },
    heteroType: 'claude-code',
    heterogeneousProvider: { type: 'claude-code' },
    prepared: { heteroParams } as unknown as PreparedHeteroRun,
  });

const runScheduledWork = async () => {
  const work = mocks.afterWork.splice(0);
  for (const item of work) await item();
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.afterWork.length = 0;
  mocks.describeUnavailable.mockResolvedValue(undefined);
  mocks.dispatchAgentRun.mockResolvedValue({ success: true });
  mocks.finalizeHeteroDispatchError.mockResolvedValue(true);
  mocks.findByDeviceId.mockResolvedValue(undefined);
  mocks.mutateWorkspaceDeviceWorkingDirs.mockResolvedValue([]);
  mocks.isRunningOnTopic.mockResolvedValue(true);
  mocks.resolveDeviceAgentRunAccountDefault.mockResolvedValue(undefined);
  mocks.mergeMetadata.mockResolvedValue(undefined);
  mocks.resolveDeviceAgentRunCredential.mockResolvedValue(undefined);
  mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue(undefined);
  mocks.selectCodexDeviceDispatch.mockResolvedValue({ kind: 'exec' });
  mocks.waitForManagedDeviceOnline.mockResolvedValue(true);
  mocks.wakeManagedDeviceOrReason.mockResolvedValue(undefined);
});

describe('dispatchToWakingCliDevice', () => {
  it('wakes the device before returning and dispatches only after the response', async () => {
    const { deps, topicModel } = createDeps();

    await expect(dispatch(deps)).resolves.toBeUndefined();

    expect(mocks.wakeManagedDeviceOrReason).toHaveBeenCalledWith('user-1', device, {
      source: 'hetero_dispatch',
    });
    expect(topicModel.patchRunningOperation).toHaveBeenCalledWith('topic-1', 'op-1', {
      pendingWake: true,
    });
    expect(mocks.waitForManagedDeviceOnline).not.toHaveBeenCalled();
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();

    await runScheduledWork();

    expect(mocks.waitForManagedDeviceOnline).toHaveBeenCalledWith(
      'user-1',
      device,
      expect.objectContaining({ shouldStop: expect.any(Function), source: 'hetero_dispatch' }),
    );
    expect(topicModel.patchRunningOperation).toHaveBeenCalledWith('topic-1', 'op-1', {
      pendingWake: false,
    });
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'managed-a' }),
    );
    expect(topicModel.patchRunningOperation).toHaveBeenCalledWith(
      'topic-1',
      'op-1',
      expect.objectContaining({ deviceId: 'managed-a' }),
    );
  });

  it('dispatches after a timed-out wait so the offline handling takes over', async () => {
    mocks.waitForManagedDeviceOnline.mockResolvedValue(false);
    mocks.dispatchAgentRun.mockResolvedValue({ error: 'DEVICE_OFFLINE', success: false });
    const { deps } = createDeps();

    await dispatch(deps);
    await runScheduledWork();

    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({
        deviceRoute: expect.objectContaining({ deviceId: 'managed-a' }),
        operationId: 'op-1',
      }),
    );
  });

  it('dispatches at once without waiting when the provider refuses the wake', async () => {
    mocks.wakeManagedDeviceOrReason.mockResolvedValue('provider_error');
    mocks.dispatchAgentRun.mockResolvedValue({ error: 'DEVICE_OFFLINE', success: false });
    const { deps } = createDeps();

    await dispatch(deps);

    expect(mocks.afterWork).toHaveLength(0);
    expect(mocks.waitForManagedDeviceOnline).not.toHaveBeenCalled();
    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'managed-a' }),
    );
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({
        deviceRoute: expect.objectContaining({ deviceId: 'managed-a' }),
        operationId: 'op-1',
      }),
    );
  });

  it.each([
    ['provider_error', undefined, 'ManagedDeviceWakeFailed'],
    ['funds', undefined, 'ManagedDeviceFundsExhausted'],
    ['quota', undefined, 'ManagedDeviceConcurrencyLimitExceeded'],
    ['provider_error', true, 'ShareHeteroDeviceUnavailable'],
  ])(
    'reports a wake that failed for %s (share visitor: %s) as %s',
    async (reason, includeShareVisitor, errorType) => {
      mocks.wakeManagedDeviceOrReason.mockResolvedValue(reason);
      mocks.dispatchAgentRun.mockResolvedValue({ error: 'DEVICE_NOT_FOUND', success: false });
      const deps = { ...createDeps().deps, includeShareVisitor };

      await dispatch(deps);

      expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
        deps,
        expect.objectContaining({ dispatchCode: 'DEVICE_NOT_FOUND', errorType }),
      );
    },
  );

  it('reports a device that stayed offline after an accepted wake as a failed wake', async () => {
    mocks.waitForManagedDeviceOnline.mockResolvedValue(false);
    mocks.dispatchAgentRun.mockResolvedValue({ error: 'DEVICE_OFFLINE', success: false });
    const { deps } = createDeps();

    await dispatch(deps);
    await runScheduledWork();

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ errorType: 'ManagedDeviceWakeFailed' }),
    );
  });

  it('names an ended service before the failed wake it caused', async () => {
    mocks.wakeManagedDeviceOrReason.mockResolvedValue('not_found');
    mocks.dispatchAgentRun.mockResolvedValue({ error: 'DEVICE_NOT_FOUND', success: false });
    mocks.describeUnavailable.mockResolvedValue({
      errorType: 'ManagedDeviceEnded',
      message: 'ended',
    });
    const { deps } = createDeps();

    await dispatch(deps);

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ errorType: 'ManagedDeviceEnded', message: 'ended' }),
    );
  });

  it('blames neither the wake nor the user when a woken cloud device drops off again', async () => {
    mocks.findByDeviceId.mockResolvedValue({
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
    });
    mocks.dispatchAgentRun.mockResolvedValue({ error: 'DEVICE_NOT_FOUND', success: false });
    const { deps } = createDeps();

    await dispatch(deps);
    await runScheduledWork();

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ errorType: 'ManagedDeviceUnreachable' }),
    );
  });

  it('does not dispatch a run that was stopped while the device woke', async () => {
    mocks.isRunningOnTopic.mockResolvedValue(false);
    const { deps } = createDeps();

    await dispatch(deps);
    await runScheduledWork();

    expect(mocks.isRunningOnTopic).toHaveBeenCalledWith('op-1', 'topic-1');
    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).not.toHaveBeenCalled();
  });

  it('never sends the resolved GitHub credential to the device', async () => {
    const { deps } = createDeps();

    await dispatch(deps, { githubToken: 'gh-org-token', jwt: 'operation-jwt' });
    await runScheduledWork();

    expect(mocks.dispatchAgentRun).toHaveBeenCalledTimes(1);
    const params = mocks.dispatchAgentRun.mock.calls[0][0];
    expect(params).toMatchObject({ jwt: 'operation-jwt' });
    expect(params).not.toHaveProperty('githubToken');
  });

  it('settles the run when the background dispatch throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.selectCodexDeviceDispatch.mockRejectedValue(new Error('db down'));
    const { deps } = createDeps();

    await dispatch(deps);
    await runScheduledWork();

    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ detail: 'db down', operationId: 'op-1' }),
    );
    error.mockRestore();
  });
});

describe('run connection', () => {
  it('records which app and version on the device received the run', async () => {
    const connection = {
      channel: 'desktop',
      connectionId: 'conn-lobehub',
      userAgent: 'LobeHub Desktop/2.3.8-canary.1',
    };
    mocks.dispatchAgentRun.mockResolvedValue({ connection, success: true });
    const { deps } = createDeps();

    await dispatch(deps);
    await runScheduledWork();

    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op-1', {
      heteroDeviceRoute: expect.objectContaining({ connection, deviceId: 'managed-a' }),
    });
  });

  it('records the route without a connection when the gateway reports none', async () => {
    const { deps } = createDeps();

    await dispatch(deps);
    await runScheduledWork();

    const routeCall = mocks.mergeMetadata.mock.calls.find(
      ([, meta]) => meta && 'heteroDeviceRoute' in meta,
    );
    expect(routeCall).toBeDefined();
    expect(routeCall![1].heteroDeviceRoute).toMatchObject({ deviceId: 'managed-a' });
    expect(routeCall![1].heteroDeviceRoute).not.toHaveProperty('connection');
  });
});

describe('run credential', () => {
  const runCredential = {
    provider: 'claude-code' as const,
    secret: { expiresAt: '2027-01-01', token: 'tok', type: 'claude-oauth-token' as const },
  };

  it('sends the credential the deployment supplies with the run request', async () => {
    mocks.resolveDeviceAgentRunCredential.mockResolvedValue(runCredential);
    const { deps } = createDeps();

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(mocks.resolveDeviceAgentRunCredential).toHaveBeenCalledWith({
      agentId: 'agent-1',
      agentType: 'claude-code',
      deviceId: 'managed-a',
      operationId: 'op-1',
      userId: 'user-1',
    });
    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(expect.objectContaining({ runCredential }));
  });

  /** The topic's metadata as the row lock reads it while the default is recorded. */
  const lockedTopic = (topicModel: { updateMetadata: any }, metadata: Record<string, unknown>) =>
    topicModel.updateMetadata.mockImplementation(
      async (_id: string, _patch: unknown, options: { onlyIf: (m: unknown) => boolean }) =>
        options.onlyIf(metadata) ? [{ id: 'topic-1' }] : [],
    );

  it('asks for the credential of the account the topic chose for this device', async () => {
    mocks.resolveDeviceAgentRunAccountDefault.mockResolvedValue('acct-default');
    const { deps, topicModel } = createDeps();
    // Chosen after the run was prepared (the device was still waking): the locked read sees it.
    lockedTopic(topicModel, { heteroRunAccount: { accountId: 'acct-b', deviceId: 'managed-a' } });

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(mocks.resolveDeviceAgentRunCredential).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-b', deviceId: 'managed-a' }),
    );
  });

  it("keeps a topic that chose the device's own login on it, whatever the default", async () => {
    mocks.resolveDeviceAgentRunAccountDefault.mockResolvedValue('acct-default');
    const { deps, topicModel } = createDeps();
    lockedTopic(topicModel, { heteroRunAccount: { accountId: null, deviceId: 'managed-a' } });

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(mocks.resolveDeviceAgentRunCredential.mock.calls[0][0]).not.toHaveProperty('accountId');
  });

  it("keeps a topic that explicitly chose the device's own login on it, recorded as no plan", async () => {
    mocks.resolveDeviceAgentRunAccountDefault.mockResolvedValue('acct-default');
    const { deps, topicModel } = createDeps();
    lockedTopic(topicModel, {
      heteroRunAccount: { accountId: DEVICE_LOGIN_RUN_ACCOUNT_ID, deviceId: 'managed-a' },
    });

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    // The credential resolver still sees the choice, so a deployment account can honour it.
    expect(mocks.resolveDeviceAgentRunCredential).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: DEVICE_LOGIN_RUN_ACCOUNT_ID }),
    );
    // It names no plan: nothing to describe, and no plan recorded as skipped.
    expect(mocks.describeDeviceAgentRunAccount).not.toHaveBeenCalled();
    const record = mocks.mergeMetadata.mock.calls[0][1][RUN_ACCOUNT_METADATA_KEY];
    expect(record).toMatchObject({ source: 'device-login' });
    expect(record).not.toHaveProperty('skipped');
  });

  it("records the agent's default for a device the topic has not chosen an account on", async () => {
    mocks.resolveDeviceAgentRunAccountDefault.mockResolvedValue('acct-default');
    const { deps, topicModel } = createDeps();
    // A choice for another device does not carry over.
    lockedTopic(topicModel, {
      heteroRunAccount: { accountId: 'acct-other', deviceId: 'managed-b' },
    });

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(mocks.resolveDeviceAgentRunAccountDefault).toHaveBeenCalledWith({
      agentId: 'agent-1',
      agentType: 'claude-code',
      deviceId: 'managed-a',
      userId: 'user-1',
    });
    expect(topicModel.updateMetadata).toHaveBeenCalledWith(
      'topic-1',
      { heteroRunAccount: { accountId: 'acct-default', deviceId: 'managed-a' } },
      expect.objectContaining({ onlyIf: expect.any(Function) }),
    );
    expect(mocks.resolveDeviceAgentRunCredential).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-default' }),
    );
  });

  it('touches no topic for a run the deployment supplies no account to', async () => {
    const { deps, topicModel } = createDeps();

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(topicModel.updateMetadata).not.toHaveBeenCalled();
    expect(mocks.resolveDeviceAgentRunCredential.mock.calls[0][0]).not.toHaveProperty('accountId');
  });

  it('still dispatches on the device login when the default lookup fails', async () => {
    mocks.resolveDeviceAgentRunAccountDefault.mockRejectedValue(new Error('db down'));
    const { deps, topicModel } = createDeps();

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(topicModel.updateMetadata).not.toHaveBeenCalled();
    expect(mocks.resolveDeviceAgentRunCredential.mock.calls[0][0]).not.toHaveProperty('accountId');
    expect(mocks.dispatchAgentRun).toHaveBeenCalled();
  });

  it('sends no credential field when the deployment supplies none', async () => {
    const { deps } = createDeps();

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(mocks.dispatchAgentRun.mock.calls[0][0]).not.toHaveProperty('runCredential');
  });

  it('does not fetch a credential for a run the device is not authorized for', async () => {
    mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue({ reason: 'not-found' });
    const { deps } = createDeps();

    await dispatch(deps, { agentType: 'claude-code' });
    await runScheduledWork();

    expect(mocks.resolveDeviceAgentRunCredential).not.toHaveBeenCalled();
  });

  describe('run working directory', () => {
    // A fresh managed cloud device lists no directories, while the agent runs in its home.
    const workspaceDevice = { deviceId: 'managed-a', workingDirs: [], workspaceId: 'ws-1' };
    const agencyConfig = { workingDirByDevice: { 'managed-a': { path: '/home/agent' } } };

    it('lists the run cwd on the device so its files can be previewed', async () => {
      mocks.findByDeviceId.mockResolvedValue(workspaceDevice);
      const { deps } = createDeps();

      await dispatch(deps, { agentType: 'claude-code' }, agencyConfig);
      await runScheduledWork();

      expect(mocks.mutateWorkspaceDeviceWorkingDirs).toHaveBeenCalledTimes(1);
      const [deviceId, mutate] = mocks.mutateWorkspaceDeviceWorkingDirs.mock.calls[0];
      expect(deviceId).toBe('managed-a');
      expect(mutate([])).toEqual([{ path: '/home/agent' }]);
    });

    it('does not list the cwd for a run the device is not authorized for', async () => {
      mocks.findByDeviceId.mockResolvedValue(workspaceDevice);
      mocks.resolveDeviceDispatchAuthorizationFailure.mockResolvedValue({ reason: 'not-found' });
      const { deps } = createDeps();

      await dispatch(deps, { agentType: 'claude-code' }, agencyConfig);
      await runScheduledWork();

      expect(mocks.mutateWorkspaceDeviceWorkingDirs).not.toHaveBeenCalled();
    });

    it('does not list the cwd for a run stopped while its dispatch prepared', async () => {
      mocks.findByDeviceId.mockResolvedValue(workspaceDevice);
      // Still running once the device is online, stopped by the final pre-dispatch check.
      mocks.isRunningOnTopic.mockResolvedValueOnce(true).mockResolvedValue(false);
      const { deps } = createDeps();

      await dispatch(deps, { agentType: 'claude-code' }, agencyConfig);
      await runScheduledWork();

      expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
      expect(mocks.mutateWorkspaceDeviceWorkingDirs).not.toHaveBeenCalled();
    });
  });
});

describe('hosted Codex login', () => {
  const credential = { provider: 'codex', secret: { token: 'tok', type: 'chatgpt-auth-tokens' } };
  const issue = vi.fn();
  const isDeviceSignedIn = vi.fn();

  beforeEach(() => {
    isDeviceSignedIn.mockReset().mockResolvedValue(true);
    issue.mockReset().mockResolvedValue({ credential });
    mocks.prepareCodexHostedLogin.mockResolvedValue({
      accountId: 'acc-1',
      clientKinds: ['cli'],
      isDeviceSignedIn,
      issue,
      supportsCollaborationMode: false,
    });
  });

  it('sends the login with the run, natively, whatever the Labs preference', async () => {
    const { deps } = createDeps();
    await dispatch(deps, { agentType: 'codex' });
    await runScheduledWork();

    expect(mocks.dispatchAgentRun).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(['--codex-app-server']),
        clientKinds: ['cli'],
        runCredential: credential,
      }),
    );
    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op-1', {
      [RUN_ACCOUNT_METADATA_KEY]: expect.objectContaining({
        accountId: 'acc-1',
        source: 'hosted-login',
      }),
    });
  });

  it('leaves a run a plan pays for exactly as it was', async () => {
    const planCredential = { provider: 'codex', secret: { type: 'openai-relay' } };
    mocks.resolveDeviceAgentRunCredential.mockResolvedValue(planCredential);
    const { deps } = createDeps();
    await dispatch(deps, { agentType: 'codex' });
    await runScheduledWork();

    expect(issue).not.toHaveBeenCalled();
    const [request] = mocks.dispatchAgentRun.mock.calls[0];
    expect(request.runCredential).toBe(planCredential);
    expect(request.args ?? []).not.toContain('--codex-app-server');
  });

  it("keeps a run that chose the device's own login on it, while the device has one", async () => {
    mocks.resolveDeviceAgentRunAccountDefault.mockResolvedValue(DEVICE_LOGIN_RUN_ACCOUNT_ID);
    const { deps } = createDeps();
    await dispatch(deps, { agentType: 'codex' });
    await runScheduledWork();

    expect(issue).not.toHaveBeenCalled();
    expect(mocks.dispatchAgentRun.mock.calls[0][0]).not.toHaveProperty('runCredential');
    const record = mocks.mergeMetadata.mock.calls[0][1][RUN_ACCOUNT_METADATA_KEY];
    expect(record).toMatchObject({ source: 'device-login' });

    // On a device with no login that choice only turned the plan down.
    isDeviceSignedIn.mockResolvedValue(false);
    await dispatch(deps, { agentType: 'codex' });
    await runScheduledWork();
    expect(mocks.dispatchAgentRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ runCredential: credential }),
    );
  });

  it('fails the run with the reason instead of falling back to another login', async () => {
    issue.mockResolvedValue({ error: 'Your Codex login has expired.' });
    const { deps } = createDeps();
    await dispatch(deps, { agentType: 'codex' });
    await runScheduledWork();

    expect(mocks.dispatchAgentRun).not.toHaveBeenCalled();
    expect(mocks.finalizeHeteroDispatchError).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({ message: 'Your Codex login has expired.' }),
    );
  });
});
