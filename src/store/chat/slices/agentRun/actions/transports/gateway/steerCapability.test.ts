import { afterEach, describe, expect, it } from 'vitest';

import {
  buildRuntimeSteerCacheKey,
  readRememberedRuntimeSteerCapability,
  recordRuntimeSteerCapability,
  resetRememberedRuntimeSteer,
  resolveInitialRunSteerMetadata,
  resolveRuntimeSteerScope,
} from './steerCapability';

describe('steerCapability', () => {
  afterEach(() => {
    resetRememberedRuntimeSteer();
  });

  describe('resolveInitialRunSteerMetadata', () => {
    it('prefers an explicit dispatch liveSteer boolean over static or remembered values', () => {
      expect(
        resolveInitialRunSteerMetadata({
          heteroType: 'codex',
          liveSteer: true,
          rememberedLiveSteer: false,
        }),
      ).toEqual({ liveSteer: true });
      expect(
        resolveInitialRunSteerMetadata({
          heteroType: 'codex',
          liveSteer: false,
          rememberedLiveSteer: true,
        }),
      ).toEqual({ steerUnsupported: true });
    });

    it('resolves static hetero capabilities immediately', () => {
      expect(resolveInitialRunSteerMetadata({ heteroType: 'claude-code' })).toEqual({
        liveSteer: true,
      });
      expect(resolveInitialRunSteerMetadata({ heteroType: 'antigravity' })).toEqual({
        liveSteer: true,
      });
      expect(resolveInitialRunSteerMetadata({ heteroType: 'opencode' })).toEqual({
        steerUnsupported: true,
      });
      expect(resolveInitialRunSteerMetadata({ heteroType: 'openclaw' })).toEqual({
        steerUnsupported: true,
      });
    });

    it('returns empty metadata for native AgentRuntime', () => {
      expect(resolveInitialRunSteerMetadata({ heteroType: null })).toEqual({});
    });

    it('reuses remembered runtime reports for Codex / Devin and stays unknown when absent', () => {
      expect(resolveInitialRunSteerMetadata({ heteroType: 'codex' })).toEqual({});
      expect(
        resolveInitialRunSteerMetadata({ heteroType: 'codex', rememberedLiveSteer: true }),
      ).toEqual({ liveSteer: true });
      expect(
        resolveInitialRunSteerMetadata({ heteroType: 'codex', rememberedLiveSteer: false }),
      ).toEqual({ steerUnsupported: true });
      expect(
        resolveInitialRunSteerMetadata({ heteroType: 'devin', rememberedLiveSteer: true }),
      ).toEqual({ liveSteer: true });
    });

    it('falls back to loaded agent steerCapability when heteroType is omitted', () => {
      expect(resolveInitialRunSteerMetadata({ agentSteerCapability: 'supported' })).toEqual({
        liveSteer: true,
      });
      expect(resolveInitialRunSteerMetadata({ agentSteerCapability: 'unsupported' })).toEqual({
        steerUnsupported: true,
      });
      expect(
        resolveInitialRunSteerMetadata({
          agentSteerCapability: 'runtime',
          rememberedLiveSteer: true,
        }),
      ).toEqual({ liveSteer: true });
    });
  });

  describe('runtime steer capability cache & topic reuse', () => {
    it('reuses a previous turn report across turns for the same Codex agent and device', () => {
      const scope = resolveRuntimeSteerScope({
        agentConfig: {
          agencyConfig: {
            boundDeviceId: 'dev-1',
            executionTarget: 'device',
            heterogeneousProvider: { type: 'codex' },
          },
        },
        agentId: 'agt-codex',
        codexAppServer: true,
      });

      expect(readRememberedRuntimeSteerCapability(scope)).toBeUndefined();
      recordRuntimeSteerCapability(scope, true);
      expect(readRememberedRuntimeSteerCapability(scope)).toBe(true);

      // Switching devices or disabling Codex App Server uses a distinct cache key.
      const otherDevice = resolveRuntimeSteerScope({
        agentConfig: {
          agencyConfig: {
            boundDeviceId: 'dev-2',
            executionTarget: 'device',
            heterogeneousProvider: { type: 'codex' },
          },
        },
        agentId: 'agt-codex',
        codexAppServer: true,
      });
      const execMode = resolveRuntimeSteerScope({
        agentConfig: {
          agencyConfig: {
            boundDeviceId: 'dev-1',
            executionTarget: 'device',
            heterogeneousProvider: { type: 'codex' },
          },
        },
        agentId: 'agt-codex',
        codexAppServer: false,
      });

      expect(buildRuntimeSteerCacheKey(scope!)).not.toBe(buildRuntimeSteerCacheKey(otherDevice!));
      expect(buildRuntimeSteerCacheKey(scope!)).not.toBe(buildRuntimeSteerCacheKey(execMode!));
      expect(readRememberedRuntimeSteerCapability(otherDevice)).toBeUndefined();
      expect(readRememberedRuntimeSteerCapability(execMode)).toBeUndefined();
    });

    it('falls back to persisted topic heteroLiveSteer only when device, authMode, and codexAppServer all match', () => {
      const scope = resolveRuntimeSteerScope({
        agentConfig: {
          agencyConfig: {
            boundDeviceId: 'dev-1',
            executionTarget: 'device',
            heterogeneousProvider: { type: 'codex' },
          },
        },
        agentId: 'agt-codex',
        codexAppServer: true,
      });

      expect(
        readRememberedRuntimeSteerCapability(scope, {
          codexAppServer: true,
          deviceId: 'dev-1',
          liveSteer: true,
        }),
      ).toBe(true);
      expect(
        readRememberedRuntimeSteerCapability(scope, {
          codexAppServer: true,
          deviceId: 'dev-1',
          liveSteer: false,
        }),
      ).toBe(false);
      // Different device -> ignored.
      expect(
        readRememberedRuntimeSteerCapability(scope, {
          codexAppServer: true,
          deviceId: 'dev-2',
          liveSteer: true,
        }),
      ).toBeUndefined();
      // Stale exec-mode report after enabling Codex App Server -> ignored.
      expect(
        readRememberedRuntimeSteerCapability(scope, {
          codexAppServer: false,
          deviceId: 'dev-1',
          liveSteer: false,
        }),
      ).toBeUndefined();
      // Different authMode -> ignored.
      expect(
        readRememberedRuntimeSteerCapability(scope, {
          authMode: 'api',
          codexAppServer: true,
          deviceId: 'dev-1',
          liveSteer: false,
        }),
      ).toBeUndefined();
    });
  });
});
