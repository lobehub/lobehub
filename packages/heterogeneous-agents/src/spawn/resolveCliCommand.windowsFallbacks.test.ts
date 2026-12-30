import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fsPromises from 'node:fs/promises';
import type * as os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Installers that leave a CLI off the running app's PATH, and the WSL fallback
// that must stay out of the way when Windows already has the agent. Mocks
// precede the module import because it captures `promisify(execFile)`.
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'win32') };
});
vi.mock('node:child_process', () => ({ exec: vi.fn(), execFile: vi.fn(), spawn: vi.fn() }));
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof fsPromises>('node:fs/promises');
  return { ...actual, access: vi.fn(), readFile: vi.fn() };
});

const execFileMock = vi.mocked(childProcess.execFile);
const spawnMock = vi.mocked(childProcess.spawn);
const accessMock = vi.mocked(fsPromises.access);
const readFileMock = vi.mocked(fsPromises.readFile);

/**
 * Answer execFile by program name; anything unanswered fails like a missing binary.
 * The promisified callers read `{ stdout }`, the callback callers stringify it.
 */
const answerExecFile = (answer: (file: string, args: string[]) => string | undefined) => {
  execFileMock.mockImplementation(((file: string, args: any, opts: any, cb: any) => {
    const callback = typeof opts === 'function' ? opts : cb;
    const stdout = answer(file, args);
    if (stdout === undefined) callback(new Error(`not found: ${file}`), { stderr: '', stdout: '' });
    else callback(null, { stderr: '', stdout, toString: () => stdout });
    return {} as any;
  }) as any);
};

const existingPaths = (...paths: string[]) => {
  const known = new Set(paths.map((filePath) => filePath.toLowerCase()));
  accessMock.mockImplementation(async (filePath) => {
    if (!known.has(String(filePath).toLowerCase())) throw new Error('missing');
  });
};

const importModule = () => import('./resolveCliCommand');

describe('Windows install locations off PATH', () => {
  const localAppData = 'C:\\Users\\me\\AppData\\Local';
  const appData = 'C:\\Users\\me\\AppData\\Roaming';

  beforeEach(async () => {
    (await importModule()).invalidateLoginShellPathCache();
    execFileMock.mockReset();
    spawnMock.mockReset();
    readFileMock.mockReset();
    vi.stubEnv('PATH', 'C:\\Windows');
    vi.stubEnv('LOCALAPPDATA', localAppData);
    vi.stubEnv('APPDATA', appData);
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    // No WSL on this machine: wsl.exe can't be started.
    spawnMock.mockImplementation(() => {
      throw new Error('spawn wsl.exe ENOENT');
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("finds Cursor's launcher in %LOCALAPPDATA%\\cursor-agent and validates it via PowerShell", async () => {
    const launcher = path.win32.join(localAppData, 'cursor-agent', 'agent.cmd');
    const script = path.win32.join(localAppData, 'cursor-agent', 'agent.ps1');
    existingPaths(launcher, script);
    readFileMock.mockResolvedValue(
      '@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0agent.ps1" %*\r\n',
    );
    answerExecFile((file, args) => {
      if (!file.endsWith('powershell.exe') || !args.includes(script)) return;
      if (args.at(-1) === '--version') return '2026.12.3';
      if (args.at(-1) !== '--help') return;
      return args.at(-2) === 'acp'
        ? 'Usage: agent acp [options]'
        : 'Usage: agent [options] [command] [prompt...]\n\nStart the Cursor Agent';
    });

    const { detectHeterogeneousCliCommand } = await importModule();

    await expect(detectHeterogeneousCliCommand('cursor', 'agent')).resolves.toMatchObject({
      available: true,
      path: launcher,
      version: '2026.12.3',
    });
  });

  it('finds the standalone CodeBuddy CLI without a PATH entry', async () => {
    const cli = path.win32.join(localAppData, 'codebuddy', 'bin', 'codebuddy.exe');
    existingPaths(cli);
    answerExecFile((file, args) =>
      file === cli && args[0] === '--version' ? '2.188.1' : undefined,
    );

    const { detectHeterogeneousCliCommand } = await importModule();

    await expect(detectHeterogeneousCliCommand('codebuddy', 'codebuddy')).resolves.toMatchObject({
      available: true,
      path: cli,
      version: '2.188.1',
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('finds a global npm install of the DeepSeek Harness CLI', async () => {
    const shim = path.win32.join(appData, 'npm', 'dsh.cmd');
    const entry = path.win32.join(
      appData,
      'npm',
      'node_modules',
      '@deepseek-ai',
      'dsh',
      'bin',
      'dsh.js',
    );
    const nodeExe = 'C:\\Program Files\\nodejs\\node.exe';
    existingPaths(shim, entry, nodeExe);
    readFileMock.mockResolvedValue(
      '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@deepseek-ai\\dsh\\bin\\dsh.js" %*\r\n',
    );
    answerExecFile((file, args) => {
      if (file === 'where' && args[0] === 'node') return `${nodeExe}\r\n`;
      if (file === nodeExe && args.at(-1) === '--version') return '0.9.0\n';
      return undefined;
    });

    const { detectDshCommand } = await import('../adapters/deepseekHarness/session');

    await expect(detectDshCommand()).resolves.toMatchObject({ available: true, path: shim });
  });

  it('finds an agent a package manager put off PATH, and runs it with that folder on PATH', async () => {
    // `scoop install opencode`: the shim folder reaches PATH only in new shells.
    vi.stubEnv('SCOOP', 'C:\\Users\\me\\scoop');
    const shim = 'C:\\Users\\me\\scoop\\shims\\opencode.exe';
    existingPaths(shim);
    answerExecFile((file, args) =>
      file === shim && args.at(-1) === '--version' ? 'opencode v2.2.6\n' : undefined,
    );

    const { detectHeterogeneousCliCommand } = await importModule();

    await expect(detectHeterogeneousCliCommand('opencode', 'opencode')).resolves.toMatchObject({
      available: true,
      path: shim,
      resolvedPathEnv: 'C:\\Users\\me\\scoop\\shims;C:\\Windows',
      version: '2.2.6',
    });
    // Found on Windows: WSL is never woken.
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("finds Cursor by its `cursor-agent` alias when that's the name on PATH", async () => {
    const alias = 'C:\\tools\\cursor-agent.exe';
    existingPaths(alias);
    answerExecFile((file, args) => {
      if (file === 'where' && args[0] === 'cursor-agent') return `${alias}\r\n`;
      if (file === alias && args.at(-1) === '--help') {
        return args.at(-2) === 'acp'
          ? 'Usage: cursor-agent acp [options]'
          : 'Usage: cursor-agent [options] [command] [prompt...]\n\nStart the Cursor Agent';
      }
      return undefined;
    });

    const { detectHeterogeneousCliCommand } = await importModule();

    await expect(detectHeterogeneousCliCommand('cursor', 'agent')).resolves.toMatchObject({
      available: true,
      path: alias,
    });
  });

  it('rejects Cursor when the installed CLI does not expose the ACP subcommand', async () => {
    const cli = 'C:\\tools\\agent.exe';
    existingPaths(cli);
    answerExecFile((file, args) => {
      if (file === 'where' && args[0] === 'agent') return `${cli}\r\n`;
      if (file === cli && args[0] === '--help') return 'Usage: agent [options]\nCursor Agent';
    });

    const { detectHeterogeneousCliCommand } = await importModule();
    await expect(detectHeterogeneousCliCommand('cursor', 'agent')).resolves.toMatchObject({
      available: false,
    });
  });

  it('launches Qoder by its current executable when only qoder is installed', async () => {
    const cli = 'C:\\tools\\qoder.exe';
    existingPaths(cli);
    answerExecFile((file, args) => {
      if (file === 'where' && args[0] === 'qoder') return `${cli}\r\n`;
      if (file === cli && args[0] === '--version') return '1.1.104';
    });

    const { resolveHeteroSpawnCommand } = await importModule();
    await expect(resolveHeteroSpawnCommand('qoder')).resolves.toMatchObject({
      command: cli,
      version: '1.1.104',
    });
  });

  it('does not wake WSL when Windows already has the agent', async () => {
    const codex = 'C:\\tools\\codex.exe';
    existingPaths(codex);
    answerExecFile((file, args) => {
      if (file === 'where' && args[0] === 'codex') return `${codex}\r\n`;
      if (file === codex) return 'codex-cli 0.50.0';
      return undefined;
    });

    const { detectHeterogeneousCliCommand } = await importModule();

    await expect(detectHeterogeneousCliCommand('codex', 'codex')).resolves.toMatchObject({
      available: true,
      path: codex,
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });
  it('looks for the agent only in running WSL distros when asked not to boot one', async () => {
    answerExecFile(() => undefined);
    const spawned: string[][] = [];
    spawnMock.mockImplementation(((_file: string, args: string[]) => {
      spawned.push(args);
      const child = new EventEmitter() as childProcess.ChildProcess;
      const stdout = new PassThrough();
      const stdin = new PassThrough();
      Object.assign(child, { kill: vi.fn(), stdin, stdout });
      stdin.on('finish', () => {
        // Ubuntu is installed but stopped.
        const running = args.includes('--running');
        stdout.end(args[0] === '--list' && !running ? 'Ubuntu\n' : '');
        setImmediate(() => child.emit('close', running ? 1 : 0));
      });
      return child;
    }) as never);

    const { detectHeterogeneousCliCommand } = await importModule();

    await expect(
      detectHeterogeneousCliCommand('codex', 'codex', undefined, { wslScope: 'running' }),
    ).resolves.toMatchObject({ available: false });
    expect(spawned.some((args) => args[0] === '--distribution')).toBe(false);
  });
});
