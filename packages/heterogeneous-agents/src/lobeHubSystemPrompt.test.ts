import { describe, expect, it } from 'vitest';

import {
  buildHeterogeneousSystemPrompt,
  computerUsePrompt,
  lobeHubIdentityPrompt,
  remoteViewerFilePrompt,
  shareVisitorWorkPrompt,
} from './lobeHubSystemPrompt';

describe('buildHeterogeneousSystemPrompt', () => {
  it("tells an ordinary run where it runs and how to show files, then the agent's core instruction", () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', { systemRole: '  Answer in Chinese.\n' }),
    ).toBe(
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\nAnswer in Chinese.`,
    );
  });

  it('adds the Work rule for a share visitor, before the core instruction', () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', {
        shareVisitor: true,
        systemRole: 'Answer in Chinese.',
      }),
    ).toBe(
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${shareVisitorWorkPrompt}\n\nAnswer in Chinese.`,
    );
  });

  it('keeps the identity line and file rule for an agent without a core instruction', () => {
    const base = `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}`;
    expect(buildHeterogeneousSystemPrompt('claude-code')).toBe(base);
    expect(buildHeterogeneousSystemPrompt('claude-code', { systemRole: '   ' })).toBe(base);
  });

  it('tells every run to upload files instead of pasting local paths', () => {
    expect(remoteViewerFilePrompt).toContain('lh file upload <path> --json');
    expect(remoteViewerFilePrompt).toContain('![short description](url)');
  });

  it('tells every run that computer use is a CLI in its shell, not missing MCP tools', () => {
    expect(buildHeterogeneousSystemPrompt('claude-code')).toContain(computerUsePrompt);
    // Claude Code's own instructions tie computer use to these tools; without them it
    // concluded it could not use the computer although `auv` was on the machine.
    expect(computerUsePrompt).toContain('mcp__computer-use__*');
    expect(computerUsePrompt).toContain('LOBEHUB_COMPUTER_USE');
    // The implementation's name means nothing to the user; the prompt neither uses it as
    // the feature's name nor lets the agent repeat it.
    expect(computerUsePrompt).not.toMatch(/\bAUV\b/);
    expect(computerUsePrompt).toContain('never name the executable');
    expect(computerUsePrompt).toContain('invoke --help');
    // Captures are files; the agent must open the image rather than guess from metadata.
    expect(computerUsePrompt).toContain('open that file');
  });

  it('sends nothing to an agent that runs on its own system prompt alone', () => {
    expect(
      buildHeterogeneousSystemPrompt('codex', { shareVisitor: true, systemRole: 'Answer.' }),
    ).toBeUndefined();
  });
});
