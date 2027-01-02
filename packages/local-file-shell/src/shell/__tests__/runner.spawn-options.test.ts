import type * as ChildProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ShellProcessManager } from '../process-manager';
import { runCommand } from '../runner';

const spawnSpy = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  spawnSpy.mockImplementation(actual.spawn);
  return { ...actual, spawn: spawnSpy };
});

describe('runCommand spawn options', () => {
  let processManager: ShellProcessManager;
  let tmpDir: string;

  beforeEach(() => {
    spawnSpy.mockClear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobehub-shell-spawn-options-'));
    processManager = new ShellProcessManager(tmpDir);
  });

  afterEach(() => {
    processManager.cleanupAll();
    fs.rmSync(tmpDir, { force: true, recursive: true });
  });

  it('should hide the console window spawned for the shell on Windows', async () => {
    const result = await runCommand({ command: 'echo hidden' }, { processManager });

    expect(result.success).toBe(true);
    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy.mock.calls[0][2]).toMatchObject({ windowsHide: true });
  });

  it('should use baseEnv instead of process.env and layer params.env on top', async () => {
    vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor/jwt');
    try {
      const baseEnv: Record<string, string | undefined> = { PATH: process.env.PATH };
      const result = await runCommand(
        {
          command: 'echo env-check',
          env: { LOBEHUB_JWT: 'current-run-jwt' },
        },
        {
          baseEnv,
          processManager,
        },
      );

      expect(result.success).toBe(true);
      const spawnedEnv = spawnSpy.mock.calls[0][2]?.env as Record<string, string | undefined>;
      expect(spawnedEnv.LOBEHUB_JWT).toBe('current-run-jwt');
      expect(spawnedEnv.LOBEHUB_JWT_FILE).toBeUndefined();
      expect(baseEnv).not.toHaveProperty('LOBEHUB_JWT');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('should pass baseEnv directly without leaking process.env when params.env is omitted', async () => {
    vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor/jwt');
    try {
      const result = await runCommand(
        { command: 'echo env-only-base' },
        {
          baseEnv: { PATH: process.env.PATH },
          processManager,
        },
      );

      expect(result.success).toBe(true);
      const spawnedEnv = spawnSpy.mock.calls[0][2]?.env as Record<string, string | undefined>;
      expect(spawnedEnv.LOBEHUB_JWT_FILE).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
