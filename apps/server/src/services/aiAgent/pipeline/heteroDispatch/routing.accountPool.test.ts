import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AccountPoolSlot from '@/business/server/accountPool';

import { resolveHeteroRouting } from './routing';

const { schedule, withoutClosed } = vi.hoisted(() => ({
  schedule: vi.fn(),
  withoutClosed: vi.fn(),
}));

vi.mock('@/business/server/accountPool', () => ({
  scheduleAccountPoolRun: schedule,
  withoutClosedAccountPool: withoutClosed,
}));
vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  findWakeableManagedDevices: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getScopedOnlineDevices: vi.fn().mockResolvedValue([{ deviceId: 'only-box', online: true }]),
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
  schedule.mockResolvedValue(undefined);
  withoutClosed.mockReset();
  withoutClosed.mockImplementation(async (_scope, agentConfig) => agentConfig);
  resolveDeviceWorkspaceId.mockReset();
  findTopic.mockReset();
});

describe('resolveHeteroRouting — account pool slot', () => {
  it('dispatches to the device the pool scheduled, over the bound and requested device', async () => {
    schedule.mockResolvedValue({ assignment, ok: true });
    resolveDeviceWorkspaceId.mockResolvedValue('ws');

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      input,
    );

    expect(schedule).toHaveBeenCalledWith(
      deps,
      expect.objectContaining({
        agencyConfig: poolAgent.agencyConfig,
        deviceAccessReason: 'first-party',
        heteroType: 'claude-code',
        shared: false,
      }),
    );
    expect(await schedule.mock.calls[0][1].preferDeviceId()).toBe('topic-device');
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
    expect(routing.wakeableCliDevices).toEqual([wake]);
    expect(routing.poolAssignment).toEqual(asleep);
  });

  it('leaves the run unrouted with the pool’s failure when nothing is available', async () => {
    const failure = {
      detail: 'Every account in the pool is out of quota.',
      errorData: { code: 'ACCOUNT_POOL_UNAVAILABLE', poolId: 'pool-1', reason: 'exhausted' },
      ok: false,
    };
    schedule.mockResolvedValue(failure);

    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      input,
    );

    expect(routing.deviceHeteroPlan?.kind).toBe('device-unrouted');
    expect(routing.cliDeviceId).toBeUndefined();
    expect(routing.poolFailure).toEqual(failure);
  });

  it('prefers the device the topic already runs on when no device was requested', async () => {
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

    expect(await schedule.mock.calls[0][1].preferDeviceId()).toBe('topic-box');
    expect(findTopic).toHaveBeenCalledWith('tpc-1');
  });

  it('never asks the pool for a sender denied the device or a remote agent', async () => {
    const denied = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: false },
      input,
    );
    expect(denied.poolAssignment).toBeUndefined();
    expect(denied.deviceHeteroPlan?.kind).not.toBe('device');
    expect(schedule).not.toHaveBeenCalled();
  });

  it('keeps device routing when no pool places the run', async () => {
    const routing = await resolveHeteroRouting(
      deps,
      { agentConfig: poolAgent, canUseDevice: true, deviceAccessReason: 'first-party' },
      input,
    );

    expect(routing.poolAssignment).toBeUndefined();
    expect(routing.poolFailure).toBeUndefined();
    expect(routing.deviceHeteroPlan).toMatchObject({ deviceId: 'topic-device', kind: 'device' });
  });
});

describe('resolveHeteroRouting — open-source account pool default', () => {
  it('ignores a stored pool binding and falls back to the sole online device', async () => {
    const actual = await vi.importActual<typeof AccountPoolSlot>('@/business/server/accountPool');
    withoutClosed.mockImplementation(actual.withoutClosedAccountPool);
    schedule.mockImplementation(actual.scheduleAccountPoolRun);
    resolveDeviceWorkspaceId.mockResolvedValue(undefined);

    const routing = await resolveHeteroRouting(
      deps,
      {
        agentConfig: {
          agencyConfig: { accountPoolId: 'pool-1', heterogeneousProvider: { type: 'claude-code' } },
          userId: 'creator',
        } as any,
        canUseDevice: true,
        deviceAccessReason: 'first-party',
      },
      { ...input, requestedDeviceId: undefined },
    );

    expect(routing.poolAssignment).toBeUndefined();
    expect(routing.cliDeviceId).toBe('only-box');
  });
});
