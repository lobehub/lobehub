import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describePoolScheduleFailure } from './accountPool';
import { resolveHeteroRouting } from './routing';

const { getFeatures, schedule } = vi.hoisted(() => ({ getFeatures: vi.fn(), schedule: vi.fn() }));

vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  findWakeableManagedDevices: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/server/services/agentQuota/accountPool', () => ({
  AgentAccountPoolService: vi.fn(function () {
    return { schedule };
  }),
}));

vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getScopedOnlineDevices: vi.fn().mockResolvedValue([{ deviceId: 'only-box', online: true }]),
}));
vi.mock('@/server/services/agentQuota/poolFeatures', () => ({
  getAccountPoolFeatures: getFeatures,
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
  heteroType: 'claude-code',
  isPublicWorkspaceAgent: true,
  requestedDeviceId: 'topic-device',
} as any;
const poolAgent = {
  agencyConfig: {
    accountPoolId: 'pool-1',
    boundDeviceId: 'old-device',
    executionTarget: 'device',
    heterogeneousProvider: { type: 'claude-code' },
  },
  userId: 'creator',
} as any;

const assignment = {
  accountId: 'acc-1',
  deviceId: 'pool-box',
  poolId: 'pool-1',
  routed: { externalAccountId: 'ext-1', name: 'Team 20x' },
};

beforeEach(() => {
  schedule.mockReset();
  getFeatures.mockReset();
  getFeatures.mockResolvedValue({ enabled: true, reorder: false });
  resolveDeviceWorkspaceId.mockReset();
  findTopic.mockReset();
});

describe('resolveHeteroRouting — account pool', () => {
  it('dispatches to the device the pool scheduled, over the bound and requested device', async () => {
    schedule.mockResolvedValue({ assignment, ok: true });
    resolveDeviceWorkspaceId.mockResolvedValue('ws');

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      input,
    );

    expect(schedule).toHaveBeenCalledWith('pool-1', {
      preferDeviceId: 'topic-device',
      provider: 'claude-code',
    });
    expect(routing.deviceHeteroPlan).toEqual({
      deviceId: 'pool-box',
      kind: 'device',
      target: 'device',
    });
    expect(routing.cliDeviceId).toBe('pool-box');
    expect(routing.cliDeviceWorkspaceId).toBe('ws');
    expect(routing.poolAssignment).toEqual(assignment);
    expect(routing.poolFailure).toBeUndefined();
  });

  it('wakes the asleep managed device the pool picked, keeping the pool’s account', async () => {
    const wake = { deviceId: 'pool-cloud', scope: 'workspace', workspaceId: 'ws' };
    const asleep = { ...assignment, deviceId: 'pool-cloud', wake };
    schedule.mockResolvedValue({ assignment: asleep, ok: true });
    resolveDeviceWorkspaceId.mockResolvedValue('ws');

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      input,
    );

    expect(routing.deviceHeteroPlan).toEqual({
      deviceId: 'pool-cloud',
      kind: 'device-wakeable',
      target: 'device',
    });
    expect(routing.cliDeviceId).toBe('pool-cloud');
    expect(routing.wakeableCliDevices).toEqual([wake]);
    expect(routing.poolAssignment).toEqual(asleep);
  });

  it('leaves the run unrouted with the pool’s reason when nothing is available', async () => {
    const failure = { ok: false, reason: 'exhausted', resetsAt: 1_800_000_000_000 };
    schedule.mockResolvedValue(failure);

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      input,
    );

    expect(routing.deviceHeteroPlan?.kind).toBe('device-unrouted');
    expect(routing.cliDeviceId).toBeUndefined();
    expect(routing.poolFailure).toEqual(failure);
    expect(describePoolScheduleFailure(failure as any)).toContain('2027-01-15 08:00 UTC');
  });

  it('fails the run when the scheduler cannot read the pool', async () => {
    schedule.mockRejectedValue(new Error('db down'));

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      input,
    );

    expect(routing.poolFailure).toEqual({ ok: false, poolId: 'pool-1', reason: 'error' });
  });

  it('schedules a Codex agent bound to a pool through that pool', async () => {
    schedule.mockResolvedValue({ assignment, ok: true });
    const codexAgent = {
      ...poolAgent,
      agencyConfig: { ...poolAgent.agencyConfig, heterogeneousProvider: { type: 'codex' } },
    };

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: codexAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      { ...input, heteroType: 'codex' },
    );

    expect(schedule).toHaveBeenCalledWith('pool-1', {
      preferDeviceId: 'topic-device',
      provider: 'codex',
    });
    expect(routing.poolAssignment).toEqual(assignment);
  });

  it('keeps device routing for an agent without a pool, a type no pool runs, or a denied sender', async () => {
    const unbound = await resolveHeteroRouting(
      deps,
      { agentConfig: { agencyConfig: { executionTarget: 'device' } }, canUseDevice: true } as any,
      input,
    );
    expect(unbound.deviceHeteroPlan).toMatchObject({ deviceId: 'topic-device', kind: 'device' });

    const opencode = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      { ...input, heteroType: 'opencode' },
    );
    expect(opencode.poolAssignment).toBeUndefined();

    const denied = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: false },
      input,
    );
    expect(denied.poolAssignment).toBeUndefined();
    expect(denied.deviceHeteroPlan?.kind).not.toBe('device');

    expect(schedule).not.toHaveBeenCalled();
  });

  it('prefers the device the topic already runs on when no device was requested', async () => {
    schedule.mockResolvedValue({ assignment, ok: true });
    findTopic.mockResolvedValue({ metadata: { boundDeviceId: 'topic-box' } });

    await resolveHeteroRouting(
      deps,
      {
        agentConfig: poolAgent,
        canUseDevice: true,
        deviceAccessReason: 'first-party',
        topicId: 'tpc-1',
      },
      { ...input, requestedDeviceId: undefined },
    );

    expect(findTopic).toHaveBeenCalledWith('tpc-1');
    expect(schedule).toHaveBeenCalledWith('pool-1', {
      preferDeviceId: 'topic-box',
      provider: 'claude-code',
    });
  });

  it('does not use the pool for a caller whose access reason is unknown', async () => {
    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true },
      input,
    );

    expect(schedule).not.toHaveBeenCalled();
    expect(routing.poolAssignment).toBeUndefined();
  });

  it('keeps a share visitor and a granted bot channel on the agent’s own device', async () => {
    const visitor = await resolveHeteroRouting(
      deps,
      {
        agentConfig: poolAgent,
        canUseDevice: true,
        deviceAccessReason: 'share-visitor-granted',
        shareGate: { canUseDevice: true } as any,
      },
      input,
    );
    const channel = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'bot-channel-granted' },
      input,
    );

    expect(schedule).not.toHaveBeenCalled();
    for (const routing of [visitor, channel]) {
      expect(routing.poolAssignment).toBeUndefined();
      expect(routing.deviceHeteroPlan).toMatchObject({ deviceId: 'topic-device', kind: 'device' });
    }
  });

  it('schedules for the owner’s own bot', async () => {
    schedule.mockResolvedValue({ assignment, ok: true });

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'bot-owner' },
      input,
    );

    expect(routing.poolAssignment).toEqual(assignment);
  });

  it('lets an env that picks its own login keep the device binding', async () => {
    const routing = await resolveHeteroRouting(
      deps,
      {
        agentConfig: {
          ...poolAgent,
          agencyConfig: {
            ...poolAgent.agencyConfig,
            heterogeneousProvider: { env: { CLAUDE_CONFIG_DIR: '/tmp/x' }, type: 'claude-code' },
          },
        },
        canUseDevice: true,
      },
      input,
    );

    expect(schedule).not.toHaveBeenCalled();
    expect(routing.poolAssignment).toBeUndefined();
  });

  it.each([
    [
      'the account_pool flag is off',
      () => getFeatures.mockResolvedValue({ enabled: false, reorder: false }),
    ],
    ['the flag cannot be read', () => getFeatures.mockRejectedValue(new Error('config down'))],
  ])('runs a pool-bound agent as if unbound when %s', async (_name, arrange) => {
    arrange();

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true },
      input,
    );

    expect(schedule).not.toHaveBeenCalled();
    expect(routing.poolAssignment).toBeUndefined();
    expect(routing.poolFailure).toBeUndefined();
  });

  it('falls back to the sole online device when pools are closed and the binding names no device', async () => {
    getFeatures.mockResolvedValue({ enabled: false, reorder: false });
    resolveDeviceWorkspaceId.mockResolvedValue('ws');

    const routing = await resolveHeteroRouting(
      deps,
      {
        agentConfig: {
          agencyConfig: { accountPoolId: 'pool-1', heterogeneousProvider: { type: 'claude-code' } },
          userId: 'creator',
        } as any,
        canUseDevice: true,
      },
      { ...input, requestedDeviceId: undefined },
    );

    expect(schedule).not.toHaveBeenCalled();
    expect(routing.cliDeviceId).toBe('only-box');
  });

  it('logs a failed gate read before dropping the binding', async () => {
    const error = new Error('config down');
    getFeatures.mockRejectedValue(error);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await resolveHeteroRouting(deps, { agentConfig: poolAgent, canUseDevice: true }, input);

    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('[AccountPool]'),
      expect.objectContaining({ error, poolId: 'pool-1' }),
    );
    spy.mockRestore();
  });

  it('does not log when the flag is simply off', async () => {
    getFeatures.mockResolvedValue({ enabled: false, reorder: false });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await resolveHeteroRouting(deps, { agentConfig: poolAgent, canUseDevice: true }, input);

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
