import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as os from 'node:os';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { invalidateLoginShellPathCache } from './resolveCliCommand';
import {
  buildWslSpawnPlan,
  decodeWslOutput,
  findWslCommandCandidates,
  formatWslCommand,
  getSettledWslPathEnv,
  getWslPathEnv,
  invalidateWslCache,
  parseWslCommand,
  parseWslDistroList,
  parseWslProbeOutput,
  toWslPath,
  WSL_NOTIFY_COMMAND,
} from './wsl';

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'win32') };
});
vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return { ...actual, spawn: vi.fn() };
});

const platformMock = vi.mocked(os.platform);
const spawnMock = vi.mocked(childProcess.spawn);

interface FakeWslRun {
  args: string[];
  input: string;
}

/** Answer each wsl.exe run from `respond`; records argv and what was piped to stdin. */
const fakeWsl = (respond: (args: string[]) => { code?: number; stdout?: Buffer | string }) => {
  const runs: FakeWslRun[] = [];
  spawnMock.mockImplementation(((_command: string, args: string[]) => {
    const child = new EventEmitter() as childProcess.ChildProcess;
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    const run: FakeWslRun = { args, input: '' };
    runs.push(run);
    stdin.on('data', (chunk) => (run.input += chunk.toString()));
    Object.assign(child, { kill: vi.fn(), stdin, stdout });

    stdin.on('finish', () => {
      const { code = 0, stdout: output = '' } = respond(args);
      stdout.end(output);
      setImmediate(() => child.emit('close', code));
    });
    return child;
  }) as never);
  return runs;
};

const probeOutput = (lines: string[]) => ['Welcome to Ubuntu', '', ...lines, ''].join('\n');

beforeEach(() => {
  invalidateWslCache();
  platformMock.mockReturnValue('win32');
  spawnMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('wsl commands', () => {
  it('round-trips a distro and a linux path', () => {
    const command = formatWslCommand({
      distro: 'Ubuntu-24.04',
      linuxPath: '/home/me/.local/bin/agent',
    });

    expect(command).toBe('wsl://Ubuntu-24.04/home/me/.local/bin/agent');
    expect(parseWslCommand(command)).toEqual({
      distro: 'Ubuntu-24.04',
      linuxPath: '/home/me/.local/bin/agent',
    });
  });

  it('rejects anything that is not a wsl:// command', () => {
    expect(parseWslCommand('agent')).toBeUndefined();
    expect(parseWslCommand('C:\\tools\\agent.exe')).toBeUndefined();
    expect(parseWslCommand('wsl://Ubuntu')).toBeUndefined();
    expect(parseWslCommand('wsl:///home/me/agent')).toBeUndefined();
  });

  it('translates Windows paths into the distro', () => {
    expect(toWslPath('C:\\Users\\me\\project')).toBe('/mnt/c/Users/me/project');
    expect(toWslPath('D:/work')).toBe('/mnt/d/work');
    expect(toWslPath('\\\\wsl.localhost\\Ubuntu\\home\\me')).toBe('/home/me');
    expect(toWslPath('\\\\wsl$\\Ubuntu\\tmp\\x')).toBe('/tmp/x');
    expect(toWslPath('--model')).toBe('--model');
    expect(toWslPath('acp')).toBe('acp');
  });
});

describe('buildWslSpawnPlan', () => {
  const command = { distro: 'Ubuntu', linuxPath: '/home/me/.local/bin/agent' };

  it('runs the linux binary through wsl.exe with the login PATH and translated path args', () => {
    const plan = buildWslSpawnPlan(
      command,
      ['acp', '--mcp-config', 'C:\\Temp\\mcp.json', '--workspace=C:\\repo'],
      undefined,
      '/home/me/.nvm/versions/node/v22/bin:/usr/bin',
    );

    expect(plan.command).toMatch(/[\\/]System32[\\/]wsl\.exe$/);
    expect(plan.args).toEqual([
      '--distribution',
      'Ubuntu',
      '--exec',
      'env',
      // The binary's own folder first, ahead of the shell PATH.
      'PATH=/home/me/.local/bin:/home/me/.nvm/versions/node/v22/bin:/usr/bin',
      '/home/me/.local/bin/agent',
      'acp',
      '--mcp-config',
      '/mnt/c/Temp/mcp.json',
      '--workspace=/mnt/c/repo',
    ]);
  });

  it("puts an nvm CLI's folder on PATH once, and falls back to a default PATH", () => {
    const nvmCodex = { distro: 'Ubuntu', linuxPath: '/home/me/.nvm/versions/node/v22/bin/codex' };

    expect(buildWslSpawnPlan(nvmCodex, [], undefined, '/usr/bin').args.slice(3, 5)).toEqual([
      'env',
      'PATH=/home/me/.nvm/versions/node/v22/bin:/usr/bin',
    ]);
    expect(
      buildWslSpawnPlan(nvmCodex, [], undefined, '/home/me/.nvm/versions/node/v22/bin:/usr/bin')
        .args[4],
    ).toBe('PATH=/home/me/.nvm/versions/node/v22/bin:/usr/bin');
    expect(buildWslSpawnPlan(nvmCodex, [], undefined, undefined).args[4]).toBe(
      'PATH=/home/me/.nvm/versions/node/v22/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    );
  });

  it('forwards the variables the spawn site set through WSLENV, not argv', () => {
    vi.stubEnv('LOBEHUB_JWT', 'inherited-token');
    vi.stubEnv('HOMEPATH', '\\Users\\me');
    const env = {
      ...process.env,
      CUSTOM_FLAG: '1',
      HOME: 'C:\\Users\\me',
      PATH: 'C:\\Windows',
      WSLENV: 'EXISTING/p',
    };

    const plan = buildWslSpawnPlan(command, [], env, undefined);
    const forwarded = plan.env!.WSLENV!.split(':');

    expect(forwarded).toContain('EXISTING/p');
    expect(forwarded).toContain('CUSTOM_FLAG/u');
    expect(forwarded).toContain('LOBEHUB_JWT/u');
    expect(forwarded.some((entry) => /^(?:HOME|PATH|HOMEPATH)\//i.test(entry))).toBe(false);
    expect(plan.args.join(' ')).not.toContain('inherited-token');
  });
});

describe('probe output', () => {
  it('reads the PATH and absolute command paths, skipping banners and aliases', () => {
    const probe = parseWslProbeOutput(
      probeOutput([
        '__LOBEHUB_WSL_PATH__=/home/me/.local/bin:/usr/bin',
        '__LOBEHUB_WSL_CMD__=agent=/home/me/.local/bin/agent',
        '__LOBEHUB_WSL_CMD__=claude=alias claude=~/.claude/local/claude',
        '__LOBEHUB_WSL_CMD__=dsh=/home/me/.nvm/versions/node/v22/bin/dsh',
      ]),
    );

    expect(probe.pathEnv).toBe('/home/me/.local/bin:/usr/bin');
    expect([...probe.commands]).toEqual([
      ['agent', ['/home/me/.local/bin/agent']],
      ['dsh', ['/home/me/.nvm/versions/node/v22/bin/dsh']],
    ]);
  });

  it("keeps every location of a command in order, without Windows' own shims", () => {
    const probe = parseWslProbeOutput(
      probeOutput([
        // WSL appends Windows' PATH: Windows npm's sh shim isn't a Linux CLI.
        '__LOBEHUB_WSL_CMD__=codex=/mnt/c/Users/me/AppData/Roaming/npm/codex',
        '__LOBEHUB_WSL_CMD__=codex=/home/me/.nvm/versions/node/v22.3.0/bin/codex',
        '__LOBEHUB_WSL_CMD__=codex=/home/me/.nvm/versions/node/v22.3.0/bin/codex',
        '__LOBEHUB_WSL_CMD__=codex=/home/me/.nvm/versions/node/v18.20.0/bin/codex',
      ]),
    );

    expect(probe.commands.get('codex')).toEqual([
      '/home/me/.nvm/versions/node/v22.3.0/bin/codex',
      '/home/me/.nvm/versions/node/v18.20.0/bin/codex',
    ]);
  });

  it('decodes the UTF-16 distro list of older wsl.exe builds and drops Docker Desktop', () => {
    const utf16 = Buffer.from('\uFEFFUbuntu\r\ndocker-desktop\r\nDebian\r\n', 'utf16le');

    expect(parseWslDistroList(decodeWslOutput(utf16))).toEqual(['Ubuntu', 'Debian']);
    expect(parseWslDistroList(decodeWslOutput(Buffer.from('Ubuntu\n')))).toEqual(['Ubuntu']);
  });
});

describe('findWslCommandCandidates', () => {
  it('finds the command in every distro that has it, default distro first', async () => {
    const runs = fakeWsl((args) => {
      if (args[0] === '--list') return { stdout: 'Ubuntu\nDebian\n' };
      if (args[1] === 'Ubuntu') {
        return {
          stdout: probeOutput([
            '__LOBEHUB_WSL_PATH__=/home/me/bin:/usr/bin',
            '__LOBEHUB_WSL_CMD__=agent=/home/me/.local/bin/agent',
          ]),
        };
      }
      return { stdout: probeOutput(['__LOBEHUB_WSL_PATH__=/usr/bin']) };
    });

    await expect(findWslCommandCandidates('agent')).resolves.toEqual([
      'wsl://Ubuntu/home/me/.local/bin/agent',
    ]);
    // The probe script goes in over stdin, so Windows quoting never touches it.
    const probe = runs.find((run) => run.args[1] === 'Ubuntu')!;
    expect(probe.args.slice(0, 6)).toEqual([
      '--distribution',
      'Ubuntu',
      '--exec',
      'sh',
      '-s',
      '--',
    ]);
    expect(probe.args).toEqual(
      expect.arrayContaining([
        'agent',
        'dsh',
        'cursor-agent',
        'qoder',
        'openclaw',
        'hermes',
        WSL_NOTIFY_COMMAND,
      ]),
    );
    expect(probe.input).toContain('-ilc');
    // A plain login shell and the install folders back the interactive shell up.
    expect(probe.input).toContain('sh -lc');
    expect(probe.input).toContain('/versions/node');
    // One probe per distro answers every command and the spawn-time PATH.
    await findWslCommandCandidates('dsh');
    await expect(getWslPathEnv('Ubuntu')).resolves.toBe('/home/me/bin:/usr/bin');
    expect(getSettledWslPathEnv('Ubuntu')).toBe('/home/me/bin:/usr/bin');
    expect(runs).toHaveLength(3);
  });

  it('finds nothing without WSL, and never asks off Windows', async () => {
    fakeWsl(() => ({ code: 1 }));
    await expect(findWslCommandCandidates('agent')).resolves.toEqual([]);

    platformMock.mockReturnValue('darwin');
    spawnMock.mockReset();
    await expect(findWslCommandCandidates('agent')).resolves.toEqual([]);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('returns every location of the command, so a broken first one has a fallback', async () => {
    fakeWsl((args) =>
      args[0] === '--list'
        ? { stdout: 'Ubuntu\n' }
        : {
            stdout: probeOutput([
              '__LOBEHUB_WSL_CMD__=codex=/usr/local/bin/codex',
              '__LOBEHUB_WSL_CMD__=codex=/home/me/.nvm/versions/node/v22.3.0/bin/codex',
            ]),
          },
    );

    await expect(findWslCommandCandidates('codex')).resolves.toEqual([
      'wsl://Ubuntu/usr/local/bin/codex',
      'wsl://Ubuntu/home/me/.nvm/versions/node/v22.3.0/bin/codex',
    ]);
  });

  it('asks for the distro list again after wsl.exe failed to answer it', async () => {
    let listed = 0;
    fakeWsl((args) => {
      if (args[0] === '--list') {
        listed += 1;
        // WSL's service still starting after a reboot.
        return listed === 1 ? { code: 1 } : { stdout: 'Ubuntu\n' };
      }
      return { stdout: probeOutput(['__LOBEHUB_WSL_CMD__=agent=/usr/local/bin/agent']) };
    });

    await expect(findWslCommandCandidates('agent')).resolves.toEqual([]);
    await expect(findWslCommandCandidates('agent')).resolves.toEqual([
      'wsl://Ubuntu/usr/local/bin/agent',
    ]);
  });

  it('retries a distro whose probe failed instead of pinning the failure', async () => {
    let attempt = 0;
    fakeWsl((args) => {
      if (args[0] === '--list') return { stdout: 'Ubuntu\n' };
      attempt += 1;
      return attempt === 1
        ? { code: 1 }
        : { stdout: probeOutput(['__LOBEHUB_WSL_CMD__=agent=/usr/local/bin/agent']) };
    });

    await expect(findWslCommandCandidates('agent')).resolves.toEqual([]);
    await expect(findWslCommandCandidates('agent')).resolves.toEqual([
      'wsl://Ubuntu/usr/local/bin/agent',
    ]);
  });
});

describe('findWslCommandCandidates scope', () => {
  const twoDistros = () =>
    fakeWsl((args) => {
      if (args[0] === '--list') {
        // Ubuntu is installed but stopped; only Debian is running.
        return { stdout: args.includes('--running') ? 'Debian\n' : 'Ubuntu\nDebian\n' };
      }
      return { stdout: probeOutput([`__LOBEHUB_WSL_CMD__=agent=/opt/${args[1]}/agent`]) };
    });
  const probesOf = (runs: FakeWslRun[], distro: string) =>
    runs.filter((run) => run.args[0] === '--distribution' && run.args[1] === distro);

  it('never boots a stopped distro when only running distros may be probed', async () => {
    const runs = twoDistros();

    await expect(findWslCommandCandidates('agent', { scope: 'running' })).resolves.toEqual([
      'wsl://Debian/opt/Debian/agent',
    ]);
    expect(probesOf(runs, 'Ubuntu')).toHaveLength(0);
  });

  it('does not return a cached stopped distro for validation', async () => {
    const runs = twoDistros();

    await findWslCommandCandidates('agent');
    await expect(findWslCommandCandidates('agent', { scope: 'running' })).resolves.toEqual([
      'wsl://Debian/opt/Debian/agent',
    ]);
    expect(probesOf(runs, 'Ubuntu')).toHaveLength(1);
  });

  it('refreshes the running snapshot on a passive scan but reuses prior probes', async () => {
    let running = 'Debian\n';
    const runs = fakeWsl((args) =>
      args[0] === '--list'
        ? { stdout: running }
        : { stdout: probeOutput([`__LOBEHUB_WSL_CMD__=agent=/opt/${args[1]}/agent`]) },
    );

    await expect(findWslCommandCandidates('agent', { scope: 'running' })).resolves.toEqual([
      'wsl://Debian/opt/Debian/agent',
    ]);
    // Concurrent/collateral agent probes share one snapshot.
    await findWslCommandCandidates('codex', { scope: 'running' });
    expect(runs.filter((run) => run.args.includes('--running'))).toHaveLength(1);

    running = 'Debian\nUbuntu\n';
    invalidateLoginShellPathCache({ keepWslCache: true });
    await expect(findWslCommandCandidates('agent', { scope: 'running' })).resolves.toEqual([
      'wsl://Debian/opt/Debian/agent',
      'wsl://Ubuntu/opt/Ubuntu/agent',
    ]);
    expect(probesOf(runs, 'Debian')).toHaveLength(1);
    expect(probesOf(runs, 'Ubuntu')).toHaveLength(1);

    running = 'Ubuntu\n';
    invalidateLoginShellPathCache({ keepWslCache: true });
    await expect(findWslCommandCandidates('agent', { scope: 'running' })).resolves.toEqual([
      'wsl://Ubuntu/opt/Ubuntu/agent',
    ]);
    expect(probesOf(runs, 'Debian')).toHaveLength(1);
    expect(probesOf(runs, 'Ubuntu')).toHaveLength(1);
  });

  it('probes nothing when no distro is running', async () => {
    const runs = fakeWsl((args) =>
      args.includes('--running')
        ? // wsl.exe exits non-zero when nothing runs.
          { code: 1 }
        : args[0] === '--list'
          ? { stdout: 'Ubuntu\n' }
          : { stdout: probeOutput(['__LOBEHUB_WSL_CMD__=agent=/usr/bin/agent']) },
    );

    await expect(findWslCommandCandidates('agent', { scope: 'running' })).resolves.toEqual([]);
    expect(probesOf(runs, 'Ubuntu')).toHaveLength(0);
  });

  it('keeps WSL knowledge across a PATH refresh, and drops it on a full one', async () => {
    const runs = twoDistros();

    await findWslCommandCandidates('agent');
    invalidateLoginShellPathCache({ keepWslCache: true });
    await findWslCommandCandidates('agent');
    expect(probesOf(runs, 'Ubuntu')).toHaveLength(1);

    invalidateLoginShellPathCache();
    await findWslCommandCandidates('agent');
    expect(probesOf(runs, 'Ubuntu')).toHaveLength(2);
  });
});
