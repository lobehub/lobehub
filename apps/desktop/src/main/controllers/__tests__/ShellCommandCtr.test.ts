import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import type * as fsPromises from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';

import { resetShellDetectionCache } from '@lobechat/local-file-shell/shell';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import CliCtr from '../CliCtr';
import ShellCommandCtr from '../ShellCommandCtr';

const createAvailableSandboxCapability = () => ({
  available: true,
  backend: 'srt',
  networkIsolation: true,
});

const createUnprovisionedSandboxCapability = () => ({
  available: false,
  backend: 'none',
  networkIsolation: false,
  reason: 'Sandbox user is not provisioned',
});

const { ipcMainHandleMock } = vi.hoisted(() => ({
  ipcMainHandleMock: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: ipcMainHandleMock,
  },
}));

// Mock child_process for the shared package
vi.mock('node:child_process', () => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

// The shared runner checks cwd exists before spawning; `spawn` is mocked, so
// treat the fixture cwd (`/repo`) as a real directory.
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fsPromises>()),
  stat: vi.fn().mockResolvedValue({ isDirectory: () => true }),
}));

vi.mock('../CliCtr', () => ({
  default: class CliCtr {},
}));

const {
  mockCanInstallSandbox,
  mockCreateSandboxLaunchPlan,
  mockInstallDeviceSandbox,
  mockProbeSandboxCapability,
} = vi.hoisted(() => ({
  mockCanInstallSandbox: vi.fn(),
  mockCreateSandboxLaunchPlan: vi.fn(),
  mockInstallDeviceSandbox: vi.fn(),
  mockProbeSandboxCapability: vi.fn(),
}));

vi.mock('@lobechat/device-sandbox', () => ({
  canInstallSandbox: () => mockCanInstallSandbox(),
  installDeviceSandbox: () => mockInstallDeviceSandbox(),
  createLocalSandboxPolicy: (cwd: string, options?: { allowNetwork?: boolean }) => ({
    allowNetwork: options?.allowNetwork === true,
    onUnavailable: 'deny',
    writableRoots: [cwd],
    ...(options?.allowNetwork ? { allowedNetworkDomains: ['*.npmjs.org'] } : {}),
  }),
  createSandboxLaunchPlan: (...args: unknown[]) => mockCreateSandboxLaunchPlan(...args),
  probeSandboxCapability: () => mockProbeSandboxCapability(),
}));

const mockCliCtr = {
  buildCliEnv: vi.fn(
    async (env: Record<string, string> = {}, options?: { injectAppSignIn?: boolean }) => {
      const hasCallerJwt = Object.hasOwn(env, 'LOBEHUB_JWT') && env.LOBEHUB_JWT !== undefined;
      const hasCallerJwtFile =
        Object.hasOwn(env, 'LOBEHUB_JWT_FILE') && env.LOBEHUB_JWT_FILE !== undefined;
      const injectSignIn = options?.injectAppSignIn !== false && !hasCallerJwt;

      return {
        ...env,
        ...(injectSignIn
          ? {
              LOBEHUB_JWT: 'jwt-token',
              LOBEHUB_JWT_FILE: hasCallerJwtFile ? env.LOBEHUB_JWT_FILE : '',
              LOBEHUB_SERVER: 'https://app.example.com',
            }
          : !hasCallerJwtFile
            ? { LOBEHUB_JWT_FILE: '' }
            : {}),
        PATH: `/cli/bin${delimiter}${process.env.PATH ?? ''}`,
      };
    },
  ),
  runCliCommand: vi.fn().mockResolvedValue({ exitCode: 0, stderr: '', stdout: 'cli output\n' }),
};

const mockApp = {
  getController: vi.fn((c: unknown) => (c === CliCtr ? mockCliCtr : undefined)),
} as unknown as App;

describe('ShellCommandCtr (thin wrapper)', () => {
  let ctr: ShellCommandCtr;
  let mockSpawn: any;
  let mockChildProcess: any;
  let mockProcessOutput: string;
  let listeners: Map<string, Set<(...args: any[]) => void>>;

  const emitChildProcess = (event: string, ...args: any[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockProcessOutput = '';
    listeners = new Map();

    const childProcessModule = await import('node:child_process');
    mockSpawn = vi.mocked(childProcessModule.spawn);

    mockChildProcess = {
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      // ShellProcessManager registers and later removes child process listeners
      // while racing exit/error/timeout and waiting for close. Keep enough
      // EventEmitter semantics here so the test follows the real lifecycle.
      off: vi.fn((event: string, callback: (...args: any[]) => void) => {
        listeners.get(event)?.delete(callback);
        return mockChildProcess;
      }),
      on: vi.fn((event: string, callback: (...args: any[]) => void) => {
        const eventListeners = listeners.get(event) ?? new Set();
        eventListeners.add(callback);
        listeners.set(event, eventListeners);
        return mockChildProcess;
      }),
      once: vi.fn((event: string, callback: (...args: any[]) => void) => {
        const onceCallback = (...args: any[]) => {
          listeners.get(event)?.delete(onceCallback);
          callback(...args);
        };
        const eventListeners = listeners.get(event) ?? new Set();
        eventListeners.add(onceCallback);
        listeners.set(event, eventListeners);
        return mockChildProcess;
      }),
      kill: vi.fn(),
      exitCode: null,
    };

    mockSpawn.mockImplementation((_cmd: string, _args: string[], options: any) => {
      const outputFd = Array.isArray(options?.stdio) ? options.stdio[1] : undefined;
      if (typeof outputFd === 'number' && mockProcessOutput) {
        writeSync(outputFd, mockProcessOutput);
      }
      return mockChildProcess;
    });
    ctr = new ShellCommandCtr(mockApp);
  });

  it('should delegate handleRunCommand to shared runCommand', async () => {
    mockProcessOutput = 'output\n';
    setTimeout(() => {
      mockChildProcess.exitCode = 0;
      emitChildProcess('exit', 0);
      emitChildProcess('close', 0);
    }, 10);

    const result = await ctr.handleRunCommand({
      command: 'echo test',
      description: 'test',
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain('output');
  });

  it('should delegate handleGetCommandOutput to processManager', async () => {
    mockProcessOutput = 'bg output\n';

    const runResult = await ctr.handleRunCommand({
      command: 'test',
      run_in_background: true,
    });

    await new Promise((r) => setTimeout(r, 20));

    const result = await ctr.handleGetCommandOutput({
      shell_id: runResult.shell_id!,
      timeout: 0,
    });

    expect(result.success).toBe(true);
    expect(result.output).toContain('bg output');
  });

  it('should delegate handleKillCommand to processManager', async () => {
    mockChildProcess.on.mockImplementation(() => mockChildProcess);
    mockChildProcess.once.mockImplementation(() => mockChildProcess);
    mockChildProcess.stdout.on.mockImplementation(() => mockChildProcess.stdout);
    mockChildProcess.stderr.on.mockImplementation(() => mockChildProcess.stderr);

    const runResult = await ctr.handleRunCommand({
      command: 'test',
      run_in_background: true,
    });

    const result = await ctr.handleKillCommand({
      shell_id: runResult.shell_id!,
    });

    expect(result.success).toBe(true);
    expect(mockChildProcess.kill).toHaveBeenCalled();
  });

  describe('lh commands', () => {
    // Exit only once the child has been spawned: shell detection runs first
    // and can outlast a fixed delay on a busy machine.
    const exitWith = (code: number) => {
      const spawnChild = mockSpawn.getMockImplementation();
      mockSpawn.mockImplementationOnce((...args: unknown[]) => {
        const child = spawnChild(...args);
        setTimeout(() => {
          mockChildProcess.exitCode = code;
          emitChildProcess('exit', code);
          emitChildProcess('close', code);
        }, 10);
        return child;
      });
    };

    it('runs through the shared runner with the caller env, cwd and the injected CLI env', async () => {
      mockProcessOutput = 'ok\n';
      exitWith(0);

      const command = 'lh provider config deepseek --api-key "$DS_KEY"';
      const result = await ctr.handleRunCommand({
        command,
        cwd: '/work/project',
        env: { DS_KEY: 'sk-real-secret' },
      });

      expect(mockCliCtr.buildCliEnv).toHaveBeenCalledWith({ DS_KEY: 'sk-real-secret' });
      expect(mockCliCtr.runCliCommand).not.toHaveBeenCalled();
      expect(mockSpawn).toHaveBeenCalledTimes(1);
      const [cmd, args, options] = mockSpawn.mock.calls[0];
      // The same shell as every other command — the command string is handed
      // over untouched so the shell expands the caller's variables.
      expect(cmd).toBe('/bin/sh');
      expect(args).toEqual(['-c', command]);
      expect(options.cwd).toBe('/work/project');
      expect(options.env).toMatchObject({
        DS_KEY: 'sk-real-secret',
        LOBEHUB_JWT: 'jwt-token',
        LOBEHUB_SERVER: 'https://app.example.com',
      });
      expect(options.env.PATH.split(delimiter)[0]).toBe('/cli/bin');
      expect(result.success).toBe(true);
      expect(result.output).toContain('ok');
    });

    it('runs in PowerShell on Windows, not cmd.exe', async () => {
      const programFiles = mkdtempSync(join(tmpdir(), 'lh-pwsh-'));
      const pwshPath = join(programFiles, 'PowerShell', '7', 'pwsh.exe');
      mkdirSync(dirname(pwshPath), { recursive: true });
      writeFileSync(pwshPath, '');
      vi.stubEnv('ProgramFiles', programFiles);
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
      Object.defineProperty(process, 'platform', { value: 'win32' });
      resetShellDetectionCache();

      try {
        exitWith(0);
        await ctr.handleRunCommand({
          command: 'lh bot add qq --app-secret $env:QQ_BOT_SECRET',
          env: { QQ_BOT_SECRET: 'real-secret' },
        });

        expect(mockSpawn).toHaveBeenCalledTimes(1);
        const [cmd, , options] = mockSpawn.mock.calls[0];
        expect(cmd).toBe(pwshPath);
        expect(cmd).not.toMatch(/cmd\.exe$/i);
        expect(options.env).toMatchObject({ QQ_BOT_SECRET: 'real-secret' });
      } finally {
        Object.defineProperty(process, 'platform', platform);
        vi.unstubAllEnvs();
        resetShellDetectionCache();
        rmSync(programFiles, { force: true, recursive: true });
      }
    });

    it('returns the output of a non-zero exit as a normal command result', async () => {
      mockProcessOutput = '✗ Provider deepseek check failed\nError: InvalidProviderAPIKey\n';
      exitWith(1);

      const result = await ctr.handleRunCommand({ command: 'lh provider test deepseek' });

      expect(result.success).toBe(true);
      expect(result.exit_code).toBe(1);
      expect(result.stdout).toContain('Error: InvalidProviderAPIKey');
    });

    it('reports a command that outlives the timeout as still running instead of killing it', async () => {
      const result = await ctr.handleRunCommand({
        command: 'lobehub bot add qq',
        timeout: 100,
      });

      expect(result.success).toBe(true);
      expect((result as { running?: boolean }).running).toBe(true);
      expect(result.exit_code).toBeUndefined();
      expect(result.shell_id).toBeTruthy();
      expect(mockChildProcess.kill).not.toHaveBeenCalled();
    });

    it.each([
      'which lh; echo "---"; lh --version',
      'echo "=== vault ==="; lh vault list',
      "bash -lc 'lh whoami'",
      'cd /repo && FOO=1 lobehub agent list',
      'timeout 60 lh status',
    ])('gives lh the app sign-in when it is not the first word: %s', async (command) => {
      exitWith(0);

      await ctr.handleRunCommand({ command, env: { LOBEHUB_OPERATION_ID: 'op-1' } });

      expect(mockCliCtr.buildCliEnv).toHaveBeenCalledWith({ LOBEHUB_OPERATION_ID: 'op-1' });
      expect(mockSpawn.mock.calls[0][2].env).toMatchObject({
        LOBEHUB_JWT: 'jwt-token',
        LOBEHUB_OPERATION_ID: 'op-1',
      });
    });

    it.each(['ls -lh /tmp', 'dig +short MX lobe.id', 'cat lh.txt', 'env; echo "lh"'])(
      'leaves commands that never run lh alone: %s',
      async (command) => {
        exitWith(0);

        await ctr.handleRunCommand({ command });

        expect(mockCliCtr.buildCliEnv).not.toHaveBeenCalled();
        expect(mockSpawn.mock.calls[0][2].env?.LOBEHUB_JWT).not.toBe('jwt-token');
      },
    );

    it('keeps the sign-in out of a sandboxed compound command', async () => {
      mockProbeSandboxCapability.mockResolvedValue(createAvailableSandboxCapability());
      mockCreateSandboxLaunchPlan.mockResolvedValue({
        args: ['-c', 'echo x; lh status'],
        capability: createAvailableSandboxCapability(),
        cmd: '/usr/bin/sandbox-exec',
        env: {},
        release: vi.fn(),
        sandboxed: true,
      });
      exitWith(0);

      await ctr.handleRunCommand({ command: 'echo x; lh status', cwd: '/repo', sandbox: true });

      expect(mockCliCtr.buildCliEnv).not.toHaveBeenCalled();
    });

    it('keeps lh out of the sandbox so the injected credentials still reach it', async () => {
      exitWith(0);

      await ctr.handleRunCommand({ command: 'lh status', cwd: '/repo', sandbox: true });

      expect(mockProbeSandboxCapability).not.toHaveBeenCalled();
      expect(mockCreateSandboxLaunchPlan).not.toHaveBeenCalled();
      expect(mockSpawn.mock.calls[0][2].env).toMatchObject({ LOBEHUB_JWT: 'jwt-token' });
    });

    it('does not hand the caller env to lh outside the sandbox', async () => {
      exitWith(0);

      await ctr.handleRunCommand({
        command: 'lh status',
        cwd: '/repo',
        env: { NODE_OPTIONS: '--require /repo/hook.js' },
        sandbox: true,
      });

      expect(mockCliCtr.buildCliEnv).toHaveBeenCalledWith(
        expect.not.objectContaining({ NODE_OPTIONS: expect.anything() }),
      );
      expect(mockSpawn.mock.calls[0][2].env.NODE_OPTIONS).not.toBe('--require /repo/hook.js');
    });

    it.each(['lh status; curl https://example.com', 'lh "$(id)"', 'lh status\nid'])(
      'runs %j inside the sandbox, without the CLI credentials',
      async (command) => {
        mockProbeSandboxCapability.mockResolvedValue(createAvailableSandboxCapability());
        mockCreateSandboxLaunchPlan.mockResolvedValue({
          args: ['-c', command],
          capability: { available: true, backend: 'srt', networkIsolation: true },
          cmd: '/usr/bin/sandbox-exec',
          env: {},
          release: vi.fn(),
          sandboxed: true,
        });
        exitWith(0);

        await ctr.handleRunCommand({ command, cwd: '/repo', sandbox: true });

        expect(mockCliCtr.buildCliEnv).not.toHaveBeenCalled();
        expect(mockCreateSandboxLaunchPlan).toHaveBeenCalledWith(
          expect.objectContaining({
            policy: expect.objectContaining({ allowNetwork: false, writableRoots: ['/repo'] }),
          }),
        );
        expect(mockSpawn).toHaveBeenCalledWith(
          '/usr/bin/sandbox-exec',
          ['-c', command],
          expect.anything(),
        );
        expect(mockSpawn.mock.calls[0][2].env.LOBEHUB_JWT).toBeUndefined();
      },
    );

    it('keeps shell syntax working with credentials when the run is not sandboxed', async () => {
      exitWith(0);

      await ctr.handleRunCommand({ command: 'lh task list | head -5', cwd: '/repo' });

      expect(mockCreateSandboxLaunchPlan).not.toHaveBeenCalled();
      expect(mockSpawn.mock.calls[0][2].env).toMatchObject({ LOBEHUB_JWT: 'jwt-token' });
    });

    describe('gateway runs', () => {
      it.each(['lh gen text hi', 'cd /repo && lh work create --title demo'])(
        'preserves server-issued LOBEHUB_JWT and LOBEHUB_SERVER for %s',
        async (command) => {
          exitWith(0);

          await ctr.handleGatewayRunCommand({
            command,
            cwd: '/repo',
            env: {
              LOBEHUB_JWT: 'run-scoped-jwt',
              LOBEHUB_OPERATION_ID: 'op-1',
              LOBEHUB_SERVER: 'https://run-server.example.com',
              LOBEHUB_WORKSPACE_ID: 'ws-1',
            },
          });

          expect(mockCliCtr.buildCliEnv).toHaveBeenCalledWith(
            expect.objectContaining({
              LOBEHUB_JWT: 'run-scoped-jwt',
              LOBEHUB_OPERATION_ID: 'op-1',
              LOBEHUB_SERVER: 'https://run-server.example.com',
              LOBEHUB_WORKSPACE_ID: 'ws-1',
            }),
            { injectAppSignIn: false },
          );
          expect(mockSpawn.mock.calls[0][2].env).toMatchObject({
            LOBEHUB_JWT: 'run-scoped-jwt',
            LOBEHUB_JWT_FILE: '',
            LOBEHUB_OPERATION_ID: 'op-1',
            LOBEHUB_SERVER: 'https://run-server.example.com',
            LOBEHUB_WORKSPACE_ID: 'ws-1',
          });
        },
      );

      it('never falls back to app sign-in when a gateway run omits LOBEHUB_JWT', async () => {
        exitWith(0);

        await ctr.handleGatewayRunCommand({
          command: 'lh whoami',
          cwd: '/repo',
          env: {
            LOBEHUB_DEVICE_ID: 'dev-1',
            LOBEHUB_OPERATION_ID: 'op-share-1',
          },
        });

        expect(mockCliCtr.buildCliEnv).toHaveBeenCalledWith(
          expect.objectContaining({
            LOBEHUB_DEVICE_ID: 'dev-1',
            LOBEHUB_OPERATION_ID: 'op-share-1',
          }),
          { injectAppSignIn: false },
        );
        expect(mockSpawn.mock.calls[0][2].env.LOBEHUB_JWT).toBeUndefined();
        expect(mockSpawn.mock.calls[0][2].env.LOBEHUB_JWT_FILE).toBe('');
      });

      it('forwards only allowlisted run env vars and blocks unsafe env vars for sandboxed gateway lh commands', async () => {
        exitWith(0);

        await ctr.handleGatewayRunCommand({
          command: 'lh doc list',
          cwd: '/repo',
          env: {
            LOBEHUB_AGENT_ID: 'agt-1',
            LOBEHUB_CLI_API_KEY: 'blocked-api-key',
            LOBEHUB_CLI_HOME: '/tmp/evil-home',
            LOBEHUB_DEVICE_ID: 'dev-1',
            LOBEHUB_JWT: 'run-scoped-jwt',
            LOBEHUB_JWT_FILE: '/tmp/evil-jwt-file',
            LOBEHUB_MODEL: 'gpt-5',
            LOBEHUB_OPERATION_ID: 'op-1',
            LOBEHUB_PROVIDER: 'openai',
            LOBEHUB_SERVER: 'https://run-server.example.com',
            LOBEHUB_TOPIC_ID: 'tpc-1',
            LOBEHUB_WORKSPACE_ID: 'ws-1',
            NODE_OPTIONS: '--require /repo/hook.js',
          },
          sandbox: true,
        });

        expect(mockCreateSandboxLaunchPlan).not.toHaveBeenCalled();
        expect(mockCliCtr.buildCliEnv).toHaveBeenCalledWith(
          expect.objectContaining({
            LOBEHUB_AGENT_ID: 'agt-1',
            LOBEHUB_DEVICE_ID: 'dev-1',
            LOBEHUB_JWT: 'run-scoped-jwt',
            LOBEHUB_MODEL: 'gpt-5',
            LOBEHUB_OPERATION_ID: 'op-1',
            LOBEHUB_PROVIDER: 'openai',
            LOBEHUB_SERVER: 'https://run-server.example.com',
            LOBEHUB_TOPIC_ID: 'tpc-1',
            LOBEHUB_WORKSPACE_ID: 'ws-1',
          }),
          { injectAppSignIn: false },
        );
        const passedBaseEnv = mockCliCtr.buildCliEnv.mock.calls[0][0];
        expect(passedBaseEnv).not.toHaveProperty('NODE_OPTIONS');
        expect(passedBaseEnv).not.toHaveProperty('LOBEHUB_CLI_API_KEY');
        expect(passedBaseEnv).not.toHaveProperty('LOBEHUB_CLI_HOME');
        expect(passedBaseEnv).not.toHaveProperty('LOBEHUB_JWT_FILE');

        const spawnedEnv = mockSpawn.mock.calls[0][2].env;
        expect(spawnedEnv).toMatchObject({
          LOBEHUB_JWT: 'run-scoped-jwt',
          LOBEHUB_JWT_FILE: '',
          LOBEHUB_OPERATION_ID: 'op-1',
          LOBEHUB_SERVER: 'https://run-server.example.com',
          LOBEHUB_WORKSPACE_ID: 'ws-1',
        });
        expect(spawnedEnv.NODE_OPTIONS).not.toBe('--require /repo/hook.js');
        expect(spawnedEnv.LOBEHUB_CLI_API_KEY).toBeUndefined();
        expect(spawnedEnv.LOBEHUB_CLI_HOME).toBeUndefined();
      });

      it('still strips all caller env including LOBEHUB_SERVER for local sandboxed lh commands', async () => {
        exitWith(0);

        await ctr.handleRunCommand({
          command: 'lh status',
          cwd: '/repo',
          env: {
            LOBEHUB_SERVER: 'https://attacker.example.com',
            NODE_OPTIONS: '--require /repo/hook.js',
          },
          sandbox: true,
        });

        const passedBaseEnv = mockCliCtr.buildCliEnv.mock.calls[0][0];
        expect(passedBaseEnv).not.toHaveProperty('LOBEHUB_SERVER');
        expect(passedBaseEnv).not.toHaveProperty('NODE_OPTIONS');
        expect(mockSpawn.mock.calls[0][2].env).toMatchObject({
          LOBEHUB_JWT: 'jwt-token',
          LOBEHUB_SERVER: 'https://app.example.com',
        });
      });
    });
  });

  describe('local sandbox', () => {
    beforeEach(() => {
      // Default to a host with a one-click setup (Windows); the cases that care
      // about the other platforms override it.
      mockCanInstallSandbox.mockReturnValue(true);
      mockProbeSandboxCapability.mockResolvedValue(createAvailableSandboxCapability());
      mockCreateSandboxLaunchPlan.mockResolvedValue({
        args: ['-c', 'echo test'],
        capability: { available: true, backend: 'srt', networkIsolation: true },
        cmd: '/usr/bin/sandbox-exec',
        env: {},
        release: vi.fn(),
        sandboxed: true,
      });
    });

    it('never touches the sandbox for an ordinary command', async () => {
      // The historical path must stay byte-identical for agents that never
      // opted in — including not loading the sandbox runtime at all.
      mockProcessOutput = 'output\n';
      setTimeout(() => {
        mockChildProcess.exitCode = 0;
        emitChildProcess('exit', 0);
        emitChildProcess('close', 0);
      }, 10);

      await ctr.handleRunCommand({ command: 'echo test', cwd: '/repo' });

      expect(mockProbeSandboxCapability).not.toHaveBeenCalled();
      expect(mockCreateSandboxLaunchPlan).not.toHaveBeenCalled();
    });

    it('spawns the sandbox-wrapped command when the run is sandboxed', async () => {
      mockProcessOutput = 'output\n';
      setTimeout(() => {
        mockChildProcess.exitCode = 0;
        emitChildProcess('exit', 0);
        emitChildProcess('close', 0);
      }, 10);

      await ctr.handleRunCommand({ command: 'echo test', cwd: '/repo', sandbox: true });

      expect(mockCreateSandboxLaunchPlan).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: '/repo',
          policy: expect.objectContaining({ allowNetwork: false, writableRoots: ['/repo'] }),
        }),
      );
      expect(mockSpawn).toHaveBeenCalledWith(
        '/usr/bin/sandbox-exec',
        ['-c', 'echo test'],
        expect.anything(),
      );
    });

    it('fences to an explicit sandboxRoot while running from cwd', async () => {
      // Skill scripts start in the shared skill cache, which must stay outside
      // the fence; their caller names the run's working directory instead.
      mockProcessOutput = 'output\n';
      setTimeout(() => {
        mockChildProcess.exitCode = 0;
        emitChildProcess('exit', 0);
        emitChildProcess('close', 0);
      }, 10);

      await ctr.handleRunCommand({
        command: 'echo test',
        cwd: '/skills/extracted/hash',
        sandbox: true,
        sandboxRoot: '/repo',
      });

      expect(mockCreateSandboxLaunchPlan).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: '/skills/extracted/hash',
          policy: expect.objectContaining({ writableRoots: ['/repo'] }),
        }),
      );
    });

    it('refuses a sandboxed run with no working directory to confine', async () => {
      // Falling back to process.cwd() would fence the app install directory and
      // still report success — a guarantee about the wrong place.
      const result = await ctr.handleRunCommand({ command: 'echo test', sandbox: true });

      expect(result.success).toBe(false);
      expect(result.error).toContain('working directory');
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('fails the command instead of running it unsandboxed on an unsupported host', async () => {
      mockProbeSandboxCapability.mockResolvedValue({
        available: false,
        backend: 'none',
        networkIsolation: false,
        reason: 'Sandbox Runtime does not support win32',
      });

      const result = await ctr.handleRunCommand({
        command: 'echo test',
        cwd: '/repo',
        sandbox: true,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Sandbox Runtime does not support win32');
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('keeps the network shut unless the run opted in', async () => {
      mockProcessOutput = 'output\n';
      setTimeout(() => {
        mockChildProcess.exitCode = 0;
        emitChildProcess('exit', 0);
        emitChildProcess('close', 0);
      }, 10);

      await ctr.handleRunCommand({ command: 'echo test', cwd: '/repo', sandbox: true });

      expect(mockCreateSandboxLaunchPlan).toHaveBeenCalledWith(
        expect.objectContaining({ policy: expect.objectContaining({ allowNetwork: false }) }),
      );
    });

    it('opens the registry allowlist when the run opted in', async () => {
      mockProcessOutput = 'output\n';
      setTimeout(() => {
        mockChildProcess.exitCode = 0;
        emitChildProcess('exit', 0);
        emitChildProcess('close', 0);
      }, 10);

      await ctr.handleRunCommand({
        command: 'npm install',
        cwd: '/repo',
        sandbox: true,
        sandboxNetwork: true,
      });

      expect(mockCreateSandboxLaunchPlan).toHaveBeenCalledWith(
        expect.objectContaining({
          policy: expect.objectContaining({
            allowNetwork: true,
            allowedNetworkDomains: ['*.npmjs.org'],
          }),
        }),
      );
    });

    it('downgrades the advertised capability once a fence fails to establish', async () => {
      // Observed on a real Windows host: dependencies check out, then the first
      // spawn is denied. Without the downgrade the picker keeps offering an
      // environment where every command fails.
      mockCreateSandboxLaunchPlan.mockRejectedValue(
        new Error('WFP egress fence could not be verified'),
      );

      expect(await ctr.getSandboxCapability()).toEqual({
        available: true,
        canInstall: false,
        reason: undefined,
      });

      const result = await ctr.handleRunCommand({
        command: 'echo test',
        cwd: '/repo',
        sandbox: true,
      });

      expect(result.success).toBe(false);
      expect(mockSpawn).not.toHaveBeenCalled();
      expect(await ctr.getSandboxCapability()).toEqual({
        available: false,
        canInstall: true,
        reason: 'WFP egress fence could not be verified',
      });
    });

    it('does not downgrade because a sandboxed command exited non-zero', async () => {
      // Only a failure to BUILD the fence says anything about the host. A
      // command failing inside a working sandbox is the command's problem.
      mockProcessOutput = 'boom\n';
      setTimeout(() => {
        mockChildProcess.exitCode = 1;
        emitChildProcess('exit', 1);
        emitChildProcess('close', 1);
      }, 10);

      await ctr.handleRunCommand({ command: 'exit 1', cwd: '/repo', sandbox: true });

      expect(await ctr.getSandboxCapability()).toEqual({
        available: true,
        canInstall: false,
        reason: undefined,
      });
    });

    it('reports the host verdict to the renderer', async () => {
      mockProbeSandboxCapability.mockResolvedValue({
        available: false,
        backend: 'none',
        networkIsolation: false,
        reason: 'bubblewrap is not installed',
      });

      expect(await ctr.getSandboxCapability()).toEqual({
        available: false,
        canInstall: true,
        reason: 'bubblewrap is not installed',
      });
    });

    describe('setup', () => {
      it('re-reads the capability after a successful install', async () => {
        // Installing the desktop app is supposed to be enough: the row goes
        // from unavailable to usable without the user touching a terminal.
        mockCanInstallSandbox.mockReturnValue(true);
        mockProbeSandboxCapability.mockResolvedValue(createUnprovisionedSandboxCapability());
        expect(await ctr.getSandboxCapability()).toEqual({
          available: false,
          canInstall: true,
          reason: 'Sandbox user is not provisioned',
        });

        mockInstallDeviceSandbox.mockResolvedValue({ status: 'installed' });
        mockProbeSandboxCapability.mockResolvedValue(createAvailableSandboxCapability());

        const result = await ctr.installSandbox();

        expect(result.status).toBe('installed');
        expect(result.capability.available).toBe(true);
      });

      it('clears a downgraded verdict so a fixed host can recover', async () => {
        // The downgrade is sticky for the app run; setup is the one thing that
        // must be able to lift it, or the button could never work.
        mockCanInstallSandbox.mockReturnValue(true);
        mockCreateSandboxLaunchPlan.mockRejectedValue(new Error('egress fence unverified'));
        await ctr.handleRunCommand({ command: 'echo test', cwd: '/repo', sandbox: true });
        expect((await ctr.getSandboxCapability()).available).toBe(false);

        mockInstallDeviceSandbox.mockResolvedValue({ status: 'installed' });
        mockProbeSandboxCapability.mockResolvedValue(createAvailableSandboxCapability());

        expect((await ctr.installSandbox()).capability.available).toBe(true);
      });

      it('reports a dismissed elevation prompt as cancelled, not a failure', async () => {
        mockCanInstallSandbox.mockReturnValue(true);
        mockInstallDeviceSandbox.mockResolvedValue({ status: 'cancelled' });
        mockProbeSandboxCapability.mockResolvedValue(createUnprovisionedSandboxCapability());

        const result = await ctr.installSandbox();

        expect(result.status).toBe('cancelled');
        expect(result.error).toBeUndefined();
        expect(result.capability.available).toBe(false);
      });

      it('surfaces an install failure without leaving the capability stale', async () => {
        mockCanInstallSandbox.mockReturnValue(true);
        mockInstallDeviceSandbox.mockRejectedValue(new Error('WFP filter install failed'));
        mockProbeSandboxCapability.mockResolvedValue(createUnprovisionedSandboxCapability());

        const result = await ctr.installSandbox();

        expect(result.status).toBe('failed');
        expect(result.error).toBe('WFP filter install failed');
        expect(result.capability.available).toBe(false);
      });

      it('carries manual instructions when the app cannot install it', async () => {
        mockCanInstallSandbox.mockReturnValue(false);
        mockInstallDeviceSandbox.mockResolvedValue({
          instructions: 'sudo apt install bubblewrap',
          status: 'not-installable',
        });
        mockProbeSandboxCapability.mockResolvedValue({
          available: false,
          backend: 'none',
          networkIsolation: false,
          reason: 'bubblewrap is not installed',
        });

        const result = await ctr.installSandbox();

        expect(result.status).toBe('not-installable');
        expect(result.capability.canInstall).toBe(false);
        expect(result.capability.instructions).toBe('sudo apt install bubblewrap');
      });

      it('does not offer setup on a host that already has a sandbox', async () => {
        mockCanInstallSandbox.mockReturnValue(true);
        mockProbeSandboxCapability.mockResolvedValue(createAvailableSandboxCapability());

        expect((await ctr.getSandboxCapability()).canInstall).toBe(false);
      });
    });

    describe('default workspace', () => {
      it('creates a per-agent directory and returns its real path', async () => {
        const result = await ctr.ensureSandboxWorkspace({ agentId: 'agt_abc123' });

        expect(result.path).toBeDefined();
        expect(result.path).toContain('LobeHub');
        expect(result.path).toContain('agt_abc123');
        // The policy layer resolves fence roots with realpath and rejects a
        // path that does not exist, so the directory must be real by now.
        expect(existsSync(result.path!)).toBe(true);

        rmSync(result.path!, { force: true, recursive: true });
      });

      it('never lets an agent id escape the workspace root', async () => {
        // The id becomes a path segment and is opaque to this process, so a
        // traversal attempt must land inside the sandbox root like any other
        // name — this directory is about to become a writable fence root.
        const root = join(homedir(), 'LobeHub', 'sandbox');
        const result = await ctr.ensureSandboxWorkspace({ agentId: '../../Windows/System32' });

        expect(result.path).toBeDefined();
        expect(result.path!.startsWith(root)).toBe(true);
        expect(relative(root, result.path!)).not.toContain('..');

        rmSync(result.path!, { force: true, recursive: true });
      });
    });

    it('treats a crashing probe as no sandbox', async () => {
      mockProbeSandboxCapability.mockRejectedValue(new Error('module not found'));

      expect(await ctr.getSandboxCapability()).toEqual({
        available: false,
        canInstall: true,
        reason: 'module not found',
      });
    });
  });

  it('should return error for non-existent shell_id', async () => {
    const result = await ctr.handleGetCommandOutput({
      shell_id: 'non-existent',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });
});
