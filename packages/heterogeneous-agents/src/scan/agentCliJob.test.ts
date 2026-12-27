import * as childProcess from 'node:child_process';
import * as fs from 'node:fs/promises';
import type * as NodeOs from 'node:os';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));

vi.mock('node:fs/promises', () => ({ realpath: vi.fn(async (path: string) => path) }));

const { detectHeterogeneousCliCommandMock, platformMock, runInstallCommandMock } = vi.hoisted(
  () => ({
    detectHeterogeneousCliCommandMock: vi.fn(),
    platformMock: vi.fn(() => 'linux'),
    runInstallCommandMock: vi.fn(),
  }),
);

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  platform: platformMock,
}));

vi.mock('./runInstallCommand', () => ({ runInstallCommand: runInstallCommandMock }));

vi.mock('../spawn/resolveCliCommand', () => ({
  detectHeterogeneousCliCommand: detectHeterogeneousCliCommandMock,
  invalidateLoginShellPathCache: vi.fn(),
  resolveUserSpawnPath: vi.fn(async () => '/home/user/.local/bin:/usr/bin'),
}));

vi.mock('../spawn/cliSpawn', () => ({
  resolveCliSpawnPlan: vi.fn(async (command: string, args: string[]) => ({ args, command })),
}));

const execFileMock = vi.mocked(childProcess.execFile);
const realpathMock = vi.mocked(fs.realpath);

const NATIVE_CLAUDE = {
  available: true,
  path: '/home/user/.local/bin/claude',
  resolvedPathEnv: '/home/user/.local/bin:/usr/bin',
  version: '2.1.301',
};

type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void;

/** Captures each updater spawn so a test decides when and how it exits. */
const captureSpawns = () => {
  const spawns: Array<{ args: string[]; callback: ExecFileCallback; command: string; env: any }> =
    [];
  execFileMock.mockImplementation(((
    command: string,
    args: string[],
    options: { env: any },
    callback: ExecFileCallback,
  ) => {
    spawns.push({ args, callback, command, env: options.env });
    return {} as any;
  }) as any);
  return spawns;
};

// Jobs live in module state, so every test starts from a fresh module.
const loadModule = async () => {
  vi.resetModules();
  return import('./agentCliJob');
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('canSelfUpdateAgentCli', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    realpathMock.mockImplementation(async (path) => path as string);
  });

  it('allows an agent with a self-updater installed outside a package manager', async () => {
    const { canSelfUpdateAgentCli } = await loadModule();

    await expect(canSelfUpdateAgentCli('claude-code', NATIVE_CLAUDE)).resolves.toBe(true);
  });

  it('refuses a Homebrew install, which only brew can upgrade', async () => {
    realpathMock.mockResolvedValue('/opt/homebrew/Caskroom/claude-code/2.1.301/claude');
    const { canSelfUpdateAgentCli } = await loadModule();

    await expect(
      canSelfUpdateAgentCli('claude-code', { ...NATIVE_CLAUDE, path: '/opt/homebrew/bin/claude' }),
    ).resolves.toBe(false);
  });

  it('refuses an agent without a self-updater, or a CLI that is not installed', async () => {
    const { canSelfUpdateAgentCli } = await loadModule();

    await expect(
      canSelfUpdateAgentCli('codex', { ...NATIVE_CLAUDE, path: '/usr/bin/codex' }),
    ).resolves.toBe(false);
    await expect(canSelfUpdateAgentCli('claude-code', { available: false })).resolves.toBe(false);
  });
});

describe('startAgentCliJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    realpathMock.mockImplementation(async (path) => path as string);
  });

  it('runs the CLI self-updater and reports the version it moved to', async () => {
    const spawns = captureSpawns();
    detectHeterogeneousCliCommandMock
      .mockResolvedValueOnce(NATIVE_CLAUDE)
      .mockResolvedValueOnce({ ...NATIVE_CLAUDE, version: '2.1.316' });
    const { getAgentCliJob, startAgentCliJob } = await loadModule();

    expect(startAgentCliJob('claude-code', 'update')).toMatchObject({
      agentType: 'claude-code',
      status: 'running',
    });
    await flush();

    expect(spawns).toHaveLength(1);
    expect(spawns[0].command).toBe(NATIVE_CLAUDE.path);
    expect(spawns[0].args).toEqual(['update']);
    expect(spawns[0].env.PATH).toBe(NATIVE_CLAUDE.resolvedPathEnv);
    expect(getAgentCliJob('claude-code')).toMatchObject({
      fromVersion: '2.1.301',
      status: 'running',
    });

    spawns[0].callback(null, 'Successfully updated', '');
    await flush();

    expect(getAgentCliJob('claude-code')).toMatchObject({
      finishedAt: expect.any(Number),
      fromVersion: '2.1.301',
      status: 'succeeded',
      version: '2.1.316',
    });
  });

  it('keeps one update per agent while it runs', async () => {
    const spawns = captureSpawns();
    detectHeterogeneousCliCommandMock.mockResolvedValue(NATIVE_CLAUDE);
    const { startAgentCliJob } = await loadModule();

    const first = startAgentCliJob('claude-code', 'update');
    await flush();

    expect(startAgentCliJob('claude-code', 'update')).toMatchObject({
      startedAt: first.startedAt,
      status: 'running',
    });
    await flush();
    expect(spawns).toHaveLength(1);
  });

  it('reports the end of the updater output when it fails', async () => {
    const spawns = captureSpawns();
    detectHeterogeneousCliCommandMock.mockResolvedValue(NATIVE_CLAUDE);
    const { getAgentCliJob, startAgentCliJob } = await loadModule();

    startAgentCliJob('claude-code', 'update');
    await flush();
    spawns[0].callback(new Error('Command failed'), 'Checking for updates', 'EACCES: denied');
    await flush();

    expect(getAgentCliJob('claude-code')).toMatchObject({
      error: 'Checking for updates\nEACCES: denied',
      status: 'failed',
    });
  });

  it('fails without spawning when the install turns out to be Homebrew-managed', async () => {
    const spawns = captureSpawns();
    realpathMock.mockResolvedValue('/opt/homebrew/Caskroom/claude-code/2.1.301/claude');
    detectHeterogeneousCliCommandMock.mockResolvedValue(NATIVE_CLAUDE);
    const { getAgentCliJob, startAgentCliJob } = await loadModule();

    startAgentCliJob('claude-code', 'update');
    await flush();

    expect(spawns).toHaveLength(0);
    expect(getAgentCliJob('claude-code')).toMatchObject({ status: 'failed' });
  });

  it('rejects an agent that cannot update itself', async () => {
    const { getAgentCliJob, startAgentCliJob } = await loadModule();

    expect(() => startAgentCliJob('codex', 'update')).toThrow(
      'codex does not support remote update',
    );
    expect(getAgentCliJob('codex')).toBeNull();
  });
});

describe('installing an agent CLI', () => {
  const MISSING = { available: false };
  const AGY = { available: true, path: '/home/user/.local/bin/agy', version: '1.4.0' };

  beforeEach(() => {
    vi.resetAllMocks();
    platformMock.mockReturnValue('linux');
  });

  it('offers it only for a missing CLI with a built-in command for this OS', async () => {
    const { canInstallAgentCli } = await loadModule();

    expect(canInstallAgentCli('antigravity', MISSING)).toBe(true);
    expect(canInstallAgentCli('claude-code', MISSING)).toBe(true);
    expect(canInstallAgentCli('antigravity', AGY)).toBe(false);
    expect(canInstallAgentCli('codex', MISSING)).toBe(false);
    platformMock.mockReturnValue('win32');
    expect(canInstallAgentCli('antigravity', MISSING)).toBe(false);
  });

  it('runs the built-in command and reports the version found afterwards', async () => {
    detectHeterogeneousCliCommandMock.mockResolvedValueOnce(MISSING).mockResolvedValueOnce(AGY);
    runInstallCommandMock.mockResolvedValue('done');
    const { getAgentCliJob, startAgentCliJob } = await loadModule();

    expect(startAgentCliJob('antigravity', 'install')).toMatchObject({
      action: 'install',
      status: 'running',
    });
    await flush();

    expect(runInstallCommandMock).toHaveBeenCalledExactlyOnceWith(
      'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      expect.objectContaining({
        env: expect.objectContaining({ PATH: '/home/user/.local/bin:/usr/bin' }),
      }),
    );
    expect(getAgentCliJob('antigravity')).toMatchObject({ status: 'succeeded', version: '1.4.0' });
  });

  it('does not run an installer over a CLI that is there by now', async () => {
    detectHeterogeneousCliCommandMock.mockResolvedValue(AGY);
    const { getAgentCliJob, startAgentCliJob } = await loadModule();

    startAgentCliJob('antigravity', 'install');
    await flush();

    expect(runInstallCommandMock).not.toHaveBeenCalled();
    expect(getAgentCliJob('antigravity')).toMatchObject({ status: 'succeeded', version: '1.4.0' });
  });

  it('fails when the installer ends well but the CLI still cannot be run', async () => {
    detectHeterogeneousCliCommandMock.mockResolvedValue(MISSING);
    runInstallCommandMock.mockResolvedValue("Notice: 'agy' is already installed");
    const { getAgentCliJob, startAgentCliJob } = await loadModule();

    startAgentCliJob('antigravity', 'install');
    await flush();

    expect(getAgentCliJob('antigravity')).toMatchObject({
      error:
        "Notice: 'agy' is already installed\nThe installer finished, but `agy` still cannot be run",
      status: 'failed',
    });
  });

  it('refuses an agent without a built-in command, and any other action', async () => {
    const { startAgentCliJob } = await loadModule();

    expect(() => startAgentCliJob('codex', 'install')).toThrow(
      'codex does not support remote install',
    );
    expect(() => startAgentCliJob('antigravity; rm -rf ~', 'install')).toThrow();
    expect(() => startAgentCliJob('antigravity', 'uninstall' as never)).toThrow();
  });
});
