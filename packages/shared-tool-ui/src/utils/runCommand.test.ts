import { describe, expect, it } from 'vitest';

import { getRunCommandDisplayCommand, getRunCommandStdout, isCommandFinished } from './runCommand';

describe('getRunCommandDisplayCommand', () => {
  it('keeps plain commands unchanged', () => {
    expect(getRunCommandDisplayCommand('git status --short')).toBe('git status --short');
  });

  it('unwraps zsh login shell commands', () => {
    expect(getRunCommandDisplayCommand("/bin/zsh -lc 'git diff --stat'")).toBe('git diff --stat');
  });

  it('unwraps double-quoted bash commands', () => {
    expect(getRunCommandDisplayCommand('/bin/bash -lc "git commit -m \\"fix\\""')).toBe(
      'git commit -m "fix"',
    );
  });

  it('unwraps env shell commands', () => {
    expect(getRunCommandDisplayCommand("/usr/bin/env zsh -lc 'bun run type-check'")).toBe(
      'bun run type-check',
    );
  });

  it('supports sh -c wrappers', () => {
    expect(getRunCommandDisplayCommand("sh -c 'printf ok'")).toBe('printf ok');
  });
});

describe('getRunCommandStdout', () => {
  it('reads stdout from rows that no longer store output', () => {
    expect(getRunCommandStdout({ stdout: 'hello\n' }, 'Command completed successfully.')).toBe(
      'hello\n',
    );
  });

  it('prefers stdout on legacy rows that stored both copies', () => {
    expect(
      getRunCommandStdout({ output: 'out\nerr\n', stderr: 'err\n', stdout: 'out\n' }, 'body'),
    ).toBe('out\n');
  });

  it('falls back to output on legacy rows without stdout', () => {
    expect(getRunCommandStdout({ output: 'only output' }, 'body')).toBe('only output');
  });

  it('keeps the exit-code diagnostics of a stderr-only failure', () => {
    // Sandbox backends report `output` as stdout, so both are empty here.
    // The stderr has its own block, whatever its trailing newline, so it goes.
    const body = 'Command failed with exit code 2\nStderr:\nboom';
    const header = 'Command failed with exit code 2';
    expect(getRunCommandStdout({ output: '', stderr: 'boom\n', stdout: '' }, body)).toBe(header);
    // New local rows drop the derived `output`, so the body is the fallback.
    expect(getRunCommandStdout({ stderr: 'boom\n', stdout: '' }, body)).toBe(header);
    // Legacy local rows stored `output = stdout + stderr`, i.e. just the stderr.
    expect(getRunCommandStdout({ output: 'boom\n', stderr: 'boom\n', stdout: '' }, body)).toBe(
      header,
    );
  });

  it('shows a failure once when the body is nothing but the stderr', () => {
    expect(getRunCommandStdout({ stderr: 'boom\n', stdout: '' }, 'boom')).toBe('');
    expect(getRunCommandStdout({ output: 'boom', stderr: 'boom\n' }, 'boom')).toBe('');
  });

  it('keeps a legacy output that differs from the empty stdout', () => {
    expect(
      getRunCommandStdout({ output: 'notice\nboom\n', stderr: 'boom\n', stdout: '' }, 'body'),
    ).toBe('notice\nboom\n');
  });

  it('drops pointers at empty saved logs from the body fallback', () => {
    const body = [
      'Command completed successfully.',
      'Full stdout saved to: /tmp/sh-1/stdout.log (0 bytes)',
      'Full stderr saved to: /tmp/sh-1/stderr.log (0 bytes)',
    ].join('\n\n');
    expect(getRunCommandStdout({ stderr: '', stdout: '' }, body)).toBe(
      'Command completed successfully.',
    );
  });

  it('keeps non-empty saved logs but not the stderr the card already shows', () => {
    const stderr = '× The term host did not start.\n';
    const body = [
      'Command failed with exit code 1',
      'Full stdout saved to: /tmp/sh-1/stdout.log (0 bytes)',
      'Full stderr saved to: /tmp/sh-1/stderr.log (83 bytes)',
      `Stderr:\n${stderr}`,
    ].join('\n\n');
    expect(getRunCommandStdout({ stderr, stdout: '' }, body)).toBe(
      'Command failed with exit code 1\n\nFull stderr saved to: /tmp/sh-1/stderr.log (83 bytes)',
    );
  });

  it('falls back to the message body when state has no output at all', () => {
    expect(getRunCommandStdout({ stdout: '' }, 'Command failed with exit code 1')).toBe(
      'Command failed with exit code 1',
    );
    expect(getRunCommandStdout(undefined, 'body')).toBe('body');
    expect(getRunCommandStdout(undefined)).toBe('');
  });
});

describe('isCommandFinished', () => {
  it('is false while a command runs, in the background, or without a state', () => {
    expect(isCommandFinished({ running: true })).toBe(false);
    expect(isCommandFinished({ isBackground: true })).toBe(false);
    expect(isCommandFinished(undefined)).toBe(false);
    expect(isCommandFinished({})).toBe(true);
  });
});
