import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { resolveExecutionPlan } from './executionTarget';

const cfg = (over: Partial<LobeAgentAgencyConfig> = {}): LobeAgentAgencyConfig => ({ ...over });
const ONLINE_A = ['device-a'];
const ONLINE_AB = ['device-a', 'device-b'];
const auto = cfg({ executionTarget: 'auto' });

describe('resolveExecutionPlan — sourceDeviceId (the device the user sent from)', () => {
  it('routes to the device the user sent from when several are online', () => {
    expect(
      resolveExecutionPlan({
        agencyConfig: auto,
        clientExecutionAvailable: true,
        onlineDeviceIds: ONLINE_AB,
        sourceDeviceId: 'device-b',
      }),
    ).toEqual({ deviceId: 'device-b', kind: 'device', target: 'auto' });
  });

  it('prefers the sending device over the only other online one', () => {
    expect(
      resolveExecutionPlan({
        agencyConfig: auto,
        clientExecutionAvailable: true,
        onlineDeviceIds: ['device-a', 'device-b'],
        sourceDeviceId: 'device-a',
      }),
    ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
  });

  it('falls back to the usual pick when the sending device is not online', () => {
    expect(
      resolveExecutionPlan({
        agencyConfig: auto,
        clientExecutionAvailable: true,
        onlineDeviceIds: ONLINE_A,
        sourceDeviceId: 'device-offline',
      }),
    ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
    expect(
      resolveExecutionPlan({
        agencyConfig: auto,
        clientExecutionAvailable: true,
        onlineDeviceIds: ONLINE_AB,
        sourceDeviceId: 'device-offline',
      }),
    ).toEqual({ kind: 'device-unrouted', reason: 'ambiguous-online-devices', target: 'auto' });
  });

  it('lets an explicit requestedDeviceId win over the sending device', () => {
    expect(
      resolveExecutionPlan({
        agencyConfig: auto,
        clientExecutionAvailable: true,
        onlineDeviceIds: ONLINE_AB,
        requestedDeviceId: 'device-a',
        sourceDeviceId: 'device-b',
      }),
    ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
  });

  it('never moves a non-auto target to the sending device', () => {
    expect(
      resolveExecutionPlan({
        agencyConfig: cfg({ executionTarget: 'sandbox' }),
        clientExecutionAvailable: true,
        onlineDeviceIds: ONLINE_AB,
        sourceDeviceId: 'device-b',
      }),
    ).toEqual({ kind: 'sandbox', target: 'sandbox' });
    expect(
      resolveExecutionPlan({
        agencyConfig: cfg({ boundDeviceId: 'device-a', executionTarget: 'device' }),
        clientExecutionAvailable: true,
        onlineDeviceIds: ONLINE_AB,
        sourceDeviceId: 'device-b',
      }),
    ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'device' });
  });
});
