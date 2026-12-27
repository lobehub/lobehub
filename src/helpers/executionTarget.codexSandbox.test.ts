import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  isHeterogeneousSandboxExecutionAvailable,
  resolveExecutionPlan,
  resolveExecutionTarget,
} from './executionTarget';

const codex = (over: Partial<LobeAgentAgencyConfig> = {}): LobeAgentAgencyConfig => ({
  heterogeneousProvider: { command: 'codex', type: 'codex' },
  ...over,
});
const web = { clientExecutionAvailable: false, isHetero: true };

// The sandbox image has no `codex` binary or login, so every run sent there failed.
describe('Codex and the cloud sandbox', () => {
  it('is not offered to Codex, and still is to Claude Code', () => {
    expect(isHeterogeneousSandboxExecutionAvailable('codex')).toBe(false);
    expect(isHeterogeneousSandboxExecutionAvailable('claude-code')).toBe(true);
  });

  it.each([
    ['stored as the sandbox', codex({ executionTarget: 'sandbox' })],
    ['never chosen', codex()],
  ])('asks for a device when the target is %s', (_, config) => {
    expect(resolveExecutionTarget(config, web)).toBe('none');
    expect(resolveExecutionPlan({ ...web, agencyConfig: config })).toEqual({
      kind: 'none',
      target: 'none',
    });
  });

  it('keeps running on its bound device', () => {
    const config = codex({ boundDeviceId: 'dev-1', executionTarget: 'device' });
    expect(resolveExecutionPlan({ ...web, agencyConfig: config })).toMatchObject({
      deviceId: 'dev-1',
      kind: 'device',
    });
  });

  it('does not fall back to the sandbox when the sender may not use the device', () => {
    const config = codex({ boundDeviceId: 'dev-1', executionTarget: 'device' });
    expect(
      resolveExecutionPlan({ ...web, agencyConfig: config, canUseDevice: false }),
    ).toMatchObject({ kind: 'none' });
  });
});
