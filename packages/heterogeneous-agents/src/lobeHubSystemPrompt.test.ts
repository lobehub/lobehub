import { describe, expect, it } from 'vitest';

import {
  buildHeterogeneousSystemPrompt,
  computerUsePrompt,
  lobeHubIdentityPrompt,
<<<<<<< HEAD
  persistentTerminalPrompt,
=======
>>>>>>> origin/main
  remoteViewerFilePrompt,
  shareVisitorContextPrompt,
} from './lobeHubSystemPrompt';

describe('buildHeterogeneousSystemPrompt', () => {
  it("tells an ordinary run where it runs and how to show files, then the agent's core instruction", () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', { systemRole: '  Answer in Chinese.\n' }),
    ).toBe(
<<<<<<< HEAD
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${persistentTerminalPrompt}\n\nAnswer in Chinese.`,
=======
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\nAnswer in Chinese.`,
>>>>>>> origin/main
    );
  });

  it('keeps the identity line and file rule for an agent without a core instruction', () => {
<<<<<<< HEAD
    const base = `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${persistentTerminalPrompt}`;
=======
    const base = `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}`;
>>>>>>> origin/main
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

<<<<<<< HEAD
  it('tells every run to drive interactive and long-running programs through lh term', () => {
    expect(buildHeterogeneousSystemPrompt('claude-code')).toContain(persistentTerminalPrompt);
    for (const command of [
      'lh term new',
      'lh term read',
      'lh term send',
      'lh term wait',
      'lh term attach',
      'lh term kill',
    ]) {
      expect(persistentTerminalPrompt).toContain(command);
    }
    // A person takes over from their phone or laptop, not this machine's keyboard.
    expect(persistentTerminalPrompt).toContain('lh device exec -t');
    // Secrets go into the session, never through the chat.
    expect(persistentTerminalPrompt).toContain('never ask them to paste a secret into the chat');
  });

=======
>>>>>>> origin/main
  it('sends nothing to an agent that runs on its own system prompt alone', () => {
    expect(buildHeterogeneousSystemPrompt('codex', { systemRole: 'Answer.' })).toBeUndefined();
  });
});

describe('shareVisitorContextPrompt', () => {
  it('says the writer is a visitor, not the owner, and how to deliver files', () => {
    expect(shareVisitorContextPrompt).toContain('not the owner of this machine');
    expect(shareVisitorContextPrompt).toContain('lh work create --file <path>');
  });
});
