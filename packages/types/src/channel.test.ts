import { describe, expect, it } from 'vitest';

import {
  EXTERNAL_AGENT_CONFIGS,
  LocalExecutionHeterogeneousAgentTypeSchema,
} from './agent/heterogeneousAgent';
import { isChannelRuntime, isExternalChannelRuntime } from './channel';
import { channelMessageConnector } from './channelMessageCard';

describe('isChannelRuntime', () => {
  it('accepts LobeHub native execution', () => {
    expect(isChannelRuntime('native')).toBe(true);
  });

  it('accepts every runtime that executes on its user machine', () => {
    for (const type of LocalExecutionHeterogeneousAgentTypeSchema.options)
      expect(isChannelRuntime(type)).toBe(true);
    expect(isChannelRuntime('kimi-code')).toBe(true);
    expect(isChannelRuntime('deepseek-harness')).toBe(true);
  });

  it('accepts every remote-task runtime', () => {
    for (const { type } of EXTERNAL_AGENT_CONFIGS) {
      expect(isChannelRuntime(type)).toBe(true);
      expect(isExternalChannelRuntime(type)).toBe(true);
    }
  });

  it('marks only remote-task runtimes as remote', () => {
    expect(isExternalChannelRuntime('native')).toBe(false);
    for (const type of LocalExecutionHeterogeneousAgentTypeSchema.options)
      expect(isExternalChannelRuntime(type)).toBe(false);
  });

  it('rejects unknown runtimes', () => {
    expect(isChannelRuntime('unknown-cli')).toBe(false);
  });
});

describe('channelMessageConnector', () => {
  it('reads a catalog request without a url', () => {
    expect(
      channelMessageConnector({
        connector: { agentId: 'agt', identifier: 'github', name: 'GitHub', source: 'lobehub' },
      }),
    ).toEqual({
      agentId: 'agt',
      auth: null,
      identifier: 'github',
      name: 'GitHub',
      reason: null,
      source: 'lobehub',
      url: null,
    });
  });

  it('needs a url for a custom server and defaults its auth to none', () => {
    const connector = { agentId: 'agt', identifier: 'acme', source: 'custom' };
    expect(channelMessageConnector({ connector })).toBeUndefined();
    expect(
      channelMessageConnector({ connector: { ...connector, url: 'https://mcp.acme.dev' } }),
    ).toMatchObject({ auth: 'none', name: 'acme', url: 'https://mcp.acme.dev' });
  });

  it('ignores anything else', () => {
    expect(channelMessageConnector({})).toBeUndefined();
    expect(
      channelMessageConnector({ connector: { agentId: 'agt', identifier: 'x', source: 'other' } }),
    ).toBeUndefined();
  });
});
