import { AgentEmailIdentifier } from '@lobechat/builtin-tool-agent-email';
import { alwaysOnToolIds } from '@lobechat/builtin-tools';
import { describe, expect, it } from 'vitest';

import { resolveToolRules } from './resolveToolRules';
import type { ToolRuleRequest } from './types';

const request = (overrides: Partial<ToolRuleRequest> = {}): ToolRuleRequest => ({
  agent: { chatConfig: {}, plugins: ['my-plugin'] },
  executionTarget: 'sandbox',
  localExecutionReady: false,
  model: { canUseFC: true },
  ...overrides,
});

describe('resolveToolRules — agent-account gating', () => {
  it('never treats the account tool as an always-on slot', () => {
    expect(alwaysOnToolIds).not.toContain(AgentEmailIdentifier);
  });

  it('leaves the tool out of the candidate pool and disabled when the agent owns nothing', () => {
    const resolved = resolveToolRules(request());

    expect(resolved.rules[AgentEmailIdentifier]).toBe(false);
    expect(resolved.defaultToolIds).not.toContain(AgentEmailIdentifier);
  });

  it('enables and pools the tool once the agent owns an account', () => {
    const resolved = resolveToolRules(request({ hasMailAccount: true }));

    expect(resolved.rules[AgentEmailIdentifier]).toBe(true);
    expect(resolved.defaultToolIds).toContain(AgentEmailIdentifier);
  });

  it('keeps the account tool out of custom mode unless explicitly pinned', () => {
    const customMode = resolveToolRules(
      request({
        agent: { chatConfig: { toolMode: 'custom' }, plugins: [] },
        hasMailAccount: true,
      }),
    );

    expect(customMode.defaultToolIds).not.toContain(AgentEmailIdentifier);
  });
});
