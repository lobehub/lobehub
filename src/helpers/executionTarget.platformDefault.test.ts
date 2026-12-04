import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  applySoleOwnDeviceDefault,
  applyTopicDeviceBinding,
  applyWebNewAgentExecutionTarget,
  resolveExecutionPlan,
  resolveExecutionTarget,
  resolveSoleOwnDeviceId,
} from './executionTarget';

const cfg = (over: Partial<LobeAgentAgencyConfig> = {}): LobeAgentAgencyConfig => ({ ...over });

describe('unset execution target takes the platform default', () => {
  it('shows no device on web and this machine on desktop, gateway or not', () => {
    const web = { clientExecutionAvailable: false, deviceRoutingAvailable: true };
    const desktop = { clientExecutionAvailable: true, deviceRoutingAvailable: true };

    expect(resolveExecutionTarget(undefined, web)).toBe('none');
    expect(resolveExecutionTarget(cfg(), web)).toBe('none');
    expect(resolveExecutionTarget(cfg(), { clientExecutionAvailable: false })).toBe('none');

    expect(resolveExecutionTarget(cfg(), desktop)).toBe('local');
    expect(resolveExecutionTarget(cfg(), { clientExecutionAvailable: true })).toBe('local');
    // an unmerged workspace-shared row never runs on whichever member opened it
    expect(resolveExecutionTarget(cfg(), { ...desktop, workspaceScoped: true })).toBe('none');

    // an explicit pick always wins
    expect(resolveExecutionTarget(cfg({ executionTarget: 'auto' }), web)).toBe('auto');
    expect(resolveExecutionTarget(cfg({ executionTarget: 'none' }), desktop)).toBe('none');
    // hetero agents keep their own fallbacks
    expect(resolveExecutionTarget(cfg(), { ...web, isHetero: true })).toBe('sandbox');
  });

  describe('server plan', () => {
    const gateway = { clientExecutionAvailable: true, onlineDeviceIds: ['device-a'] };

    it('gives a web request no device, even with a single device online', () => {
      expect(resolveExecutionPlan({ ...gateway, agencyConfig: cfg() })).toEqual({
        kind: 'none',
        target: 'none',
      });
      expect(resolveExecutionPlan({ ...gateway, agencyConfig: undefined })).toEqual({
        kind: 'none',
        target: 'none',
      });
    });

    it('runs a desktop request on the sending machine', () => {
      expect(
        resolveExecutionPlan({
          ...gateway,
          agencyConfig: cfg(),
          localDeviceId: 'device-a',
          requestedDeviceId: 'device-a',
        }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'local' });
      expect(
        resolveExecutionPlan({ ...gateway, agencyConfig: cfg(), localDeviceId: 'device-a' }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'local' });
    });

    it('still honours an explicitly requested device', () => {
      // `lh topic send --device`, a task deviceId: the request picks the machine
      expect(
        resolveExecutionPlan({ ...gateway, agencyConfig: cfg(), requestedDeviceId: 'device-a' }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'device' });
    });

    it('keeps the bot auto-activation and an explicit auto', () => {
      expect(
        resolveExecutionPlan({ ...gateway, agencyConfig: cfg(), trigger: RequestTrigger.Bot }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
      expect(
        resolveExecutionPlan({ ...gateway, agencyConfig: cfg({ executionTarget: 'auto' }) }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
    });

    it("binds a web request to the user's only own device", () => {
      const web = { ...gateway, agencyConfig: cfg(), soleOwnDeviceId: 'device-a' };
      expect(resolveExecutionPlan(web)).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'device',
      });
    });

    it('ignores the only own device outside the web default', () => {
      const params = { ...gateway, agencyConfig: cfg(), soleOwnDeviceId: 'device-b' };
      // a desktop request runs on itself
      expect(resolveExecutionPlan({ ...params, localDeviceId: 'device-a' })).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'local',
      });
      // a bot keeps auto
      expect(resolveExecutionPlan({ ...params, trigger: RequestTrigger.Bot })).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'auto',
      });
      // an explicit pick wins
      expect(
        resolveExecutionPlan({ ...params, agencyConfig: cfg({ executionTarget: 'none' }) }),
      ).toEqual({ kind: 'none', target: 'none' });
      // hetero agents keep their own runtime
      expect(applySoleOwnDeviceDefault(cfg(), 'device-b', true)).toEqual(cfg());
    });

    it('leaves a leftover binding routing to its device', () => {
      expect(
        resolveExecutionPlan({ ...gateway, agencyConfig: cfg({ boundDeviceId: 'device-a' }) }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'local' });
    });
  });

  it('counts only online, personal, non-managed devices as the own device', () => {
    const own = (deviceId: string, online = true) => ({ deviceId, online, scope: 'personal' });
    expect(resolveSoleOwnDeviceId([own('a')])).toBe('a');
    expect(resolveSoleOwnDeviceId([own('a'), own('b')])).toBeUndefined();
    expect(resolveSoleOwnDeviceId([])).toBeUndefined();
    // only the online one counts
    expect(resolveSoleOwnDeviceId([own('a'), own('b', false)])).toBe('a');
    expect(resolveSoleOwnDeviceId([own('a', false)])).toBeUndefined();
    expect(
      resolveSoleOwnDeviceId([
        own('a'),
        { ...own('cloud'), managed: true },
        { deviceId: 'shared', online: true, scope: 'workspace' },
      ]),
    ).toBe('a');
  });

  describe('applyTopicDeviceBinding', () => {
    it('keeps a conversation with no stored target on the machine it ran on', () => {
      // The unset default is a concrete target, not `auto`, so the topic's
      // machine wins over the agent-level default like for any other target.
      expect(
        applyTopicDeviceBinding({ agencyConfig: cfg(), workspaceScoped: false }, 'dev-a', 'dev-b')
          .agencyConfig,
      ).toMatchObject({ boundDeviceId: 'dev-a', executionTarget: 'device' });
      expect(
        applyTopicDeviceBinding({ agencyConfig: cfg(), workspaceScoped: false }, 'dev-a', 'dev-a')
          .agencyConfig,
      ).toMatchObject({ boundDeviceId: 'dev-a', executionTarget: 'local' });
    });

    it('lets an explicit auto re-pick a device every run', () => {
      const auto = cfg({ executionTarget: 'auto' });
      expect(
        applyTopicDeviceBinding({ agencyConfig: auto, workspaceScoped: false }, 'dev-a', undefined)
          .agencyConfig,
      ).toBe(auto);
    });
  });
});

describe('applyWebNewAgentExecutionTarget', () => {
  it('sets the cloud sandbox on a plain agent with no target', () => {
    expect(applyWebNewAgentExecutionTarget(undefined, false)).toEqual({
      executionTarget: 'sandbox',
    });
    expect(applyWebNewAgentExecutionTarget(null, false)).toEqual({ executionTarget: 'sandbox' });
    expect(applyWebNewAgentExecutionTarget(cfg({ enableGraphMode: true }), false)).toEqual({
      enableGraphMode: true,
      executionTarget: 'sandbox',
    });
  });

  it('keeps an explicit target, a device binding and heterogeneous agents as given', () => {
    const explicit = cfg({ executionTarget: 'auto' });
    const bound = cfg({ boundDeviceId: 'dev-1' });
    const hetero = cfg({ heterogeneousProvider: { type: 'claude-code' } });

    expect(applyWebNewAgentExecutionTarget(explicit, false)).toBe(explicit);
    expect(applyWebNewAgentExecutionTarget(bound, false)).toBe(bound);
    expect(applyWebNewAgentExecutionTarget(hetero, false)).toBe(hetero);
    expect(applyWebNewAgentExecutionTarget(undefined, true)).toBeUndefined();
  });
});
