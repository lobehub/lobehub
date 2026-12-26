import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveDevicePlan } from './devicePlan';

const mocks = vi.hoisted(() => ({
  deviceSystemInfo: vi.fn(),
  findWakeableManagedDevices: vi.fn(),
  getSandboxDeployment: vi.fn(),
  isTrustedClientEnabled: vi.fn(),
  updateMessage: vi.fn(),
  wakeManagedDevice: vi.fn(),
}));

vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (work: () => unknown) => work(),
}));

vi.mock('@/server/services/sandbox/deployment', () => ({
  getSandboxDeployment: mocks.getSandboxDeployment,
}));

vi.mock('@/libs/trusted-client', () => ({
  isTrustedClientEnabled: mocks.isTrustedClientEnabled,
}));

vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  findWakeableManagedDevices: mocks.findWakeableManagedDevices,
  wakeManagedDevice: mocks.wakeManagedDevice,
}));

const deps = {
  db: {},
  messageModel: { update: mocks.updateMessage },
  userId: 'user-1',
} as any;

const ctx = (agencyConfig: Record<string, unknown>) =>
  ({
    agentConfig: { agencyConfig },
    assistantMessageId: 'asst-1',
    canUseDevice: true,
    runFacts: { deviceSystemInfo: mocks.deviceSystemInfo },
    topicId: 'topic-1',
  }) as any;

const input = (overrides: Record<string, unknown> = {}) =>
  ({
    isFixedDeviceTarget: false,
    ...overrides,
  }) as any;

const online = (deviceId: string) => ({
  deviceId,
  hostname: deviceId,
  lastSeen: '2026-01-01T00:00:00.000Z',
  online: true,
  platform: 'linux',
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findWakeableManagedDevices.mockResolvedValue([]);
  mocks.wakeManagedDevice.mockResolvedValue(true);
  mocks.deviceSystemInfo.mockResolvedValue({ supportedTools: [] });
  mocks.getSandboxDeployment.mockReturnValue('market');
  mocks.isTrustedClientEnabled.mockReturnValue(true);
});

describe('resolveDevicePlan — web default for an agent with no stored target', () => {
  const devices = { gatewayConfigured: true, onlineDevices: [online('device-a')] };

  it('runs in the cloud sandbox when the deployment offers it', async () => {
    const result = await resolveDevicePlan(deps, ctx({}), input(), devices);

    expect(result.executionPlan).toEqual({ kind: 'sandbox', target: 'sandbox' });
  });

  it('falls back to auto when the deployment has no default sandbox', async () => {
    const auto = { deviceId: 'device-a', kind: 'device', target: 'auto' };
    mocks.isTrustedClientEnabled.mockReturnValue(false);
    expect((await resolveDevicePlan(deps, ctx({}), input(), devices)).executionPlan).toEqual(auto);

    mocks.getSandboxDeployment.mockReturnValue('unconfigured');
    expect((await resolveDevicePlan(deps, ctx({}), input(), devices)).executionPlan).toEqual(auto);
  });

  it('runs a stored none as auto, and keeps a desktop request and a share visitor', async () => {
    const none = await resolveDevicePlan(deps, ctx({ executionTarget: 'none' }), input(), devices);
    expect(none.executionPlan).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });

    const desktop = await resolveDevicePlan(
      deps,
      ctx({}),
      input({ localDeviceId: 'device-a' }),
      devices,
    );
    expect(desktop.executionPlan).toMatchObject({ target: 'local' });

    const visitor = await resolveDevicePlan(
      deps,
      { ...ctx({}), canUseDevice: false, shareGate: { shareConfig: { toolGrants: [] } } },
      input(),
      devices,
    );
    expect(visitor.executionPlan).toEqual({ kind: 'none', target: 'none' });
  });
});

describe('resolveDevicePlan — managed cloud devices', () => {
  it('wakes an offline bound managed device and keeps the run on it', async () => {
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'managed-a', scope: 'personal' },
    ]);

    const result = await resolveDevicePlan(
      deps,
      ctx({ boundDeviceId: 'managed-a', executionTarget: 'device' }),
      input(),
      {
        boundDeviceId: 'managed-a',
        gatewayConfigured: true,
        onlineDevices: [online('device-b')],
      },
    );

    expect(mocks.findWakeableManagedDevices).toHaveBeenCalledWith(
      { db: deps.db, userId: 'user-1', workspaceId: undefined },
      [undefined, 'managed-a', undefined],
      ['device-b'],
    );
    expect(result.executionPlan).toEqual({
      deviceId: 'managed-a',
      kind: 'device-wakeable',
      target: 'device',
    });
    expect(mocks.wakeManagedDevice).toHaveBeenCalledWith(
      'user-1',
      {
        deviceId: 'managed-a',
        scope: 'personal',
      },
      { source: 'run_prewake' },
    );
    // The waking device is bound by the operation, never probed on the request path.
    expect(result.activeDeviceId).toBeUndefined();
    expect(result.activeDeviceScope).toBe('personal');
    expect(mocks.deviceSystemInfo).not.toHaveBeenCalled();
    expect(result.deviceCapable).toBe(true);
    expect(result.deviceLocked).toBe(true);
  });

  it('does not fail a fixed device target while its managed device wakes', async () => {
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'managed-a', scope: 'personal' },
    ]);

    const result = await resolveDevicePlan(
      deps,
      ctx({
        boundDeviceId: 'managed-a',
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
      }),
      input({ isFixedDeviceTarget: true }),
      {
        boundDeviceId: 'managed-a',
        gatewayConfigured: true,
        onlineDevices: [],
      },
    );

    expect(result.executionPlan.kind).toBe('device-wakeable');
    expect(mocks.updateMessage).not.toHaveBeenCalled();
  });

  it('keeps an offline ordinary device unrouted and wakes nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await resolveDevicePlan(
      deps,
      ctx({ boundDeviceId: 'device-x', executionTarget: 'device' }),
      input(),
      {
        boundDeviceId: 'device-x',
        gatewayConfigured: true,
        onlineDevices: [],
      },
    );

    expect(result.executionPlan).toEqual({
      kind: 'device-unrouted',
      reason: 'bound-device-offline',
      target: 'device',
    });
    expect(mocks.wakeManagedDevice).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not look for managed devices when the sender may not use a device', async () => {
    await resolveDevicePlan(
      deps,
      { ...ctx({ boundDeviceId: 'managed-a', executionTarget: 'device' }), canUseDevice: false },
      input(),
      {
        boundDeviceId: 'managed-a',
        gatewayConfigured: true,
        onlineDevices: [],
      },
    );

    expect(mocks.findWakeableManagedDevices).not.toHaveBeenCalled();
    expect(mocks.wakeManagedDevice).not.toHaveBeenCalled();
  });
});

describe('resolveDevicePlan — share visitors', () => {
  const cloud = { ...online('cloud-1'), managed: true };
  const devices = { gatewayConfigured: true, onlineDevices: [cloud, online('laptop')] };
  const visitor = (agencyConfig: Record<string, unknown>, visitorFence?: object) => ({
    ...ctx(agencyConfig),
    shareGate: { shareConfig: { toolGrants: [] }, visitorFence },
  });

  it('runs a visitor with a fence on that cloud machine', async () => {
    const { executionPlan } = await resolveDevicePlan(
      deps,
      visitor(
        { boundDeviceId: 'cloud-1', executionTarget: 'device' },
        { deviceId: 'cloud-1', sharedPaths: [] },
      ),
      input(),
      devices,
    );

    expect(executionPlan).toMatchObject({ deviceId: 'cloud-1', kind: 'device' });
  });

  it('never picks a cloud machine under a grant for the creator’s computers', async () => {
    const auto = await resolveDevicePlan(
      deps,
      visitor({ executionTarget: 'auto' }),
      input(),
      devices,
    );
    expect(auto.executionPlan).toMatchObject({ deviceId: 'laptop', kind: 'device' });

    const bound = await resolveDevicePlan(
      deps,
      visitor({ boundDeviceId: 'cloud-1', executionTarget: 'device' }),
      input(),
      devices,
    );
    expect(bound.activeDeviceId).toBeUndefined();
    // Nor is it woken for them.
    expect(mocks.findWakeableManagedDevices).toHaveBeenLastCalledWith(
      expect.anything(),
      [undefined],
      ['laptop'],
    );
  });

  it('wakes the machine the visitor has a fence on', async () => {
    mocks.findWakeableManagedDevices.mockResolvedValue([
      { deviceId: 'cloud-1', scope: 'personal' },
    ]);
    const { executionPlan } = await resolveDevicePlan(
      deps,
      visitor(
        { boundDeviceId: 'cloud-1', executionTarget: 'device' },
        { deviceId: 'cloud-1', sharedPaths: [] },
      ),
      input(),
      { gatewayConfigured: true, onlineDevices: [] },
    );

    expect(executionPlan).toMatchObject({ deviceId: 'cloud-1', kind: 'device-wakeable' });
    expect(mocks.wakeManagedDevice).toHaveBeenCalledOnce();
  });
});
