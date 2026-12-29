import { describe, expect, it } from 'vitest';

import {
  buildBrainExecPrompt,
  buildDeviceLoadPrompt,
  buildHeterogeneousSystemPrompt,
  computerUsePrompt,
  credentialRequestPrompt,
  lobeHubIdentityPrompt,
  persistentTerminalPrompt,
  remoteViewerFilePrompt,
  shareVisitorContextPrompt,
} from './lobeHubSystemPrompt';

describe('buildHeterogeneousSystemPrompt', () => {
  it("tells an ordinary run where it runs and how to show files, then the agent's core instruction", () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', { systemRole: '  Answer in Chinese.\n' }),
    ).toBe(
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${persistentTerminalPrompt}\n\nAnswer in Chinese.`,
    );
  });

  it('keeps the identity line and file rule for an agent without a core instruction', () => {
    const base = `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${persistentTerminalPrompt}`;
    expect(buildHeterogeneousSystemPrompt('claude-code')).toBe(base);
    expect(buildHeterogeneousSystemPrompt('claude-code', { systemRole: '   ' })).toBe(base);
  });

  it('tells a run that may ask for keys to post a card, not to ask for the secret', () => {
    const prompt = buildHeterogeneousSystemPrompt('claude-code', {
      credentialRequests: true,
      systemRole: 'Answer in Chinese.',
    });
    expect(prompt).toBe(
      `${lobeHubIdentityPrompt}\n\n${remoteViewerFilePrompt}\n\n${computerUsePrompt}\n\n${persistentTerminalPrompt}\n\n${credentialRequestPrompt}\n\nAnswer in Chinese.`,
    );
    expect(credentialRequestPrompt).toContain('lh vault request');
    expect(credentialRequestPrompt).toContain('never ask the person to paste it');
    // The run that asks never gets the key: its environment is fixed when it starts.
    expect(credentialRequestPrompt).toContain('This run cannot read it');
    expect(credentialRequestPrompt).toContain('next run in this conversation');
  });

  it('leaves the credential rule out of a run that cannot ask, or has no shell', () => {
    expect(buildHeterogeneousSystemPrompt('claude-code')).not.toContain(credentialRequestPrompt);
    expect(
      buildHeterogeneousSystemPrompt('claude-code', {
        builtinTools: 'none',
        credentialRequests: true,
      }),
    ).not.toContain(credentialRequestPrompt);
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
    // Secrets go into the session, never through the chat; in a Channel, prefer a one-time secret card.
    expect(persistentTerminalPrompt).toContain('never ask them to paste a secret into the chat');
    expect(persistentTerminalPrompt).toContain('lh device secret ask');
    expect(persistentTerminalPrompt).toContain('lh device secret type <handle>');
  });

  it('sends nothing to an agent that runs on its own system prompt alone', () => {
    expect(buildHeterogeneousSystemPrompt('codex', { systemRole: 'Answer.' })).toBeUndefined();
  });

  it('keeps only the identity and the role when the built-in tools are off', () => {
    expect(
      buildHeterogeneousSystemPrompt('claude-code', { builtinTools: 'none', systemRole: 'Role' }),
    ).toBe(`${lobeHubIdentityPrompt}\n\nRole`);
  });

  it('puts the speaking style after the role', () => {
    const options = { builtinTools: 'none', speakingStyle: 'Style', systemRole: 'Role' } as const;
    expect(buildHeterogeneousSystemPrompt('claude-code', options)).toBe(
      `${lobeHubIdentityPrompt}\n\nRole\n\nStyle`,
    );
    expect(buildHeterogeneousSystemPrompt('codex', options)).toBeUndefined();
  });
});

describe('shareVisitorContextPrompt', () => {
  it('says the writer is a visitor, not the owner, and how to deliver files', () => {
    expect(shareVisitorContextPrompt).toContain('not the owner of this machine');
    expect(shareVisitorContextPrompt).toContain('lh work create --file <path>');
  });
});

describe('a run whose commands execute on another machine', () => {
  const target = {
    deviceName: 'Mac Studio',
    handDeviceId: 'studio',
    handWorkingDirectory: '/Users/me/app',
    mode: 'local-system' as const,
  };

  it('names both machines, why the work moved, and forbids falling back', () => {
    const prompt = buildBrainExecPrompt(target, { deviceName: 'M4 Pro' });
    expect(prompt).toContain('run on "M4 Pro"');
    expect(prompt).toContain('overloaded');
    expect(prompt).toContain('device "Mac Studio", working directory `/Users/me/app`');
    expect(prompt).toContain('create your own git worktree there');
    expect(prompt).toContain('do not fall back to "M4 Pro"');
    expect(prompt).toContain('`lh device exec -- <command>`');
    // It is the user's own computer, not a cloud directory with nothing in it.
    expect(prompt).not.toContain('isolated cloud');
  });

  it('keeps the cloud Brain wording when no host is given', () => {
    expect(buildBrainExecPrompt(target)).toContain('isolated cloud scratch directory (Brain)');
  });

  it('reads without device names', () => {
    const prompt = buildBrainExecPrompt({ mode: 'local-system' }, {});
    expect(prompt).not.toContain('undefined');
  });

  it('states load in numbers and leaves out what is not known', () => {
    expect(
      buildDeviceLoadPrompt({ cap: 8, deviceName: 'M4 Pro', loadPercent: 230, runs: 9 }),
    ).toContain(
      'This machine ("M4 Pro") is busy: 9 other agent runs (it is meant to carry 8), load average at 230% of its cores.',
    );
    expect(buildDeviceLoadPrompt({ cap: null, loadPercent: null, runs: 1 })).toContain(
      'This machine is busy: 1 other agent run.',
    );
  });
});
