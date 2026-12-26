import { writeSync } from 'node:fs';
import type * as fsPromises from 'node:fs/promises';

import { LocalSystemExecutionRuntime } from '@lobechat/tool-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import CliCtr from '../CliCtr';
import { createGatewayLocalSystemService } from '../gatewayLocalSystemService';
import type LocalFileCtr from '../LocalFileCtr';
import RemoteServerConfigCtr from '../RemoteServerConfigCtr';
import ShellCommandCtr from '../ShellCommandCtr';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('node:child_process', () => ({
  exec: vi.fn(),
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fsPromises>()),
  stat: vi.fn().mockResolvedValue({ isDirectory: () => true }),
}));

vi.mock('@/modules/cliEmbedding', () => ({
  getCliWrapperDir: () => '/app/userData/bin',
}));

const DESKTOP_OWNER_JWT = 'desktop-owner-full-oidc-jwt';
const DESKTOP_SERVER_URL = 'https://desktop-configured.example.com/';
const RUN_SCOPED_JWT = 'server-run-scoped-caller-act-jwt';
const RUN_SERVER_URL = 'https://server-dispatched.example.com';

describe('Gateway runCommand auth boundary (real ShellCommandCtr + CliCtr)', () => {
  let mockSpawn: any;
  let mockChildProcess: any;
  let listeners: Map<string, Set<(...args: any[]) => void>>;
  let mockRemoteCtr: {
    getAccessToken: ReturnType<typeof vi.fn>;
    getRemoteServerUrl: ReturnType<typeof vi.fn>;
  };
  let cliCtr: CliCtr;
  let shellCtr: ShellCommandCtr;
  let gatewayRuntime: LocalSystemExecutionRuntime;

  const emitChildProcess = (event: string, ...args: any[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    listeners = new Map();

    const childProcessModule = await import('node:child_process');
    mockSpawn = vi.mocked(childProcessModule.spawn);

    mockChildProcess = {
      exitCode: null,
      kill: vi.fn(),
      off: vi.fn((event: string, cb: (...args: any[]) => void) => {
        listeners.get(event)?.delete(cb);
        return mockChildProcess;
      }),
      on: vi.fn((event: string, cb: (...args: any[]) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
        return mockChildProcess;
      }),
      once: vi.fn((event: string, cb: (...args: any[]) => void) => {
        const onceCb = (...args: any[]) => {
          listeners.get(event)?.delete(onceCb);
          cb(...args);
        };
        const set = listeners.get(event) ?? new Set();
        set.add(onceCb);
        listeners.set(event, set);
        return mockChildProcess;
      }),
      stderr: { on: vi.fn() },
      stdout: { on: vi.fn() },
    };

    mockSpawn.mockImplementation((_cmd: string, _args: string[], options: any) => {
      const outputFd = Array.isArray(options?.stdio) ? options.stdio[1] : undefined;
      if (typeof outputFd === 'number') writeSync(outputFd, 'ok\n');
      setTimeout(() => {
        mockChildProcess.exitCode = 0;
        emitChildProcess('exit', 0);
        emitChildProcess('close', 0);
      }, 5);
      return mockChildProcess;
    });

    mockRemoteCtr = {
      getAccessToken: vi.fn().mockResolvedValue(DESKTOP_OWNER_JWT),
      getRemoteServerUrl: vi.fn().mockResolvedValue(DESKTOP_SERVER_URL),
    };

    const app = {
      getController: vi.fn((Ctr: unknown) => {
        if (Ctr === RemoteServerConfigCtr) return mockRemoteCtr;
        if (Ctr === CliCtr) return cliCtr;
        return undefined;
      }),
    } as unknown as App;

    cliCtr = new CliCtr(app);
    shellCtr = new ShellCommandCtr(app);
    gatewayRuntime = new LocalSystemExecutionRuntime(
      createGatewayLocalSystemService({} as LocalFileCtr, shellCtr),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(['lh gen text hi', 'cd /repo && lh work create --title demo'])(
    'preserves server run-scoped LOBEHUB_JWT and LOBEHUB_SERVER for gateway command: %s',
    async (command) => {
      vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor/jwt');

      await gatewayRuntime.executeToolCall(
        'runCommand',
        {
          command,
          cwd: '/repo',
          env: {
            LOBEHUB_DEVICE_ID: 'dev-1',
            LOBEHUB_JWT: RUN_SCOPED_JWT,
            LOBEHUB_OPERATION_ID: 'op-1',
            LOBEHUB_SERVER: RUN_SERVER_URL,
            LOBEHUB_WORKSPACE_ID: 'ws-1',
          },
        },
        { trustArgsCwd: true },
      );

      expect(mockSpawn).toHaveBeenCalledTimes(1);
      const spawnedEnv = mockSpawn.mock.calls[0][2].env;
      expect(spawnedEnv).toMatchObject({
        LOBEHUB_DEVICE_ID: 'dev-1',
        LOBEHUB_JWT: RUN_SCOPED_JWT,
        LOBEHUB_JWT_FILE: '',
        LOBEHUB_OPERATION_ID: 'op-1',
        LOBEHUB_SERVER: RUN_SERVER_URL,
        LOBEHUB_WORKSPACE_ID: 'ws-1',
      });
      expect(spawnedEnv.PATH ?? spawnedEnv.Path).toContain('/app/userData/bin');
      expect(mockRemoteCtr.getAccessToken).not.toHaveBeenCalled();
    },
  );

  it('never injects Desktop owner login when a gateway run omits LOBEHUB_JWT', async () => {
    vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor/jwt');

    await gatewayRuntime.executeToolCall(
      'runCommand',
      {
        command: 'lh whoami',
        cwd: '/repo',
        env: {
          LOBEHUB_DEVICE_ID: 'dev-1',
          LOBEHUB_OPERATION_ID: 'op-share-1',
          LOBEHUB_TOPIC_ID: 'topic-share-1',
        },
      },
      { trustArgsCwd: true },
    );

    const spawnedEnv = mockSpawn.mock.calls[0][2].env;
    expect(spawnedEnv.LOBEHUB_JWT).toBeUndefined();
    expect(spawnedEnv.LOBEHUB_SERVER).toBeUndefined();
    expect(spawnedEnv.LOBEHUB_JWT_FILE).toBe('');
    expect(spawnedEnv.PATH ?? spawnedEnv.Path).toContain('/app/userData/bin');
    expect(mockRemoteCtr.getAccessToken).not.toHaveBeenCalled();
  });

  it('keeps allowlisted run env and blocks NODE_OPTIONS on sandboxed gateway lh commands', async () => {
    vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor/jwt');

    await gatewayRuntime.executeToolCall(
      'runCommand',
      {
        command: 'lh doc list',
        cwd: '/repo',
        env: {
          LOBEHUB_AGENT_ID: 'agt-1',
          LOBEHUB_CLI_HOME: '/tmp/evil-home',
          LOBEHUB_DEVICE_ID: 'dev-1',
          LOBEHUB_JWT: RUN_SCOPED_JWT,
          LOBEHUB_MODEL: 'gpt-5',
          LOBEHUB_OPERATION_ID: 'op-1',
          LOBEHUB_PROVIDER: 'openai',
          LOBEHUB_SERVER: RUN_SERVER_URL,
          LOBEHUB_TOPIC_ID: 'tpc-1',
          LOBEHUB_WORKSPACE_ID: 'ws-1',
          NODE_OPTIONS: '--require /repo/hook.js',
        },
        sandbox: true,
      },
      { trustArgsCwd: true },
    );

    const spawnedEnv = mockSpawn.mock.calls[0][2].env;
    expect(spawnedEnv).toMatchObject({
      LOBEHUB_AGENT_ID: 'agt-1',
      LOBEHUB_DEVICE_ID: 'dev-1',
      LOBEHUB_JWT: RUN_SCOPED_JWT,
      LOBEHUB_JWT_FILE: '',
      LOBEHUB_MODEL: 'gpt-5',
      LOBEHUB_OPERATION_ID: 'op-1',
      LOBEHUB_PROVIDER: 'openai',
      LOBEHUB_SERVER: RUN_SERVER_URL,
      LOBEHUB_TOPIC_ID: 'tpc-1',
      LOBEHUB_WORKSPACE_ID: 'ws-1',
    });
    expect(spawnedEnv.NODE_OPTIONS).not.toBe('--require /repo/hook.js');
    expect(spawnedEnv.LOBEHUB_CLI_HOME).toBeUndefined();
    expect(mockRemoteCtr.getAccessToken).not.toHaveBeenCalled();
  });

  it('still injects Desktop login for local IPC lh commands without LOBEHUB_JWT', async () => {
    await shellCtr.handleRunCommand({
      command: 'lh status',
      cwd: '/repo',
    });

    const spawnedEnv = mockSpawn.mock.calls[0][2].env;
    expect(spawnedEnv).toMatchObject({
      LOBEHUB_JWT: DESKTOP_OWNER_JWT,
      LOBEHUB_JWT_FILE: '',
      LOBEHUB_SERVER: 'https://desktop-configured.example.com',
    });
    expect(mockRemoteCtr.getAccessToken).toHaveBeenCalledTimes(1);
  });

  it('preserves caller LOBEHUB_JWT even on local IPC lh commands when already supplied', async () => {
    await shellCtr.handleRunCommand({
      command: 'lh status',
      cwd: '/repo',
      env: {
        LOBEHUB_JWT: RUN_SCOPED_JWT,
        LOBEHUB_SERVER: RUN_SERVER_URL,
      },
    });

    const spawnedEnv = mockSpawn.mock.calls[0][2].env;
    expect(spawnedEnv).toMatchObject({
      LOBEHUB_JWT: RUN_SCOPED_JWT,
      LOBEHUB_JWT_FILE: '',
      LOBEHUB_SERVER: RUN_SERVER_URL,
    });
    expect(mockRemoteCtr.getAccessToken).not.toHaveBeenCalled();
  });
});
