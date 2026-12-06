import { describe, expect, it } from 'vitest';

import {
  buildHeterogeneousSystemPrompt,
  lobeHubIdentityPrompt,
  remoteViewerFilePrompt,
  shareVisitorWorkPrompt,
} from './lobeHubSystemPrompt';

describe('buildHeterogeneousSystemPrompt', () => {
  it("tells an ordinary run where it runs and how to show files, then the agent's core instruction", () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', { systemRole: '  Answer in Chinese.\n' }),
    ).toBe(`${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\nAnswer in Chinese.`);
  });

  it('adds the Work rule for a share visitor, before the core instruction', () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', {
        shareVisitor: true,
        systemRole: 'Answer in Chinese.',
      }),
    ).toBe(
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${shareVisitorWorkPrompt}\n\nAnswer in Chinese.`,
    );
  });

  it('keeps the identity line and file rule for an agent without a core instruction', () => {
    const base = `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}`;
    expect(buildHeterogeneousSystemPrompt('claude-code')).toBe(base);
    expect(buildHeterogeneousSystemPrompt('claude-code', { systemRole: '   ' })).toBe(base);
  });

  it('tells every run to upload files instead of pasting local paths', () => {
    expect(remoteViewerFilePrompt).toContain('lh file upload <path> --json');
    expect(remoteViewerFilePrompt).toContain('![short description](url)');
  });

  it('sends nothing to an agent that runs on its own system prompt alone', () => {
    expect(
      buildHeterogeneousSystemPrompt('codex', { shareVisitor: true, systemRole: 'Answer.' }),
    ).toBeUndefined();
  });
});
