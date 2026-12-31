import * as childProcess from 'node:child_process';
import fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DSH_MIN_VERSION, DSH_VERSION_PATTERN } from '../adapters/deepseekHarness/session';
import { writeExternalAgentRegistration } from '../external/registry';
import type { CliCommandStatus } from '../spawn/resolveCliCommand';
import {
  probeExternalAgent,
  resolveExternalAgent,
  resolveExternalAgentCommand,
  resolveExternalAgentPresetRuntime,
  scanHeterogeneousAgentsOnHost,
  scanRegisteredExternalAgents,
} from './scanHost';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'darwin') };
});

const {
  detectHeterogeneousCliCommandMock,
  detectInUserBinDirsMock,
  detectInWslWhenMissingMock,
  detectValidatedCommandCandidatesMock,
  invalidateLoginShellPathCacheMock,
  locateUserCommandMock,
  resolveCliSpawnPlanMock,
} = vi.hoisted(() => ({
  detectHeterogeneousCliCommandMock: vi.fn(),
  // The dsh detector's fallback sweeps (npm global folders, WSL) pass a found
  // command straight through; these tests drive it from the PATH probe alone.
  detectInUserBinDirsMock: vi.fn(async (status: unknown) => status),
  detectInWslWhenMissingMock: vi.fn(async (status: unknown) => status),
  detectValidatedCommandCandidatesMock: vi.fn(),
  invalidateLoginShellPathCacheMock: vi.fn(),
  locateUserCommandMock: vi.fn(),
  resolveCliSpawnPlanMock: vi.fn(),
}));

vi.mock('../spawn/resolveCliCommand', () => ({
  detectHeterogeneousCliCommand: detectHeterogeneousCliCommandMock,
  detectInUserBinDirs: detectInUserBinDirsMock,
  detectInWslWhenMissing: detectInWslWhenMissingMock,
  detectValidatedCommandCandidates: detectValidatedCommandCandidatesMock,
  invalidateLoginShellPathCache: invalidateLoginShellPathCacheMock,
  locateUserCommand: locateUserCommandMock,
  resolveUserSpawnPath: vi.fn(async (current?: string) => current),
}));

vi.mock('../spawn/cliSpawn', () => ({
  resolveCliSpawnPlan: resolveCliSpawnPlanMock,
}));

const platformMock = vi.mocked(os.platform);
const execFileMock = vi.mocked(childProcess.execFile);

describe('platform command scanning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    platformMock.mockReturnValue('darwin');
    resolveCliSpawnPlanMock.mockImplementation(async (command, args) => ({ args, command }));
  });

  it('uses the shared PATH and Windows-shim-aware command resolver', async () => {
    detectValidatedCommandCandidatesMock.mockResolvedValue({
      available: true,
      path: '/resolved/bin/openclaw',
      resolvedPathEnv: '/resolved/bin:/usr/bin',
      version: '1.2.3',
    });

    await expect(resolveExternalAgentCommand('openclaw')).resolves.toEqual({
      available: true,
      path: '/resolved/bin/openclaw',
      resolvedPathEnv: '/resolved/bin:/usr/bin',
      version: '1.2.3',
    });
    expect(detectValidatedCommandCandidatesMock).toHaveBeenCalledWith(
      [
        'openclaw',
        path.join(os.homedir(), '.openclaw', 'bin', 'openclaw'),
        path.join(os.homedir(), '.local', 'bin', 'openclaw'),
      ],
      {
        validateHelpKeywords: ['Usage: openclaw'],
        validateKeywords: ['openclaw'],
        validatePattern: expect.any(RegExp),
      },
    );
  });

  it('accepts the bare version banner printed by OpenClaw 2026.1.29', async () => {
    detectValidatedCommandCandidatesMock.mockImplementation(async (_commands, options) => ({
      available: options.validatePattern.test('2026.1.29'),
      path: '/resolved/bin/openclaw',
      version: '2026.1.29',
    }));

    await expect(resolveExternalAgentCommand('openclaw')).resolves.toMatchObject({
      available: true,
      version: '2026.1.29',
    });
  });

  it('rejects unknown external agents before probing any command', async () => {
    await expect(resolveExternalAgentCommand('future-platform')).resolves.toEqual({
      available: false,
      error: 'Unknown external agent: future-platform',
    });
    expect(detectValidatedCommandCandidatesMock).not.toHaveBeenCalled();
  });

  it('rejects a Windows shim that cannot produce a shell-free spawn plan', async () => {
    platformMock.mockReturnValue('win32');
    detectValidatedCommandCandidatesMock.mockResolvedValue({
      available: true,
      path: String.raw`C:\Users\x\AppData\Roaming\npm\openclaw.cmd`,
      version: '2026.1.29',
    });

    await expect(resolveExternalAgentCommand('openclaw')).resolves.toEqual({
      available: false,
      error: 'openclaw was not found or failed validation',
    });
  });

  it('falls back to the official Hermes user-local install path', async () => {
    detectValidatedCommandCandidatesMock.mockResolvedValue({
      available: true,
      path: path.join(os.homedir(), '.local', 'bin', 'hermes'),
      version: '0.20.5',
    });

    await expect(resolveExternalAgentCommand('hermes')).resolves.toMatchObject({
      available: true,
      version: '0.20.5',
    });
    expect(detectValidatedCommandCandidatesMock.mock.calls[0]![0]).toEqual([
      'hermes',
      path.join(os.homedir(), '.local', 'bin', 'hermes'),
    ]);
  });

  it('keeps host scan responses free of executable paths', async () => {
    detectValidatedCommandCandidatesMock.mockResolvedValue({
      available: true,
      path: '/private/bin/hermes',
      resolvedPathEnv: '/private/bin:/usr/bin',
      version: '0.9.0',
    });

    await expect(probeExternalAgent('hermes')).resolves.toEqual({
      available: true,
      version: '0.9.0',
    });
  });

  it('drops the cached login-shell PATH before a host scan probes anything', async () => {
    detectHeterogeneousCliCommandMock.mockResolvedValue({ available: false });
    detectValidatedCommandCandidatesMock.mockResolvedValue({ available: false });

    await scanHeterogeneousAgentsOnHost();

    expect(invalidateLoginShellPathCacheMock).toHaveBeenCalledTimes(1);
    const invalidatedAt = invalidateLoginShellPathCacheMock.mock.invocationCallOrder[0]!;
    const firstProbeAt = Math.min(
      ...detectHeterogeneousCliCommandMock.mock.invocationCallOrder,
      ...detectValidatedCommandCandidatesMock.mock.invocationCallOrder,
    );
    expect(invalidatedAt).toBeLessThan(firstProbeAt);
  });

  it('binds spawn preparation to the validated executable and recovered PATH', async () => {
    detectValidatedCommandCandidatesMock.mockResolvedValue({
      available: true,
      path: '/resolved/bin/openclaw',
      resolvedPathEnv: '/runtime/bin:/usr/bin',
      version: '2026.1.29',
    });
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      AUTH_TOKEN: 'token',
      PATH: '/stale/bin:/usr/bin',
    };

    const runtime = await resolveExternalAgentPresetRuntime('openclaw', baseEnv);
    expect(runtime.available).toBe(true);
    if (!runtime.available) return;

    await expect(runtime.prepareSpawn(['agent', '--local'])).resolves.toEqual({
      args: ['agent', '--local'],
      command: '/resolved/bin/openclaw',
      env: expect.objectContaining({
        AUTH_TOKEN: 'token',
        PATH: '/runtime/bin:/usr/bin',
      }),
    });
    expect(resolveCliSpawnPlanMock).toHaveBeenCalledWith(
      '/resolved/bin/openclaw',
      ['agent', '--local'],
      expect.objectContaining({
        AUTH_TOKEN: 'token',
        PATH: '/runtime/bin:/usr/bin',
      }),
    );
  });

  it('executes one-shot commands through the prepared runtime plan', async () => {
    detectValidatedCommandCandidatesMock.mockResolvedValue({
      available: true,
      path: '/resolved/bin/hermes',
      resolvedPathEnv: '/runtime/bin:/usr/bin',
    });
    resolveCliSpawnPlanMock.mockImplementation(async (command, args) =>
      args.length === 0
        ? { args, command }
        : { args: ['/runtime/hermes.js', ...args], command: '/runtime/node' },
    );
    execFileMock.mockImplementationOnce(((
      _command: string,
      _args: string[],
      _options: object,
      callback: (error: null, stdout: string, stderr: string) => void,
    ) => {
      callback(null, '◆default\n', 'diagnostic\n');
      return {};
    }) as never);

    const runtime = await resolveExternalAgentPresetRuntime('hermes');
    expect(runtime.available).toBe(true);
    if (!runtime.available) return;

    await expect(runtime.execute(['profile', 'list'], { timeout: 1234 })).resolves.toEqual({
      stderr: 'diagnostic\n',
      stdout: '◆default\n',
    });
    expect(execFileMock).toHaveBeenCalledWith(
      '/runtime/node',
      ['/runtime/hermes.js', 'profile', 'list'],
      expect.objectContaining({
        env: expect.objectContaining({ PATH: '/runtime/bin:/usr/bin' }),
        timeout: 1234,
      }),
      expect.any(Function),
    );
  });

  it('surfaces the platform validation failure reason', async () => {
    detectValidatedCommandCandidatesMock.mockResolvedValue({ available: false });

    await expect(probeExternalAgent('hermes')).resolves.toEqual({
      available: false,
      reason: 'hermes was not found or failed validation',
    });
  });
});

describe('scanHeterogeneousAgentsOnHost', () => {
  /** Answer the `dsh` PATH probe with `result`; every other command is missing. */
  const mockDshProbe = (result: CliCommandStatus | Error) => {
    detectValidatedCommandCandidatesMock.mockImplementation(async (commands: string[]) => {
      if (commands[0] !== 'dsh') return { available: false };
      if (result instanceof Error) throw result;
      return result;
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    platformMock.mockReturnValue('darwin');
    detectHeterogeneousCliCommandMock.mockResolvedValue({ available: true, version: '1.0.0' });
    detectValidatedCommandCandidatesMock.mockResolvedValue({ available: false });
  });

  it('probes DeepSeek Harness through its version-gated dsh detector', async () => {
    mockDshProbe({
      available: true,
      path: '/private/bin/dsh',
      resolvedPathEnv: '/private/bin:/usr/bin',
      version: DSH_MIN_VERSION,
    });

    const agents = await scanHeterogeneousAgentsOnHost();

    expect(agents['deepseek-harness']).toEqual({ available: true, version: DSH_MIN_VERSION });
    expect(detectValidatedCommandCandidatesMock).toHaveBeenCalledWith(
      ['dsh'],
      { validatePattern: DSH_VERSION_PATTERN },
      undefined,
    );
  });

  it('explains a missing dsh, which the detector reports without an error', async () => {
    mockDshProbe({ available: false });

    const agents = await scanHeterogeneousAgentsOnHost();

    expect(agents['deepseek-harness']).toEqual({
      available: false,
      reason: 'DeepSeek Harness (dsh) was not found or failed validation',
    });
  });

  it('passes on why a found CLI was rejected', async () => {
    const error = 'Found C:\\codex.exe, but `--version` did not answer within 5s';
    detectHeterogeneousCliCommandMock.mockImplementation(async (type: string) =>
      type === 'codex' ? { available: false, error } : { available: false },
    );
    mockDshProbe({ available: false });

    const agents = await scanHeterogeneousAgentsOnHost();

    expect(agents.codex).toMatchObject({ available: false, reason: error });
    expect(agents['claude-code']).not.toHaveProperty('reason');
  });

  it('keeps the upgrade hint for a dsh older than the minimum version', async () => {
    mockDshProbe({ available: true, path: '/private/bin/dsh', version: '0.1.9' });

    const agents = await scanHeterogeneousAgentsOnHost();
    const status = agents['deepseek-harness'];

    expect(status).toMatchObject({ available: false, version: '0.1.9' });
    expect(status?.reason).toContain(DSH_MIN_VERSION);
    expect(status?.reason).toContain('npm i -g @deepseek-ai/dsh');
  });

  it('keeps other providers when only the dsh probe throws', async () => {
    mockDshProbe(new Error('unexpected probe failure'));

    const agents = await scanHeterogeneousAgentsOnHost();

    expect(agents['deepseek-harness']).toEqual({
      available: false,
      reason: 'unexpected probe failure',
    });
    expect(agents['claude-code']).toEqual({ available: true, version: '1.0.0' });
  });
});

describe('external agents', () => {
  let registryDir: string;
  let binDir: string;
  let dotPath: string;

  beforeEach(() => {
    vi.clearAllMocks();
    platformMock.mockReturnValue('darwin');
    resolveCliSpawnPlanMock.mockImplementation(async (command, args) => ({ args, command }));
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-agents-'));
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-agents-bin-'));
    dotPath = path.join(binDir, 'dot');
    fs.writeFileSync(dotPath, '#!/bin/sh\n', { mode: 0o755 });
  });

  it('runs a registered agent from the device registry, with its own invocation', async () => {
    writeExternalAgentRegistration(
      'dot',
      { args: ['run', '--query', '{prompt}'], command: 'dot', reply: 'stdout', title: 'Dot' },
      registryDir,
    );
    locateUserCommandMock.mockResolvedValue({ path: dotPath });

    const resolved = await resolveExternalAgent(
      { externalAgentId: 'dot', registryDir, type: 'external' },
      { PATH: '/usr/bin' } as unknown as NodeJS.ProcessEnv,
    );

    expect(resolved).toMatchObject({
      available: true,
      invocation: { args: ['run', '--query', '{prompt}'], reply: 'stdout' },
    });
    if (!resolved.available) throw new Error('unreachable');
    expect(resolved.agentId).toBeUndefined();
    await expect(resolved.runtime.prepareSpawn(['run'])).resolves.toMatchObject({
      args: ['run'],
      command: dotPath,
    });
  });

  it('refuses an agent this device never registered, whatever the dispatch names', async () => {
    await expect(
      resolveExternalAgent({ externalAgentId: 'ghost', registryDir, type: 'external' }),
    ).resolves.toEqual({
      available: false,
      error: 'External agent "ghost" is not registered on this device',
    });
    await expect(
      resolveExternalAgent({ externalAgentId: '../../etc/passwd', registryDir, type: 'external' }),
    ).resolves.toMatchObject({ available: false });
    expect(locateUserCommandMock).not.toHaveBeenCalled();
  });

  it('reports a registered agent whose command is missing as unavailable', async () => {
    writeExternalAgentRegistration(
      'dot',
      { args: [], command: 'dot', reply: 'stdout', title: 'Dot' },
      registryDir,
    );
    locateUserCommandMock.mockResolvedValue(undefined);

    await expect(
      resolveExternalAgent({ externalAgentId: 'dot', registryDir, type: 'external' }),
    ).resolves.toEqual({
      available: false,
      error: '`dot` was not found on PATH',
    });
  });

  it('reports a registered path that no longer holds an executable as unavailable', async () => {
    // A path-like command comes back from the lookup as-is, without touching the filesystem.
    const missing = path.join(binDir, 'moved-away');
    writeExternalAgentRegistration(
      'gone',
      { args: [], command: missing, reply: 'stdout', title: 'Gone' },
      registryDir,
    );
    locateUserCommandMock.mockResolvedValue({ path: missing });

    await expect(
      resolveExternalAgent({ externalAgentId: 'gone', registryDir, type: 'external' }),
    ).resolves.toEqual({
      available: false,
      error: `\`${missing}\` is not an executable file`,
    });

    // Present but without its exec bit, or a directory, is no better.
    fs.chmodSync(dotPath, 0o644);
    locateUserCommandMock.mockResolvedValue({ path: dotPath });
    await expect(
      resolveExternalAgent({ externalAgentId: 'gone', registryDir, type: 'external' }),
    ).resolves.toMatchObject({ available: false });

    locateUserCommandMock.mockResolvedValue({ path: binDir });
    await expect(
      resolveExternalAgent({ externalAgentId: 'gone', registryDir, type: 'external' }),
    ).resolves.toMatchObject({ available: false });
  });

  it('leaves a relative registered command to the task working directory', async () => {
    // `./bin/agent` exists where the task runs, not necessarily in the host's current directory.
    writeExternalAgentRegistration(
      'local',
      { args: [], command: './bin/agent', reply: 'stdout', title: 'Local' },
      registryDir,
    );
    locateUserCommandMock.mockResolvedValue({ path: './bin/agent' });

    await expect(
      resolveExternalAgent({ externalAgentId: 'local', registryDir, type: 'external' }),
    ).resolves.toMatchObject({ available: true });
  });

  it('runs a preset from the catalog and passes the picked agent through', async () => {
    detectValidatedCommandCandidatesMock.mockResolvedValue({
      available: true,
      path: '/usr/local/bin/openclaw',
    } satisfies CliCommandStatus);

    const resolved = await resolveExternalAgent({ externalAgentId: 'coder', type: 'openclaw' });

    expect(resolved).toMatchObject({
      agentId: 'coder',
      available: true,
      invocation: { defaultAgentId: 'main', reply: 'notify' },
    });
  });

  it('lists registered agents by identity only, never their command', async () => {
    writeExternalAgentRegistration(
      'dot',
      {
        args: ['--secret-flag'],
        command: 'dot',
        description: 'Mine',
        reply: 'stdout',
        title: 'Dot',
      },
      registryDir,
    );
    fs.writeFileSync(path.join(registryDir, 'broken.json'), '{ not json');
    locateUserCommandMock.mockResolvedValue({ path: dotPath });

    const listings = await scanRegisteredExternalAgents(registryDir);

    expect(listings).toEqual([{ available: true, description: 'Mine', id: 'dot', title: 'Dot' }]);
    expect(JSON.stringify(listings)).not.toContain('secret-flag');
  });
});
