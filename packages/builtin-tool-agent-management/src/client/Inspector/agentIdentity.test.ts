import { describe, expect, it } from 'vitest';

import { resolveAgentIdentity } from './agentIdentity';

describe('resolveAgentIdentity', () => {
  it('calls an agent by its name, as the sidebar does, not by its role', () => {
    expect(resolveAgentIdentity(undefined, { name: '苏芒', title: 'AI Researcher' })?.label).toBe(
      '苏芒',
    );
  });

  it('prefers what the call returned, and falls back to the role', () => {
    const stored = { title: 'AI Researcher' };
    expect(resolveAgentIdentity({ name: 'Ada', title: 'Reviewer' }, stored)?.label).toBe('Ada');
    expect(resolveAgentIdentity({}, stored)?.label).toBe('AI Researcher');
    expect(resolveAgentIdentity(null, {})).toBeUndefined();
  });
});
