import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { resolveExecutionPlan, resolveExecutionTarget } from './executionTarget';

const cfg = (over: Partial<LobeAgentAgencyConfig> = {}): LobeAgentAgencyConfig => ({ ...over });
const ONLINE_A = ['device-a'];

// A built-in agent in agent mode never holds `none`: stored or defaulted, it
// falls back to `auto`. Only a fixed contract and chat mode keep no device.
describe('none falls back to auto for built-in agents', () => {
  describe('resolveExecutionTarget', () => {
    it('falls a stored `none` back to `auto` for a built-in agent on both platforms', () => {
      expect(
        resolveExecutionTarget(cfg({ executionTarget: 'none' }), {
          clientExecutionAvailable: true,
        }),
      ).toBe('auto');
      expect(
        resolveExecutionTarget(cfg({ executionTarget: 'none' }), {
          clientExecutionAvailable: false,
        }),
      ).toBe('auto');
    });

    it('keeps `none` only under a fixed contract', () => {
      const fixedNone = cfg({ executionTarget: 'none', executionTargetSelectionPolicy: 'fixed' });
      expect(resolveExecutionTarget(fixedNone, { clientExecutionAvailable: true })).toBe('none');
      expect(resolveExecutionTarget(fixedNone, { clientExecutionAvailable: false })).toBe('none');
      expect(
        resolveExecutionTarget(fixedNone, {
          clientExecutionAvailable: true,
          trigger: RequestTrigger.Bot,
        }),
      ).toBe('none');
      // a member-switchable agent has no such contract
      expect(
        resolveExecutionTarget(
          cfg({ executionTarget: 'none', executionTargetSelectionPolicy: 'member' }),
          { clientExecutionAvailable: true },
        ),
      ).toBe('auto');
    });

    it('falls a stored `none` back to `auto`, so the bot can reach a device', () => {
      expect(
        resolveExecutionTarget(cfg({ executionTarget: 'none' }), {
          clientExecutionAvailable: true,
          trigger: RequestTrigger.Bot,
        }),
      ).toBe('auto');
    });
  });

  describe('resolveExecutionPlan', () => {
    it("runs a built-in agent's stored `none` as auto", () => {
      expect(
        resolveExecutionPlan({
          agencyConfig: cfg({ executionTarget: 'none' }),
          clientExecutionAvailable: true,
          onlineDeviceIds: ONLINE_A,
        }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
      // auto ignores a leftover binding and picks fresh
      expect(
        resolveExecutionPlan({
          agencyConfig: cfg({ boundDeviceId: 'device-b', executionTarget: 'none' }),
          clientExecutionAvailable: true,
          onlineDeviceIds: ONLINE_A,
        }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
    });

    it('never routes a fixed `none` to a device', () => {
      expect(
        resolveExecutionPlan({
          agencyConfig: cfg({
            boundDeviceId: 'device-a',
            executionTarget: 'none',
            executionTargetSelectionPolicy: 'fixed',
          }),
          clientExecutionAvailable: true,
          onlineDeviceIds: ONLINE_A,
          trigger: RequestTrigger.Bot,
        }),
      ).toEqual({ kind: 'none', target: 'none' });
    });

    it('normalizes legacy enableAgentMode=false so stored `none` falls back to auto', () => {
      expect(
        resolveExecutionPlan({
          agencyConfig: cfg({ executionTarget: 'none' }),
          chatConfig: { enableAgentMode: false } as any,
          clientExecutionAvailable: true,
          onlineDeviceIds: ONLINE_A,
        }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
    });

    it('auto-activates a stored `none` — a bot run reaches the online device', () => {
      // An IM-bot run on an agent whose `none` was saved by an older client
      // used to stay without a device for good.
      expect(
        resolveExecutionPlan({
          agencyConfig: cfg({ executionTarget: 'none' }),
          clientExecutionAvailable: true,
          onlineDeviceIds: ONLINE_A,
          trigger: RequestTrigger.Bot,
        }),
      ).toEqual({ deviceId: 'device-a', kind: 'device', target: 'auto' });
    });
  });
});
