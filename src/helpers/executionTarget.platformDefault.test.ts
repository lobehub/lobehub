import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  applyTopicDeviceBinding,
  applyWebDefaultTarget,
  isSandboxDefaultAvailable,
  resolveExecutionPlan,
  resolveExecutionTarget,
  resolveSoleOwnDeviceId,
} from './executionTarget';

const cfg = (over: Partial<LobeAgentAgencyConfig> = {}): LobeAgentAgencyConfig => ({ ...over });

describe('unset execution target takes the platform default', () => {
  it('shows auto on web and this machine on desktop, gateway or not', () => {
    const web = { clientExecutionAvailable: false, deviceRoutingAvailable: true };
    const desktop = { clientExecutionAvailable: true, deviceRoutingAvailable: true };

    expect(resolveExecutionTarget(undefined, web)).toBe('auto');
    expect(resolveExecutionTarget(cfg(), web)).toBe('auto');
    expect(resolveExecutionTarget(cfg(), { clientExecutionAvailable: false })).toBe('auto');

    expect(resolveExecutionTarget(cfg(), desktop)).toBe('local');
    expect(resolveExecutionTarget(cfg(), { clientExecutionAvailable: true })).toBe('local');
    // an unmerged workspace-shared row never runs on whichever member opened it
    expect(resolveExecutionTarget(cfg(), { ...desktop, workspaceScoped: true })).toBe('auto');

    // an explicit pick wins, but a built-in agent's stored `none` falls back to auto
    expect(resolveExecutionTarget(cfg({ executionTarget: 'auto' }), web)).toBe('auto');
    expect(resolveExecutionTarget(cfg({ executionTarget: 'none' }), desktop)).toBe('auto');
    // hetero agents keep their own fallbacks
    expect(resolveExecutionTarget(cfg(), { ...web, isHetero: true })).toBe('sandbox');
  });

  describe('server plan', () => {
    const gateway = { clientExecutionAvailable: true, onlineDeviceIds: ['device-a'] };

    it('falls back to auto for a web request, activating the single online device', () => {
      expect(resolveExecutionPlan({ ...gateway, agencyConfig: cfg() })).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'auto',
      });
      expect(resolveExecutionPlan({ ...gateway, agencyConfig: undefined })).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'auto',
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
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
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
      // a stored `none` is not the web default: it falls back to auto
      expect(
        resolveExecutionPlan({ ...params, agencyConfig: cfg({ executionTarget: 'none' }) }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
      // hetero agents keep their own runtime
      expect(
        applyWebDefaultTarget(cfg(), {
          isHetero: true,
          sandboxAvailable: true,
          soleOwnDeviceId: 'device-b',
        }),
      ).toEqual(cfg());
    });

    it('runs a web request in the cloud sandbox when the user can run one', () => {
      const web = { ...gateway, agencyConfig: cfg(), defaultSandboxAvailable: true };
      expect(resolveExecutionPlan(web)).toEqual({ kind: 'sandbox', target: 'sandbox' });
      expect(resolveExecutionPlan({ ...web, agencyConfig: undefined })).toEqual({
        kind: 'sandbox',
        target: 'sandbox',
      });
      // the only own device still comes first
      expect(resolveExecutionPlan({ ...web, soleOwnDeviceId: 'device-a' })).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'device',
      });
      // a stored `none` falls back to auto, not to no device
      expect(
        resolveExecutionPlan({ ...web, agencyConfig: cfg({ executionTarget: 'none' }) }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
      // a desktop request keeps this machine, a bot keeps auto
      expect(resolveExecutionPlan({ ...web, localDeviceId: 'device-a' })).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'local',
      });
      expect(resolveExecutionPlan({ ...web, trigger: RequestTrigger.Bot })).toEqual({
        deviceId: 'device-a',
        kind: 'device',
        target: 'auto',
      });
      // legacy chat mode normalizes to agent mode and takes the platform default sandbox
      expect(
        resolveExecutionPlan({ ...web, chatConfig: { enableAgentMode: false } as any }),
      ).toEqual({ kind: 'sandbox', target: 'sandbox' });
    });

    it('falls back to auto when the sandbox is unavailable', () => {
      expect(
        resolveExecutionPlan({ ...gateway, agencyConfig: cfg(), defaultSandboxAvailable: false }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
      expect(
        resolveExecutionPlan({
          ...gateway,
          agencyConfig: cfg(),
          defaultSandboxAvailable: false,
          onlineDeviceIds: [],
        }),
      ).toEqual({ kind: 'device-unrouted', reason: 'no-online-device', target: 'auto' });
    });

    it('leaves a leftover binding routing to its device', () => {
      expect(
        resolveExecutionPlan({ ...gateway, agencyConfig: cfg({ boundDeviceId: 'device-a' }) }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'local' });
    });
  });

  it('defaults to the sandbox only where the deployment offers it to every user', () => {
    expect(isSandboxDefaultAvailable('boxd', false)).toBe(true);
    expect(isSandboxDefaultAvailable('onlyboxes', false)).toBe(true);
    expect(isSandboxDefaultAvailable('market', true)).toBe(true);
    expect(isSandboxDefaultAvailable('market', false)).toBe(false);
    expect(isSandboxDefaultAvailable('unconfigured', true)).toBe(false);
    expect(isSandboxDefaultAvailable(undefined, true)).toBe(false);
  });

  describe('applyWebDefaultTarget', () => {
    it('picks the only own device, then the sandbox, then leaves the config unset', () => {
      expect(
        applyWebDefaultTarget(cfg(), {
          isHetero: false,
          sandboxAvailable: true,
          soleOwnDeviceId: 'a',
        }),
      ).toEqual({ boundDeviceId: 'a', executionTarget: 'device' });
      expect(applyWebDefaultTarget(cfg(), { isHetero: false, sandboxAvailable: true })).toEqual({
        executionTarget: 'sandbox',
      });
      expect(applyWebDefaultTarget(cfg(), { isHetero: false, sandboxAvailable: false })).toEqual(
        cfg(),
      );
    });

    it('never overrides a stored target or a leftover binding', () => {
      const none = cfg({ executionTarget: 'none' });
      expect(applyWebDefaultTarget(none, { isHetero: false, sandboxAvailable: true })).toBe(none);
      const bound = cfg({ boundDeviceId: 'a' });
      expect(applyWebDefaultTarget(bound, { isHetero: false, sandboxAvailable: true })).toBe(bound);
    });

    it('resolves to the sandbox on web, including an unmerged workspace row', () => {
      const applied = applyWebDefaultTarget(cfg(), { isHetero: false, sandboxAvailable: true });
      expect(resolveExecutionTarget(applied, { clientExecutionAvailable: false })).toBe('sandbox');
      expect(
        resolveExecutionTarget(applied, { clientExecutionAvailable: true, workspaceScoped: true }),
      ).toBe('sandbox');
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
