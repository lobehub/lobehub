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

describe('Codex and the cloud sandbox', () => {
  it('is offered to Codex, as it is to Claude Code', () => {
    expect(isHeterogeneousSandboxExecutionAvailable('codex')).toBe(true);
    expect(isHeterogeneousSandboxExecutionAvailable('claude-code')).toBe(true);
  });

  it.each([
    ['stored as the sandbox', codex({ executionTarget: 'sandbox' })],
    ['never chosen', codex()],
  ])('runs there on the web when the target is %s', (_, config) => {
    expect(resolveExecutionTarget(config, web)).toBe('sandbox');
    expect(resolveExecutionPlan({ ...web, agencyConfig: config })).toMatchObject({
      kind: 'sandbox',
    });
  });

  it('keeps running on its bound device', () => {
    const config = codex({ boundDeviceId: 'dev-1', executionTarget: 'device' });
    expect(resolveExecutionPlan({ ...web, agencyConfig: config })).toMatchObject({
      deviceId: 'dev-1',
      kind: 'device',
    });
  });

  // The server rules the sandbox out for such a sender (`resolveHeteroRouting`).
  it('goes nowhere when the sender may use neither the device nor the sandbox', () => {
    const config = codex({ boundDeviceId: 'dev-1', executionTarget: 'device' });
    expect(
      resolveExecutionPlan({
        ...web,
        agencyConfig: config,
        canUseDevice: false,
        sandboxExecutionAvailable: false,
      }),
    ).toMatchObject({ kind: 'none' });
  });
});
