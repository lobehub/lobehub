import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  applySoleOwnDeviceDefault,
  dropRemovedDeviceBinding,
  isExecutionTargetUnselected,
  resolveCallerAgencyConfig,
  resolveExecutionPlan,
  resolveExecutionTarget,
  resolveWorkspaceScoped,
} from './executionTarget';

const removed = (...ids: string[]) => ({
  isDeviceRemoved: (deviceId: string) => ids.includes(deviceId),
  localExecutionAvailable: false,
});
const onDesktop = (...ids: string[]) => ({ ...removed(...ids), localExecutionAvailable: true });

const gone: LobeAgentAgencyConfig = { boundDeviceId: 'gone', executionTarget: 'device' };

describe('dropRemovedDeviceBinding', () => {
  it('forgets a device pick whose device was removed', () => {
    expect(dropRemovedDeviceBinding(gone, removed('gone'))).toEqual({});
    // legacy rows stored the binding without a target
    expect(dropRemovedDeviceBinding({ boundDeviceId: 'gone' }, removed('gone'))).toEqual({});
  });

  it('keeps everything else the config carries', () => {
    const config: LobeAgentAgencyConfig = {
      ...gone,
      heterogeneousProvider: {
        type: 'claude-code',
      } as LobeAgentAgencyConfig['heterogeneousProvider'],
      localSandbox: true,
    };

    expect(dropRemovedDeviceBinding(config, removed('gone'))).toEqual({
      heterogeneousProvider: { type: 'claude-code' },
      localSandbox: true,
    });
  });

  it('leaves a device that still exists, offline or not', () => {
    expect(dropRemovedDeviceBinding(gone, removed())).toBe(gone);
    expect(dropRemovedDeviceBinding(gone, removed('another'))).toBe(gone);
  });

  it('keeps `local` where it runs in-process, and only drops its stale binding', () => {
    const local: LobeAgentAgencyConfig = { boundDeviceId: 'gone', executionTarget: 'local' };

    expect(dropRemovedDeviceBinding(local, onDesktop('gone'))).toEqual({
      executionTarget: 'local',
    });
    // elsewhere `local` only ever meant that machine
    expect(dropRemovedDeviceBinding(local, removed('gone'))).toEqual({});
  });

  it('never moves a fixed contract or a target that ignores the binding', () => {
    const fixed: LobeAgentAgencyConfig = { ...gone, executionTargetSelectionPolicy: 'fixed' };
    expect(dropRemovedDeviceBinding(fixed, removed('gone'))).toBe(fixed);

    for (const executionTarget of ['auto', 'sandbox', 'none'] as const) {
      const dormant: LobeAgentAgencyConfig = { boundDeviceId: 'gone', executionTarget };
      expect(dropRemovedDeviceBinding(dormant, removed('gone'))).toBe(dormant);
    }
  });

  it('passes a missing config through', () => {
    expect(dropRemovedDeviceBinding(undefined, removed('gone'))).toBeUndefined();
    expect(dropRemovedDeviceBinding(null, removed('gone'))).toBeUndefined();
  });
});

describe('a removed device falls back to the platform default', () => {
  const personal = {};

  it('shows this computer on desktop and no device on web', () => {
    const { agencyConfig, deviceBindingRemoved } = resolveCallerAgencyConfig(
      gone,
      undefined,
      personal,
      removed('gone'),
    );

    expect(deviceBindingRemoved).toBe(true);
    expect(resolveExecutionTarget(agencyConfig, { clientExecutionAvailable: true })).toBe('local');
    expect(resolveExecutionTarget(agencyConfig, { clientExecutionAvailable: false })).toBe('none');
  });

  it("takes the user's only own device on web", () => {
    const { agencyConfig } = resolveCallerAgencyConfig(gone, undefined, personal, removed('gone'));

    expect(applySoleOwnDeviceDefault(agencyConfig, 'laptop', false)).toEqual({
      boundDeviceId: 'laptop',
      executionTarget: 'device',
    });
  });

  it('leaves an external agent unselected instead of guessing a machine', () => {
    const { agencyConfig } = resolveCallerAgencyConfig(
      { ...gone, heterogeneousProvider: { type: 'claude-code' } as never },
      undefined,
      personal,
      removed('gone'),
    );
    const target = resolveExecutionTarget(agencyConfig, {
      clientExecutionAvailable: true,
      isHetero: true,
    });

    expect(isExecutionTargetUnselected(agencyConfig, target)).toBe(true);
  });

  it('reports nothing while the device still exists', () => {
    expect(resolveCallerAgencyConfig(gone, undefined, personal, removed())).toEqual({
      agencyConfig: gone,
      deviceBindingRemoved: false,
      deviceOverride: undefined,
    });
  });

  describe('server plan', () => {
    const gateway = { clientExecutionAvailable: true, onlineDeviceIds: ['laptop'] };

    it('stays locked to the removed device without the fallback', () => {
      expect(resolveExecutionPlan({ ...gateway, agencyConfig: gone })).toEqual({
        kind: 'device-unrouted',
        reason: 'bound-device-offline',
        target: 'device',
      });
    });

    it('plans a web run like one with no device chosen', () => {
      const { agencyConfig } = resolveCallerAgencyConfig(
        gone,
        undefined,
        personal,
        removed('gone'),
      );

      expect(resolveExecutionPlan({ ...gateway, agencyConfig })).toEqual({
        kind: 'none',
        target: 'none',
      });
      expect(resolveExecutionPlan({ ...gateway, agencyConfig, soleOwnDeviceId: 'laptop' })).toEqual(
        {
          deviceId: 'laptop',
          kind: 'device',
          target: 'device',
        },
      );
    });

    it('runs a desktop request on the sending machine', () => {
      const { agencyConfig } = resolveCallerAgencyConfig(
        gone,
        undefined,
        personal,
        onDesktop('gone'),
      );

      expect(resolveExecutionPlan({ ...gateway, agencyConfig, localDeviceId: 'laptop' })).toEqual({
        deviceId: 'laptop',
        kind: 'device',
        target: 'local',
      });
    });
  });
});

describe('a workspace member whose own pick was removed', () => {
  const member = { canManage: false, visibility: 'public' as const, workspaceId: 'ws-1' };
  const shared: LobeAgentAgencyConfig = { boundDeviceId: 'build-box', executionTarget: 'device' };
  const override = { boundDeviceId: 'gone', executionTarget: 'device' as const };

  it('falls back to the shared target and is workspace-scoped again', () => {
    const caller = resolveCallerAgencyConfig(shared, override, member, removed('gone'));

    expect(caller).toEqual({
      agencyConfig: shared,
      deviceBindingRemoved: true,
      deviceOverride: {},
    });
    expect(resolveWorkspaceScoped(true, caller.deviceOverride)).toBe(true);
  });

  it('keeps the rest of the override', () => {
    const { agencyConfig, deviceOverride } = resolveCallerAgencyConfig(
      shared,
      { ...override, localSandbox: true },
      member,
      removed('gone'),
    );

    expect(deviceOverride).toEqual({ localSandbox: true });
    expect(agencyConfig).toEqual({ ...shared, localSandbox: true });
  });

  it('takes the platform default when the shared device is gone too', () => {
    const { agencyConfig } = resolveCallerAgencyConfig(
      shared,
      override,
      member,
      removed('gone', 'build-box'),
    );

    expect(agencyConfig).toEqual({});
  });

  it('never moves a fixed shared target', () => {
    const fixed: LobeAgentAgencyConfig = { ...shared, executionTargetSelectionPolicy: 'fixed' };

    expect(
      resolveCallerAgencyConfig(fixed, undefined, member, removed('build-box')).agencyConfig,
    ).toEqual(fixed);
  });
});
