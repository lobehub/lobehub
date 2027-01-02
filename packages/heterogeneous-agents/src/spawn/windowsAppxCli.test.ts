import * as childProcess from 'node:child_process';
import type * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => actual.platform()) };
});

vi.mock('node:child_process', () => ({ exec: vi.fn(), execFile: vi.fn() }));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof fsPromises>('node:fs/promises');
  return { ...actual, access: vi.fn(), readdir: vi.fn(), readFile: vi.fn(), stat: vi.fn() };
});

const platformMock = vi.mocked(os.platform);
const execFileMock = vi.mocked(childProcess.execFile);

const REPOSITORY = String.raw`HKEY_CURRENT_USER\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages`;
const CODEX_PACKAGE = 'OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0';
const CODEX_ROOT = `C:\\Program Files\\WindowsApps\\${CODEX_PACKAGE}`;
const CODEX_CLI = `${CODEX_ROOT}\\app\\resources\\codex.exe`;

type Reply = {
  error?: Error & { code?: string; killed?: boolean; signal?: string };
  stdout?: string;
};

/**
 * Answer each spawned process by what it runs, so the test does not depend on
 * the order the resolver happens to spawn them in. Anything unlisted fails the
 * way a missing program does.
 */
const host = (reply: (file: string, args: string[]) => Reply | undefined) => {
  execFileMock.mockImplementation(((file: string, args: string[], opts: any, cb: any) => {
    const callback = typeof opts === 'function' ? opts : cb;
    const answer: Reply = reply(file, args) ?? {
      error: Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT' }),
    };
    callback(answer.error ?? null, { stderr: '', stdout: answer.stdout ?? '' });
    return {} as any;
  }) as any);
};

/** `reg query` output for the AppX repository, as on a Windows machine. */
const appxRegistry = (packages: Record<string, string>) => (file: string, args: string[]) => {
  if (file !== 'reg' || args[0] !== 'query') return;
  const key = args[1]!;
  if (args.includes('/k')) {
    const names = Object.keys(packages);
    return {
      stdout: `\r\n${names.map((name) => `${REPOSITORY}\\${name}`).join('\r\n')}\r\n\r\n搜索结束: 找到 ${names.length} 匹配。\r\n`,
    };
  }
  const name = key.slice(key.lastIndexOf('\\') + 1);
  if (args.includes('PackageRootFolder') && packages[name]) {
    return {
      stdout: `\r\n${REPOSITORY}\\${name}\r\n    PackageRootFolder    REG_SZ    ${packages[name]}\r\n\r\n`,
    };
  }
};

const importResolver = () => import('./resolveCliCommand');

describe('Windows Codex desktop app (AppX package)', () => {
  const originalPath = process.env.PATH;
  const originalLocalAppData = process.env.LOCALAPPDATA;

  beforeEach(() => {
    platformMock.mockReturnValue('win32');
    execFileMock.mockReset();
    process.env.PATH = String.raw`C:\Windows`;
    process.env.LOCALAPPDATA = String.raw`C:\Users\x\AppData\Local`;
  });

  afterEach(() => {
    process.env.PATH = originalPath;
    if (originalLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = originalLocalAppData;
    vi.resetModules();
  });

  it('finds the CLI bundled in the package when it is on no PATH', async () => {
    const registry = appxRegistry({ [CODEX_PACKAGE]: CODEX_ROOT });
    host((file, args) => {
      if (file === CODEX_CLI && args[0] === '--version') return { stdout: 'codex-cli 0.177.4' };
      return registry(file, args);
    });

    const { detectHeterogeneousCliCommand } = await importResolver();
    const status = await detectHeterogeneousCliCommand('codex', 'codex');

    expect(status).toMatchObject({ available: true, path: CODEX_CLI, version: '0.177.4' });
  });

  it('resolves the AppX-bundled CLI for `resolveHeteroSpawnCommand("codex")`', async () => {
    const registry = appxRegistry({ [CODEX_PACKAGE]: CODEX_ROOT });
    host((file, args) => {
      if (file === CODEX_CLI && args[0] === '--version') return { stdout: 'codex-cli 0.177.4' };
      return registry(file, args);
    });

    const { resolveHeteroSpawnCommand } = await importResolver();
    const resolved = await resolveHeteroSpawnCommand('codex');

    expect(resolved).toMatchObject({ command: CODEX_CLI, version: '0.177.4' });
  });

  it('prefers the newest installed package version', async () => {
    const older = 'OpenAI.Codex_26.902.100.0_x64__2p2nqsd0c76g0';
    const olderRoot = `C:\\Program Files\\WindowsApps\\${older}`;
    const registry = appxRegistry({ [older]: olderRoot, [CODEX_PACKAGE]: CODEX_ROOT });
    host((file, args) => {
      if (file.includes('WindowsApps') && args[0] === '--version') {
        return { stdout: file === CODEX_CLI ? 'codex-cli 0.177.4' : 'codex-cli 0.150.0' };
      }
      return registry(file, args);
    });

    const { detectHeterogeneousCliCommand } = await importResolver();
    const status = await detectHeterogeneousCliCommand('codex', 'codex');

    expect(status.path).toBe(CODEX_CLI);
  });

  it('says why a found CLI was rejected instead of reporting it missing', async () => {
    const registry = appxRegistry({ [CODEX_PACKAGE]: CODEX_ROOT });
    host((file, args) => {
      if (file === CODEX_CLI) {
        return {
          error: Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' }),
        };
      }
      return registry(file, args);
    });

    const { detectHeterogeneousCliCommand } = await importResolver();
    const status = await detectHeterogeneousCliCommand('codex', 'codex');

    expect(status.available).toBe(false);
    expect(status.error).toBe(`Found ${CODEX_CLI}, but \`--version\` did not answer within 5s`);
  });

  it('reports nothing when Codex is simply not installed', async () => {
    host(appxRegistry({}));

    const { detectHeterogeneousCliCommand } = await importResolver();
    const status = await detectHeterogeneousCliCommand('codex', 'codex');

    expect(status.available).toBe(false);
    expect(status.error).toBeUndefined();
  });
});

describe('parseAppxPackageKeys', () => {
  it('keeps only keys of the named package, newest first, ignoring the summary line', async () => {
    const { parseAppxPackageKeys } = await import('./windowsAppxCli');
    const stdout = [
      '',
      `${REPOSITORY}\\OpenAI.Codex_26.902.100.0_x64__2p2nqsd0c76g0`,
      `${REPOSITORY}\\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0`,
      `${REPOSITORY}\\OpenAI.CodexPreview_27.1.0.0_x64__2p2nqsd0c76g0`,
      '',
      'End of search: 3 match(es) found.',
    ].join('\r\n');

    expect(parseAppxPackageKeys(stdout, 'OpenAI.Codex')).toEqual([
      'OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0',
      'OpenAI.Codex_26.902.100.0_x64__2p2nqsd0c76g0',
    ]);
  });
});
