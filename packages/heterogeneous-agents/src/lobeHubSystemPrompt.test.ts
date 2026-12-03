import { describe, expect, it } from 'vitest';

import {
  buildHeterogeneousSystemPrompt,
  lobeHubIdentityPrompt,
  shareVisitorWorkPrompt,
} from './lobeHubSystemPrompt';

describe('buildHeterogeneousSystemPrompt', () => {
  it("tells an ordinary run only where it runs, then the agent's core instruction", () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', { systemRole: '  Answer in Chinese.\n' }),
    ).toBe(`${lobeHubIdentityPrompt}\n\nAnswer in Chinese.`);
  });

  it('adds the Work rule for a share visitor, before the core instruction', () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', {
        shareVisitor: true,
        systemRole: 'Answer in Chinese.',
      }),
    ).toBe(`${lobeHubIdentityPrompt}\n\n${shareVisitorWorkPrompt}\n\nAnswer in Chinese.`);
  });

  it('keeps the identity line for an agent without a core instruction', () => {
    expect(buildHeterogeneousSystemPrompt('claude-code')).toBe(lobeHubIdentityPrompt);
    expect(buildHeterogeneousSystemPrompt('claude-code', { systemRole: '   ' })).toBe(
      lobeHubIdentityPrompt,
    );
  });

  it('sends nothing to an agent that runs on its own system prompt alone', () => {
    expect(
      buildHeterogeneousSystemPrompt('cursor', { shareVisitor: true, systemRole: 'Answer.' }),
    ).toBeUndefined();
  });
});
