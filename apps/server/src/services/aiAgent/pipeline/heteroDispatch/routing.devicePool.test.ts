import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AgentDevicePoolModule from '@/server/services/agentDevicePool';

import { describeDevicePoolFailure } from './devicePool';
import { resolveHeteroRouting } from './routing';

const { findWakeable, getFeatures, getStatus, schedule } = vi.hoisted(() => ({
  findWakeable: vi.fn(),
  getFeatures: vi.fn(),
  getStatus: vi.fn(),
  schedule: vi.fn(),
}));

vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  findWakeableManagedDevices: findWakeable,
}));
vi.mock('@/server/services/agentQuota/poolFeatures', () => ({
  getAccountPoolFeatures: getFeatures,
}));
vi.mock('@/server/services/agentQuota/accountPool', () => ({
  AgentAccountPoolService: vi.fn(function () {
    return { schedule };
  }),
}));
vi.mock('@/server/services/agentDevicePool', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentDevicePoolModule>()),
  AgentDevicePoolService: vi.fn(function () {
    return {
      getStatus,
      memberDeviceIds: async (poolId: string) => {
        const status = await getStatus(poolId);
        return status
          ? new Set((status.devices as { deviceId: string }[]).map((d) => d.deviceId))
          : null;
      },
    };
  }),
}));

const resolveDeviceWorkspaceId = vi.fn();
const findTopic = vi.fn();
const deps = {
  db: {},
  resolveDeviceWorkspaceId,
  topicModel: { findById: findTopic },
  userId: 'member',
  workspaceId: 'ws',
} as any;
const input = {
  canManageAgent: false,
  heteroType: 'codex',
  isPublicWorkspaceAgent: true,
  requestedDeviceId: 'topic-device',
} as any;
const agentWith = (agencyConfig: Record<string, unknown>) =>
  ({
    agencyConfig: {
      boundDeviceId: 'old-device',
      devicePoolId: 'dpool-1',
      executionTarget: 'device',
      heterogeneousProvider: { type: 'codex' },
      ...agencyConfig,
    },
    userId: 'creator',
  }) as any;
const firstParty = (agencyConfig: Record<string, unknown> = {}) => ({
  agentConfig: agentWith(agencyConfig),
  canUseDevice: true,
  deviceAccessReason: 'first-party' as const,
});

const device = (deviceId: string, extra: Record<string, unknown> = {}) => ({
  deviceId,
  name: deviceId,
  online: true,
  paused: false,
  priority: 0,
  runningCount: 0,
  ...extra,
});

beforeEach(() => {
  getFeatures.mockReset().mockResolvedValue({ enabled: true });
  findWakeable.mockReset().mockResolvedValue([]);
  getStatus.mockReset();
  schedule.mockReset();
  resolveDeviceWorkspaceId.mockReset().mockResolvedValue('ws');
  findTopic.mockReset();
});

describe('resolveHeteroRouting — device pool', () => {
  it('dispatches to the device the pool ranks first, over the bound device', async () => {
    getStatus.mockResolvedValue({
      devices: [device('box-a', { rank: 0 }), device('box-b', { rank: 1 })],
      next: 'box-a',
    });

    const routing = await resolveHeteroRouting(deps, firstParty(), input);

    expect(getStatus).toHaveBeenCalledWith('dpool-1', { preferDeviceId: 'topic-device' });
    expect(routing.deviceHeteroPlan).toEqual({
      deviceId: 'box-a',
      kind: 'device',
      target: 'device',
    });
    expect(routing.cliDeviceId).toBe('box-a');
    expect(routing.cliDeviceWorkspaceId).toBe('ws');
    expect(routing.devicePoolFailure).toBeUndefined();
    expect(routing.poolAssignment).toBeUndefined();
    expect(schedule).not.toHaveBeenCalled();
  });

  it('prefers the topic’s device when the request names none', async () => {
    findTopic.mockResolvedValue({ metadata: { boundDeviceId: 'box-b' } });
    getStatus.mockResolvedValue({ devices: [device('box-b', { rank: 0 })], next: 'box-b' });

    await resolveHeteroRouting(
      deps,
      { ...firstParty(), topicId: 'tpc' },
      {
        ...input,
        requestedDeviceId: undefined,
      },
    );

    expect(getStatus).toHaveBeenCalledWith('dpool-1', { preferDeviceId: 'box-b' });
  });

  it('fails with the pool’s reason when no device is online', async () => {
    getStatus.mockResolvedValue({
      devices: [device('box-a', { online: false, skipReason: 'offline' })],
    });

    const routing = await resolveHeteroRouting(deps, firstParty(), input);

    expect(findWakeable).toHaveBeenCalledWith(expect.anything(), ['box-a']);
    expect(routing.deviceHeteroPlan?.kind).toBe('device-unrouted');
    expect(routing.devicePoolFailure).toEqual({
      offlineDeviceIds: ['box-a'],
      ok: false,
      poolId: 'dpool-1',
      reason: 'offline',
    });
    expect(describeDevicePoolFailure(routing.devicePoolFailure!)).toContain('online');
  });

  it('tells an empty pool from an all-paused one', async () => {
    getStatus.mockResolvedValueOnce({ devices: [] });
    expect((await resolveHeteroRouting(deps, firstParty(), input)).devicePoolFailure).toMatchObject(
      {
        reason: 'empty',
      },
    );

    getStatus.mockResolvedValueOnce({
      devices: [device('box-a', { paused: true, skipReason: 'paused' })],
    });
    expect((await resolveHeteroRouting(deps, firstParty(), input)).devicePoolFailure).toMatchObject(
      {
        reason: 'all-paused',
      },
    );

    getStatus.mockResolvedValueOnce(null);
    expect((await resolveHeteroRouting(deps, firstParty(), input)).devicePoolFailure).toMatchObject(
      {
        reason: 'not-found',
      },
    );
  });

  it('wakes an offline managed cloud device of the pool', async () => {
    const target = { deviceId: 'cloud-box', workspaceId: 'ws' };
    getStatus.mockResolvedValue({
      devices: [device('cloud-box', { online: false, skipReason: 'offline' })],
    });
    findWakeable.mockResolvedValue([target]);

    const routing = await resolveHeteroRouting(deps, firstParty(), input);

    expect(routing.deviceHeteroPlan).toEqual({
      deviceId: 'cloud-box',
      kind: 'device-wakeable',
      target: 'device',
    });
    expect(routing.wakeableCliDevices).toEqual([target]);
  });

  it('still wakes for an agent whose account pool is closed in this scope', async () => {
    getFeatures.mockResolvedValue({ enabled: false });
    const target = { deviceId: 'cloud-box', workspaceId: 'ws' };
    getStatus.mockResolvedValue({
      devices: [device('cloud-box', { online: false, skipReason: 'offline' })],
    });
    findWakeable.mockResolvedValue([target]);

    // An agent left with an account pool id where account pools are closed: it never routes it.
    const routing = await resolveHeteroRouting(
      deps,
      firstParty({ accountPoolId: 'apool-1' }),
      input,
    );

    expect(routing.deviceHeteroPlan).toMatchObject({ kind: 'device-wakeable' });
  });

  describe('a device the caller chose', () => {
    beforeEach(() => {
      getStatus.mockResolvedValue({
        devices: [
          device('box-a', { rank: 0 }),
          device('box-b', { rank: 1 }),
          device('box-paused', { paused: true, skipReason: 'paused' }),
        ],
        next: 'box-a',
      });
    });

    it('runs on a runnable pool device it names', async () => {
      const routing = await resolveHeteroRouting(deps, firstParty(), {
        ...input,
        explicitDeviceId: 'box-b',
      });

      expect(getStatus).toHaveBeenCalledWith('dpool-1', { preferDeviceId: 'box-b' });
      expect(routing.deviceHeteroPlan).toEqual({
        deviceId: 'box-b',
        kind: 'device',
        target: 'device',
      });
    });

    it('leaves the pool for a paused member, instead of swapping it', async () => {
      const routing = await resolveHeteroRouting(deps, firstParty(), {
        ...input,
        explicitDeviceId: 'box-paused',
        requestedDeviceId: 'box-paused',
      });

      expect(routing.deviceHeteroPlan).toMatchObject({ deviceId: 'box-paused', kind: 'device' });
      expect(routing.devicePoolFailure).toBeUndefined();
    });

    it('refuses a device outside the pool: the pool is the whole device scope', async () => {
      const routing = await resolveHeteroRouting(deps, firstParty(), {
        ...input,
        explicitDeviceId: 'task-box',
        requestedDeviceId: 'task-box',
      });

      expect(routing.devicePoolFailure).toEqual({
        ok: false,
        poolId: 'dpool-1',
        reason: 'device-not-in-pool',
      });
      expect(routing.cliDeviceId).toBeUndefined();
    });

    it('narrows the account pool to that device when both pools are bound', async () => {
      schedule.mockResolvedValue({ ok: false, poolId: 'apool-1', reason: 'offline' });

      const routing = await resolveHeteroRouting(
        deps,
        firstParty({ accountPoolId: 'apool-1', heterogeneousProvider: { type: 'claude-code' } }),
        { ...input, explicitDeviceId: 'box-b', heteroType: 'claude-code' },
      );

      expect(schedule).toHaveBeenCalledWith(
        'apool-1',
        expect.objectContaining({ allowedDeviceIds: ['box-b'] }),
      );
      expect(routing.devicePoolFailure).toMatchObject({ reason: 'no-login' });
    });
  });

  it('fails the run when the pool cannot be read', async () => {
    getStatus.mockRejectedValue(new Error('db down'));

    const routing = await resolveHeteroRouting(deps, firstParty(), input);

    expect(routing.devicePoolFailure).toEqual({ ok: false, poolId: 'dpool-1', reason: 'error' });
  });

  describe('a share visitor or a bot channel grant', () => {
    const limited = () => [
      { ...firstParty(), shareGate: {} },
      { ...firstParty(), deviceAccessReason: 'bot-channel-granted' },
    ];

    it('keeps the agent’s own device when the pool holds it', async () => {
      getStatus.mockResolvedValue({
        devices: [device('old-device', { rank: 0 }), device('box-b', { rank: 1 })],
        next: 'old-device',
      });
      for (const ctx of limited()) {
        const routing = await resolveHeteroRouting(deps, ctx as any, input);
        expect(routing.deviceHeteroPlan).toMatchObject({
          deviceId: 'topic-device',
          kind: 'device',
        });
        expect(routing.devicePoolFailure).toBeUndefined();
      }
    });

    it('refuses an own device the pool does not hold, instead of widening to the pool', async () => {
      getStatus.mockResolvedValue({ devices: [device('box-b', { rank: 0 })], next: 'box-b' });
      for (const ctx of limited()) {
        const routing = await resolveHeteroRouting(deps, ctx as any, input);
        expect(routing.devicePoolFailure).toEqual({
          ok: false,
          poolId: 'dpool-1',
          reason: 'device-not-in-pool',
        });
      }
    });
  });

  describe('with an account pool too', () => {
    const both = () =>
      firstParty({ accountPoolId: 'apool-1', heterogeneousProvider: { type: 'claude-code' } });
    const claude = { ...input, heteroType: 'claude-code' };

    beforeEach(() => {
      getStatus.mockResolvedValue({
        devices: [
          device('box-a', { rank: 0 }),
          device('box-b', { rank: 1 }),
          device('box-off', { online: false, skipReason: 'offline' }),
        ],
        next: 'box-a',
      });
    });

    it('lets the account pool pick only among the online pool devices', async () => {
      const assignment = {
        accountId: 'acc-1',
        deviceId: 'box-b',
        poolId: 'apool-1',
        routed: { externalAccountId: 'ext-1' },
      };
      schedule.mockResolvedValue({ assignment, ok: true });

      const routing = await resolveHeteroRouting(deps, both(), claude);

      expect(schedule).toHaveBeenCalledWith('apool-1', {
        allowedDeviceIds: ['box-a', 'box-b'],
        preferDeviceId: 'topic-device',
        provider: 'claude-code',
      });
      expect(routing.deviceHeteroPlan).toEqual({
        deviceId: 'box-b',
        kind: 'device',
        target: 'device',
      });
      expect(routing.poolAssignment).toEqual(assignment);
    });

    it('says no pool device holds a login when accounts with quota are signed in elsewhere', async () => {
      schedule.mockResolvedValue({ ok: false, poolId: 'apool-1', reason: 'offline' });

      const routing = await resolveHeteroRouting(deps, both(), claude);

      expect(routing.devicePoolFailure).toEqual({
        ok: false,
        poolId: 'dpool-1',
        reason: 'no-login',
      });
      expect(routing.poolFailure).toBeUndefined();
    });

    it('passes the account pool’s own reason through', async () => {
      const failure = { ok: false, poolId: 'apool-1', reason: 'exhausted', resetsAt: 1 };
      schedule.mockResolvedValue(failure);

      const routing = await resolveHeteroRouting(deps, both(), claude);

      expect(routing.poolFailure).toEqual(failure);
      expect(routing.devicePoolFailure).toBeUndefined();
    });

    it('does not wake a managed device: it could not prove a login', async () => {
      getStatus.mockResolvedValue({
        devices: [device('cloud-box', { online: false, skipReason: 'offline' })],
      });

      const routing = await resolveHeteroRouting(deps, both(), claude);

      expect(findWakeable).not.toHaveBeenCalled();
      expect(schedule).not.toHaveBeenCalled();
      expect(routing.devicePoolFailure).toMatchObject({ reason: 'offline' });
    });
  });
});
