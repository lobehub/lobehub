import { describe, expect, it } from 'vitest';

import { formatCommandResult } from './formatCommandResult';

describe('formatCommandResult', () => {
  it('should format successful command without output', () => {
    const result = formatCommandResult({ exitCode: 0, success: true });
    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      (no output)"
    `);
  });

  it('should mark empty output when the command crashed with stderr discarded', () => {
    const result = formatCommandResult({ exitCode: 0, stderr: '', stdout: '', success: true });
    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      (no output)"
    `);
  });

  it('should mark empty output on a failed command too', () => {
    const result = formatCommandResult({ exitCode: 1, success: true });
    expect(result).toMatchInlineSnapshot(`
      "Command failed with exit code 1

      (no output)"
    `);
  });

  it('should format still-running command', () => {
    const result = formatCommandResult({
      shellId: 'shell-123',
      success: true,
    });
    expect(result).toMatchInlineSnapshot(`
      "Command is still running after the wait window.
      shell_id: shell-123"
    `);
  });

  it('should format still-running command with output file path', () => {
    const result = formatCommandResult({
      outputFiles: {
        stdout: { path: '/tmp/lobehub-shell/stdout.log', size: 1536, truncated: false },
      },
      shellId: 'shell-123',
      success: true,
    });
    expect(result).toMatchInlineSnapshot(`
      "Command is still running after the wait window.
      shell_id: shell-123

      Full stdout saved to: /tmp/lobehub-shell/stdout.log (1.5KB)"
    `);
  });

  it('should format successful command with output', () => {
    const result = formatCommandResult({
      exitCode: 0,
      stdout: 'Hello World',
      success: true,
    });
    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      Stdout:
      Hello World"
    `);
  });

  it('should format command output when it contains saved file metadata', () => {
    const result = formatCommandResult({
      exitCode: 0,
      stdout:
        'first lines\n... [omitted 12000 bytes; full output saved to: /tmp/lobehub-shell/output.log]\nlast lines',
      success: true,
    });

    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      Stdout:
      first lines
      ... [omitted 12000 bytes; full output saved to: /tmp/lobehub-shell/output.log]
      last lines"
    `);
  });

  it('should format command output file metadata without large-output wording when not truncated', () => {
    const result = formatCommandResult({
      exitCode: 0,
      stdout: 'small output',
      outputFiles: {
        stdout: { path: '/tmp/lobehub-shell/stdout.log', size: 1536, truncated: false },
      },
      success: true,
    });

    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      Full stdout saved to: /tmp/lobehub-shell/stdout.log (1.5KB)

      Stdout:
      small output"
    `);
  });

  it('should format truncated command output file metadata', () => {
    const result = formatCommandResult({
      exitCode: 0,
      stdout: 'preview output',
      outputFiles: {
        stdout: { path: '/tmp/lobehub-shell/stdout.log', size: 1536, truncated: true },
      },
      success: true,
    });

    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      Stdout too large (1.5KB). Full stdout saved to: /tmp/lobehub-shell/stdout.log

      Stdout:
      preview output"
    `);
  });

  it('should treat shell id with exitCode 0 as completed', () => {
    const result = formatCommandResult({
      exitCode: 0,
      shellId: 'shell-123',
      success: true,
    });
    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      (no output)"
    `);
  });

  it('should treat a non-zero exit code as failure even when envelope success is true', () => {
    const result = formatCommandResult({
      exitCode: 137,
      stdout: 'partial output',
      success: true,
    });
    expect(result).toMatchInlineSnapshot(`
      "Command failed with exit code 137

      Stdout:
      partial output"
    `);
  });

  it('should format failed command', () => {
    const result = formatCommandResult({
      error: 'Permission denied',
      success: false,
    });
    expect(result).toMatchInlineSnapshot(`"Command failed: Permission denied"`);
  });

  it('should format command with all fields', () => {
    const result = formatCommandResult({
      error: 'Command error',
      exitCode: 1,
      stdout: 'Some output',
      success: false,
    });
    expect(result).toMatchInlineSnapshot(`
      "Command failed with exit code 1: Command error

      Stdout:
      Some output"
    `);
  });
  // `exitCode === undefined` used to be read as "still running"; a signal-killed
  // command exits without one, so `runCommand` described a killed command as
  // still going.
  it('should name the signal rather than claim the command is still running', () => {
    const result = formatCommandResult({
      exitCode: undefined,
      running: false,
      shellId: 'sh-12',
      signal: 'SIGKILL',
      stdout: 'partial work\n',
      success: true,
    });

    expect(result).toMatchInlineSnapshot(`
      "Command was terminated by SIGKILL

      Stdout:
      partial work
      "
    `);
    expect(result).not.toContain('still running');
  });

  it('should trust a reported liveness over the exit code', () => {
    const result = formatCommandResult({
      exitCode: undefined,
      running: true,
      shellId: 'sh-13',
      success: true,
    });

    expect(result).toContain('Command is still running after the wait window.');
    expect(result).not.toContain('(no output)');
  });

  // A 0-byte log is nothing to read; pointing at it only buries the result.
  it('should hide empty saved logs and keep the non-empty one', () => {
    const result = formatCommandResult({
      exitCode: 1,
      outputFiles: {
        stderr: { path: '/tmp/lobehub-shell/sh-1/stderr.log', size: 83, truncated: false },
        stdout: { path: '/tmp/lobehub-shell/sh-1/stdout.log', size: 0, truncated: false },
      },
      stderr: 'x The term host did not start.',
      success: true,
    });

    expect(result).toMatchInlineSnapshot(`
      "Command failed with exit code 1

      Full stderr saved to: /tmp/lobehub-shell/sh-1/stderr.log (83 bytes)

      Stderr:
      x The term host did not start."
    `);
    expect(result).not.toContain('0 bytes');
  });

  it('should say no output when both saved logs are empty', () => {
    const result = formatCommandResult({
      exitCode: 0,
      outputFiles: {
        stderr: { path: '/tmp/lobehub-shell/sh-2/stderr.log', size: 0, truncated: false },
        stdout: { path: '/tmp/lobehub-shell/sh-2/stdout.log', size: 0, truncated: false },
      },
      success: true,
    });

    expect(result).toMatchInlineSnapshot(`
      "Command completed successfully.

      (no output)"
    `);
  });

  it('should keep a log whose size is unknown', () => {
    const result = formatCommandResult({
      exitCode: 0,
      outputFiles: { stdout: { path: '/tmp/lobehub-shell/sh-3/stdout.log' } },
      success: true,
    });

    expect(result).toContain('Full stdout saved to: /tmp/lobehub-shell/sh-3/stdout.log');
    expect(result).not.toContain('(no output)');
  });

  it('should flag a quiet command as possibly waiting for input, with its cursor', () => {
    const result = formatCommandResult({
      cursor: '18:0',
      idle: true,
      running: true,
      shellId: 'sh-7',
      stdout: 'Continue? [y/N]',
      success: true,
    });

    expect(result).toContain('Command is still running but has printed nothing for a while.');
    expect(result).toContain('It may be waiting for input');
    expect(result).toContain('cursor: 18:0');
    expect(result).toContain('Stdout:\nContinue? [y/N]');
  });

  it('should keep the bare header for a backend without a cursor', () => {
    const result = formatCommandResult({ running: true, shellId: 'sh-1', success: true });

    expect(result).toBe('Command is still running after the wait window.\nshell_id: sh-1');
  });
});
