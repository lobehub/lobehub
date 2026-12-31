import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseOutputCursor, ShellProcessManager } from '../process-manager';
import { runCommand } from '../runner';

// Real `sh` commands: idle and `wait_for` are about timing of real output.
describe.skipIf(process.platform === 'win32')('runCommand / getCommandOutput waiting', () => {
  let processManager: ShellProcessManager;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobehub-shell-wait-'));
    processManager = new ShellProcessManager(tmpDir);
  });

  afterEach(() => {
    processManager.cleanupAll();
    fs.rmSync(tmpDir, { force: true, recursive: true });
  });

  it('returns early, marked idle, when a running command goes quiet', async () => {
    const startedAt = Date.now();
    const result = await runCommand(
      // Stands in for a prompt nobody answers: prints, then waits forever.
      { command: 'echo "Continue? [y/N]"; sleep 30', idle_timeout: 500, timeout: 20_000 },
      { processManager },
    );

    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(result.running).toBe(true);
    expect(result.idle).toBe(true);
    expect(result.output).toContain('Continue? [y/N]');
    expect(result.shell_id).toBeTruthy();
  });

  it('does not mark a command idle while it keeps printing', async () => {
    const result = await runCommand(
      {
        command: 'for i in 1 2 3 4 5 6; do echo tick $i; sleep 0.2; done',
        idle_timeout: 800,
        timeout: 20_000,
      },
      { processManager },
    );

    expect(result.running).toBe(false);
    expect(result.idle).toBeUndefined();
    expect(result.exit_code).toBe(0);
  });

  it('returns only output written after the cursor', async () => {
    const first = await runCommand(
      { command: 'echo first; sleep 1; echo second; sleep 30', idle_timeout: 0, timeout: 300 },
      { processManager },
    );
    expect(first.running).toBe(true);
    expect(first.output).toContain('first');
    expect(parseOutputCursor(first.cursor)).toEqual({ stderr: 0, stdout: 6 });

    const next = await processManager.getOutput({
      shell_id: first.shell_id!,
      since: first.cursor,
      timeout: 10_000,
      wait_for: 'second',
    });

    expect(next.matched).toBe(true);
    expect(next.output).toContain('second');
    expect(next.output).not.toContain('first');
    expect(parseOutputCursor(next.cursor)?.stdout).toBe(13);
  });

  it('wait_for ignores output the caller already read', async () => {
    const first = await runCommand(
      { command: 'echo ready; sleep 30', idle_timeout: 0, timeout: 300 },
      { processManager },
    );
    expect(first.output).toContain('ready');

    const startedAt = Date.now();
    const next = await processManager.getOutput({
      shell_id: first.shell_id!,
      since: first.cursor,
      timeout: 1_500,
      wait_for: 'ready',
    });

    // The only "ready" is before the cursor, so the wait runs to its timeout.
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(800);
    expect(next.matched).toBeUndefined();
    expect(next.output).toBe('');
  });

  it('reads the whole output when the cursor is not from this file', async () => {
    const result = await runCommand({ command: 'echo hello' }, { processManager });
    const again = await processManager.getOutput({
      shell_id: result.shell_id!,
      since: '999999:0',
    });

    expect(again.output).toContain('hello');
  });
});
