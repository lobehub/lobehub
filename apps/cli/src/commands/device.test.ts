import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SessionDevice from '../device/sessionDevice';
import type * as FormatUtils from '../utils/format';
import { log } from '../utils/logger';
import { deviceOwner, parseListenAddress, registerDeviceCommand } from './device';
import type * as RemoteExec from './remoteExec';

const { mockTrpcClient } = vi.hoisted(() => ({
  mockTrpcClient: {
    device: {
      getDeviceSystemInfo: { query: vi.fn() },
      listDevices: { query: vi.fn() },
      removeDevice: { mutate: vi.fn() },
      removeWorkspaceDevice: { mutate: vi.fn() },
      status: { query: vi.fn() },
    },
    workspace: { list: { query: vi.fn() } },
  },
}));

const { getTrpcClient: mockGetTrpcClient } = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
}));

const { mockConfirm } = vi.hoisted(() => ({
  mockConfirm: vi.fn(),
}));

const { mockExecuteRemote, mockSessionStore } = vi.hoisted(() => ({
  mockExecuteRemote: vi.fn(),
  mockSessionStore: { current: undefined as string | undefined },
}));

const {
  mockCreateExecSocketBridge,
  mockCreateExecTcpBridge,
  mockResolveToken,
  mockRunExecStdioBridge,
} = vi.hoisted(() => ({
  mockCreateExecSocketBridge: vi.fn(),
  mockCreateExecTcpBridge: vi.fn(),
  mockResolveToken: vi.fn(),
  mockRunExecStdioBridge: vi.fn(),
}));

vi.mock('../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../auth/resolveToken', () => ({ resolveToken: mockResolveToken }));
vi.mock('../device/execBridge', () => ({
  createExecSocketBridge: mockCreateExecSocketBridge,
  createExecTcpBridge: mockCreateExecTcpBridge,
  runExecStdioBridge: mockRunExecStdioBridge,
}));
vi.mock('./remoteExec', async (importOriginal) => {
  const actual = await importOriginal<typeof RemoteExec>();
  return { ...actual, executeRemoteDeviceCommand: mockExecuteRemote };
});
vi.mock('../device/sessionDevice', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionDevice>();
  return {
    ...actual,
    clearSessionDevice: vi.fn(() => {
      mockSessionStore.current = undefined;
    }),
    readSessionDevice: vi.fn(() =>
      mockSessionStore.current ? { deviceId: mockSessionStore.current, updatedAt: '' } : undefined,
    ),
    writeSessionDevice: vi.fn((id: string) => {
      mockSessionStore.current = id;
    }),
  };
});
vi.mock('../utils/format', async (importOriginal) => {
  const actual = await importOriginal<typeof FormatUtils>();
  return { ...actual, confirm: mockConfirm };
});

describe('device command', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockGetTrpcClient.mockResolvedValue(mockTrpcClient);
    mockConfirm.mockReset();
    mockCreateExecSocketBridge.mockReset();
    mockCreateExecTcpBridge.mockReset();
    mockResolveToken.mockReset();
    mockRunExecStdioBridge.mockReset();
    mockRunExecStdioBridge.mockResolvedValue(undefined);
    mockTrpcClient.workspace.list.query.mockResolvedValue([
      { id: 'ws-abc', name: 'Acme', slug: 'acme' },
    ]);
    for (const method of Object.values(mockTrpcClient.device)) {
      for (const fn of Object.values(method)) {
        (fn as ReturnType<typeof vi.fn>).mockReset();
      }
    }
    // Default: the deletable ids exist as PERSONAL devices, so `delete` resolves
    // them to the personal `removeDevice` path. Tests override per-scope as needed.
    mockTrpcClient.device.listDevices.query.mockResolvedValue([
      { deviceId: 'd1', scope: 'personal' },
      { deviceId: 'd2', scope: 'personal' },
      { deviceId: '8040798a77ae', scope: 'personal' },
    ]);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
  });

  function createProgram() {
    const program = new Command();
    program.exitOverride();
    registerDeviceCommand(program);
    return program;
  }

  describe('list', () => {
    it('should list under the personal context without --workspace', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'list', '--json']);

      expect(mockGetTrpcClient).toHaveBeenCalledWith(undefined);
      const printed = JSON.parse(consoleSpy.mock.calls.at(-1)![0]);
      expect(printed.map((d: any) => d.deviceId)).toEqual(['d1', 'd2', '8040798a77ae']);
    });

    it('should filter to workspace-scope devices when --workspace is set', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        { deviceId: 'p1', scope: 'personal' },
        { deviceId: 'ws1', scope: 'workspace' },
        { deviceId: 'ws2', scope: 'workspace' },
      ]);

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'device',
        'list',
        '--json',
        '--workspace',
        'ws-abc',
      ]);

      expect(mockGetTrpcClient).toHaveBeenCalledWith('ws-abc');
      const printed = JSON.parse(consoleSpy.mock.calls.at(-1)![0]);
      expect(printed.map((d: any) => d.deviceId)).toEqual(['ws1', 'ws2']);
    });

    it('should keep the personal+workspace union when the context is ambient (no flag)', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        { deviceId: 'p1', scope: 'personal' },
        { deviceId: 'ws1', scope: 'workspace' },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'list', '--json']);

      const printed = JSON.parse(consoleSpy.mock.calls.at(-1)![0]);
      expect(printed.map((d: any) => d.deviceId)).toEqual(['p1', 'ws1']);
    });

    it('should show whose machine each device is when workspace rows are listed', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        { deviceId: 'p1', hostname: 'my-mbp', ownedByCaller: true, scope: 'personal' },
        {
          deviceId: 'ws1',
          enroller: { fullName: 'TJ', username: 'tj' },
          hostname: 'tj-m5',
          ownedByCaller: false,
          scope: 'workspace',
        },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'list']);

      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('OWNER');
      expect(output).toMatch(/p1.*my-mbp.*personal.*you/);
      expect(output).toMatch(/ws1.*tj-m5.*workspace.*member: TJ/);
    });

    it('should show the custom device name, or a dash when none is set', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        {
          deviceId: 'd1',
          friendlyName: 'Build box',
          hostname: 'sa1-8c16g',
          platform: 'linux',
          scope: 'personal',
        },
        {
          deviceId: 'd2',
          friendlyName: null,
          hostname: 'my-mbp',
          platform: 'darwin',
          scope: 'personal',
        },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'list']);

      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toMatch(/DEVICE ID\s+NAME\s+HOSTNAME/);
      expect(output).toMatch(/d1\s+Build box\s+sa1-8c16g\s+linux/);
      expect(output).toMatch(/d2\s+-\s+my-mbp\s+darwin/);
    });

    it('should keep friendlyName in --json output', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        { deviceId: 'd1', friendlyName: 'Build box', scope: 'personal' },
        { deviceId: 'd2', friendlyName: null, scope: 'personal' },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'list', '--json']);

      const printed = JSON.parse(consoleSpy.mock.calls.at(-1)![0]);
      expect(printed.map((d: any) => d.friendlyName)).toEqual(['Build box', null]);
    });

    it('should deduplicate canonical devices appearing under both personal and workspace scopes', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        {
          deviceId: 'mac-canon',
          friendlyName: 'My MacBook',
          hostname: 'mbp.local',
          online: true,
          ownedByCaller: true,
          ownerType: 'user',
          platform: 'darwin',
          scope: 'personal',
        },
        {
          deviceId: 'mac-canon',
          friendlyName: 'My MacBook',
          hostname: 'mbp.local',
          online: true,
          ownedByCaller: true,
          ownerType: 'user',
          platform: 'darwin',
          scope: 'workspace',
          visibility: 'public',
        },
        {
          deviceId: 'cloud-ws-1',
          enroller: { fullName: 'Admin', username: 'admin' },
          friendlyName: 'Cloud 12C64G',
          hostname: 'hetzner',
          online: true,
          ownedByCaller: false,
          ownerType: 'workspace',
          platform: 'linux',
          scope: 'workspace',
          visibility: 'public',
        },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'list']);

      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output.match(/mac-canon/g)).toHaveLength(1);
      expect(output).toMatch(/mac-canon.*personal \+ workspace\(public\).*you/);
      expect(output).toMatch(/cloud-ws-1.*workspace\(public\).*workspace/);
    });
  });

  describe('exec', () => {
    beforeEach(() => {
      mockExecuteRemote.mockReset();
      mockSessionStore.current = undefined;
    });

    it('runs on the named device and remembers it once the device answers', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'exec', 'dev-1', '--', 'ls', '-la']);

      const call = mockExecuteRemote.mock.calls[0]![0];
      expect(call).toMatchObject({ argv: ['ls', '-la'], deviceId: 'dev-1' });
      expect(mockSessionStore.current).toBeUndefined();
      call.onConnected();
      expect(mockSessionStore.current).toBe('dev-1');
    });

    it('uses the remembered device when the command starts at `--`', async () => {
      mockSessionStore.current = 'dev-9';
      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'device',
        'exec',
        '--cwd',
        '/srv',
        '--',
        'git',
        'status',
      ]);

      expect(mockExecuteRemote).toHaveBeenCalledWith(
        expect.objectContaining({
          argv: ['git', 'status'],
          cwd: '/srv',
          deviceId: 'dev-9',
          onConnected: undefined,
        }),
      );
    });

    it('refuses to guess when no device is remembered', async () => {
      const errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'exec', '--', 'ls']);

      expect(mockExecuteRemote).not.toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(errorSpy.mock.calls[0]![0]).toContain('lh device use');
      errorSpy.mockRestore();
    });

    it('sets, shows and clears the device with `use`', async () => {
      await createProgram().parseAsync(['node', 'test', 'device', 'use', 'dev-3', '--json']);
      expect(JSON.parse(consoleSpy.mock.calls.at(-1)![0])).toEqual({
        cwd: null,
        deviceId: 'dev-3',
        workspaceId: null,
      });

      await createProgram().parseAsync(['node', 'test', 'device', 'use', '--clear', '--json']);
      expect(mockSessionStore.current).toBeUndefined();
    });
  });

  describe('deviceOwner', () => {
    it('labels own devices `you` and others by the enroller', () => {
      expect(deviceOwner({ ownedByCaller: true, scope: 'workspace' })).toBe('you');
      expect(
        deviceOwner({ enroller: { fullName: null, username: 'tj' }, ownedByCaller: false }),
      ).toBe('member: tj');
      expect(deviceOwner({ enroller: { fullName: 'you' }, ownedByCaller: false })).toBe(
        'member: you',
      );
      expect(deviceOwner({ enroller: null, ownedByCaller: false })).toBe('member');
      expect(
        deviceOwner({
          enroller: { fullName: 'Admin', username: 'admin' },
          ownedByCaller: true,
          ownerType: 'workspace',
          scope: 'workspace',
        }),
      ).toBe('workspace');
    });

    it('falls back to scope against an older server without ownedByCaller', () => {
      expect(deviceOwner({ scope: 'personal' })).toBe('you');
      expect(deviceOwner({ enroller: { fullName: 'TJ' }, scope: 'workspace' })).toBe('member: TJ');
    });
  });

  describe('delete', () => {
    it('should remove a device with --yes (no prompt)', async () => {
      mockTrpcClient.device.removeDevice.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'delete', 'd1', '--yes']);

      expect(mockConfirm).not.toHaveBeenCalled();
      expect(mockTrpcClient.device.removeDevice.mutate).toHaveBeenCalledWith({ deviceId: 'd1' });
    });

    it('should remove multiple devices in one call', async () => {
      mockTrpcClient.device.removeDevice.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'delete', 'd1', 'd2', '--yes']);

      expect(mockTrpcClient.device.removeDevice.mutate).toHaveBeenNthCalledWith(1, {
        deviceId: 'd1',
      });
      expect(mockTrpcClient.device.removeDevice.mutate).toHaveBeenNthCalledWith(2, {
        deviceId: 'd2',
      });
    });

    it('should be reachable via the `remove` alias', async () => {
      mockTrpcClient.device.removeDevice.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'remove', 'd1', '--yes']);

      expect(mockTrpcClient.device.removeDevice.mutate).toHaveBeenCalledWith({ deviceId: 'd1' });
    });

    it('should prompt for confirmation and remove when confirmed', async () => {
      mockConfirm.mockResolvedValue(true);
      mockTrpcClient.device.removeDevice.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'delete', 'd1']);

      expect(mockConfirm).toHaveBeenCalledTimes(1);
      expect(mockTrpcClient.device.removeDevice.mutate).toHaveBeenCalledWith({ deviceId: 'd1' });
    });

    it('should cancel without removing when not confirmed', async () => {
      mockConfirm.mockResolvedValue(false);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'delete', 'd1']);

      expect(mockTrpcClient.device.removeDevice.mutate).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith('Cancelled.');
    });

    it('should exit(1) when a removal fails', async () => {
      mockTrpcClient.device.removeDevice.mutate.mockRejectedValue(new Error('boom'));

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'delete', 'd1', '--yes']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should route a workspace device to removeWorkspaceDevice', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        { deviceId: 'ws1', scope: 'workspace' },
      ]);
      mockTrpcClient.device.removeWorkspaceDevice.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'delete', 'ws1', '--yes']);

      expect(mockTrpcClient.device.removeWorkspaceDevice.mutate).toHaveBeenCalledWith({
        deviceId: 'ws1',
      });
      expect(mockTrpcClient.device.removeDevice.mutate).not.toHaveBeenCalled();
    });

    it('should resolve a --workspace slug to its id before acting', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        { deviceId: 'ws1', scope: 'workspace' },
      ]);
      mockTrpcClient.device.removeWorkspaceDevice.mutate.mockResolvedValue({ success: true });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'device',
        'delete',
        'ws1',
        '--yes',
        '--workspace',
        'acme',
      ]);

      expect(mockGetTrpcClient).toHaveBeenCalledWith('ws-abc');
      expect(mockTrpcClient.device.removeWorkspaceDevice.mutate).toHaveBeenCalledWith({
        deviceId: 'ws1',
      });
    });

    it('should error + exit(1) without deleting when the device is not in the list', async () => {
      mockTrpcClient.device.listDevices.query.mockResolvedValue([
        { deviceId: 'other', scope: 'personal' },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'delete', 'missing', '--yes']);

      expect(mockTrpcClient.device.removeDevice.mutate).not.toHaveBeenCalled();
      expect(mockTrpcClient.device.removeWorkspaceDevice.mutate).not.toHaveBeenCalled();
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('was not found'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('bridge', () => {
    const savedEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const key of [
        'LH_BRIDGE_RELAY_URL',
        'LH_BRIDGE_CLIENT_TOKEN',
        'LH_BRIDGE_SESSION_TOKEN',
      ]) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
    });

    afterEach(() => {
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    });

    it('runs --stdio with pre-issued env credentials without calling resolveToken and keeps info logs off stdout', async () => {
      process.env.LH_BRIDGE_RELAY_URL = 'https://gateway.example.com/ws/exec/sess-1?role=client';
      process.env.LH_BRIDGE_CLIENT_TOKEN = 'client-tok-env';
      process.env.LH_BRIDGE_SESSION_TOKEN = '0102030405060708090a0b0c0d0e0f10';

      const stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const program = createProgram();
        await program.parseAsync(['node', 'test', 'device', 'bridge', '--stdio']);

        expect(mockResolveToken).not.toHaveBeenCalled();
        expect(mockRunExecStdioBridge).toHaveBeenCalledTimes(1);
        const call = mockRunExecStdioBridge.mock.calls[0][0];
        expect(call).toMatchObject({
          clientToken: 'client-tok-env',
          relayUrl: 'https://gateway.example.com/ws/exec/sess-1?role=client',
          sessionToken: '0102030405060708090a0b0c0d0e0f10',
        });

        // Verify the logger passed to runExecStdioBridge writes info to stderr, never stdout.
        call.logger.info('stdio-info-line');
        expect(stderrSpy).toHaveBeenCalledWith('stdio-info-line');
        expect(consoleSpy).not.toHaveBeenCalled();
      } finally {
        stderrSpy.mockRestore();
      }
    });

    it('runs --stdio with pre-issued CLI flags without calling resolveToken', async () => {
      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'device',
        'bridge',
        '--stdio',
        '--relay-url',
        'wss://gateway.example.com/ws/exec/sess-2?role=client',
        '--client-token',
        'client-tok-flag',
        '--session-token',
        'ff02030405060708090a0b0c0d0e0f10',
      ]);

      expect(mockResolveToken).not.toHaveBeenCalled();
      expect(mockRunExecStdioBridge).toHaveBeenCalledWith(
        expect.objectContaining({
          clientToken: 'client-tok-flag',
          relayUrl: 'wss://gateway.example.com/ws/exec/sess-2?role=client',
          sessionToken: 'ff02030405060708090a0b0c0d0e0f10',
        }),
      );
    });

    it('rejects when none of --socket, --stdio, or --listen is provided', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'bridge', 'dev-1']);

      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(mockRunExecStdioBridge).not.toHaveBeenCalled();
      expect(mockCreateExecSocketBridge).not.toHaveBeenCalled();
      expect(mockCreateExecTcpBridge).not.toHaveBeenCalled();
    });

    it('rejects when both --socket and --stdio are provided', async () => {
      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'device',
        'bridge',
        'dev-1',
        '--socket',
        '/tmp/lh.sock',
        '--stdio',
      ]);

      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(mockRunExecStdioBridge).not.toHaveBeenCalled();
      expect(mockCreateExecSocketBridge).not.toHaveBeenCalled();
      expect(mockCreateExecTcpBridge).not.toHaveBeenCalled();
    });

    it('rejects when --listen is combined with --socket or --stdio', async () => {
      for (const extraArgs of [['--socket', '/tmp/lh.sock'], ['--stdio']]) {
        exitSpy.mockClear();
        const program = createProgram();
        await program.parseAsync([
          'node',
          'test',
          'device',
          'bridge',
          'dev-1',
          '--listen',
          '0.0.0.0:7788',
          ...extraArgs,
        ]);

        expect(exitSpy).toHaveBeenCalledWith(2);
        expect(mockRunExecStdioBridge).not.toHaveBeenCalled();
        expect(mockCreateExecSocketBridge).not.toHaveBeenCalled();
        expect(mockCreateExecTcpBridge).not.toHaveBeenCalled();
      }
    });

    it('runs --listen with pre-issued env credentials without calling resolveToken', async () => {
      process.env.LH_BRIDGE_RELAY_URL = 'https://gateway.example.com/ws/exec/sess-tcp?role=client';
      process.env.LH_BRIDGE_CLIENT_TOKEN = 'client-tok-tcp';
      process.env.LH_BRIDGE_SESSION_TOKEN = '0102030405060708090a0b0c0d0e0f10';

      const closeFn = vi.fn().mockResolvedValue(undefined);
      mockCreateExecTcpBridge.mockImplementation(async (opts: { host: string; port: number }) => {
        setImmediate(() => process.emit('SIGTERM'));
        return { close: closeFn, host: opts.host, port: opts.port };
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'bridge', '--listen', '0.0.0.0:7788']);

      expect(mockResolveToken).not.toHaveBeenCalled();
      expect(mockCreateExecTcpBridge).toHaveBeenCalledWith(
        expect.objectContaining({
          clientToken: 'client-tok-tcp',
          host: '0.0.0.0',
          port: 7788,
          relayUrl: 'https://gateway.example.com/ws/exec/sess-tcp?role=client',
          sessionToken: '0102030405060708090a0b0c0d0e0f10',
        }),
      );
      expect(closeFn).toHaveBeenCalledTimes(1);
    });

    it('supports :port shorthand and bracketed IPv6 in --listen', async () => {
      process.env.LH_BRIDGE_RELAY_URL = 'wss://gateway.example.com/ws/exec/sess-tcp2?role=client';
      process.env.LH_BRIDGE_CLIENT_TOKEN = 'client-tok-tcp2';
      process.env.LH_BRIDGE_SESSION_TOKEN = '0102030405060708090a0b0c0d0e0f10';

      mockCreateExecTcpBridge.mockImplementation(async (opts: { host: string; port: number }) => {
        setImmediate(() => process.emit('SIGTERM'));
        return { close: vi.fn().mockResolvedValue(undefined), host: opts.host, port: opts.port };
      });

      await createProgram().parseAsync(['node', 'test', 'device', 'bridge', '--listen', ':7788']);
      expect(mockCreateExecTcpBridge).toHaveBeenLastCalledWith(
        expect.objectContaining({ host: '0.0.0.0', port: 7788 }),
      );

      await createProgram().parseAsync([
        'node',
        'test',
        'device',
        'bridge',
        '--listen',
        '[::]:7788',
      ]);
      expect(mockCreateExecTcpBridge).toHaveBeenLastCalledWith(
        expect.objectContaining({ host: '::', port: 7788 }),
      );
    });

    it('rejects invalid --listen addresses with exit code 2', async () => {
      for (const bad of ['7788', '0.0.0.0:', '0.0.0.0:0', '0.0.0.0:70000', '0.0.0.0:abc', '[::]']) {
        exitSpy.mockClear();
        const program = createProgram();
        await program.parseAsync(['node', 'test', 'device', 'bridge', 'dev-1', '--listen', bad]);

        expect(exitSpy).toHaveBeenCalledWith(2);
        expect(mockResolveToken).not.toHaveBeenCalled();
        expect(mockCreateExecTcpBridge).not.toHaveBeenCalled();
      }
    });

    it('parseListenAddress parses valid addresses and rejects invalid ones', () => {
      expect(parseListenAddress('0.0.0.0:7788')).toEqual({ host: '0.0.0.0', port: 7788 });
      expect(parseListenAddress(':7788')).toEqual({ host: '0.0.0.0', port: 7788 });
      expect(parseListenAddress(':80')).toEqual({ host: '0.0.0.0', port: 80 });
      expect(parseListenAddress('[::]:7788')).toEqual({ host: '::', port: 7788 });
      expect(parseListenAddress('[::1]:8080')).toEqual({ host: '::1', port: 8080 });
      expect(parseListenAddress('[::1]:80')).toEqual({ host: '::1', port: 80 });
      expect(parseListenAddress('localhost:7788')).toEqual({ host: 'localhost', port: 7788 });
      expect(parseListenAddress('localhost:80')).toEqual({ host: 'localhost', port: 80 });
      expect(parseListenAddress('127.0.0.1:1')).toEqual({ host: '127.0.0.1', port: 1 });
      expect(parseListenAddress('127.0.0.1:80')).toEqual({ host: '127.0.0.1', port: 80 });
      expect(parseListenAddress('127.0.0.1:65535')).toEqual({ host: '127.0.0.1', port: 65535 });

      expect(parseListenAddress('')).toBeNull();
      expect(parseListenAddress('   ')).toBeNull();
      expect(parseListenAddress('7788')).toBeNull();
      expect(parseListenAddress('localhost')).toBeNull();
      expect(parseListenAddress('127.0.0.1')).toBeNull();
      expect(parseListenAddress('0.0.0.0:')).toBeNull();
      expect(parseListenAddress('0.0.0.0:0')).toBeNull();
      expect(parseListenAddress('0.0.0.0:65536')).toBeNull();
      expect(parseListenAddress('0.0.0.0:-1')).toBeNull();
      expect(parseListenAddress('0.0.0.0:abc')).toBeNull();
      expect(parseListenAddress(':::7788')).toBeNull();
      expect(parseListenAddress('[]:7788')).toBeNull();
      expect(parseListenAddress('[::1]')).toBeNull();
      expect(parseListenAddress('bad host:7788')).toBeNull();
      expect(parseListenAddress('127.0.0.1\n:7788')).toBeNull();
      expect(parseListenAddress('127.0.0.1:\t7788')).toBeNull();
      expect(parseListenAddress('127.0.0.1:7788/path')).toBeNull();
      expect(parseListenAddress('127.0.0.1:7788/')).toBeNull();
      expect(parseListenAddress('127.0.0.1:7788?foo=1')).toBeNull();
      expect(parseListenAddress('127.0.0.1:7788#frag')).toBeNull();
      expect(parseListenAddress('user:pass@127.0.0.1:7788')).toBeNull();
      expect(parseListenAddress('@127.0.0.1:7788')).toBeNull();
      expect(parseListenAddress('http://127.0.0.1:7788')).toBeNull();
    });

    it('closes --socket bridge on SIGTERM and removes signal listeners', async () => {
      process.env.LH_BRIDGE_RELAY_URL = 'wss://gateway.example.com/ws/exec/sess-sock?role=client';
      process.env.LH_BRIDGE_CLIENT_TOKEN = 'client-tok-sock';
      process.env.LH_BRIDGE_SESSION_TOKEN = '0102030405060708090a0b0c0d0e0f10';

      const beforeInt = process.listenerCount('SIGINT');
      const beforeTerm = process.listenerCount('SIGTERM');
      const closeFn = vi.fn().mockResolvedValue(undefined);
      mockCreateExecSocketBridge.mockImplementation(async (opts: { socketPath: string }) => {
        setImmediate(() => process.emit('SIGTERM'));
        return { close: closeFn, socketPath: opts.socketPath };
      });

      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'device',
        'bridge',
        '--socket',
        '/tmp/lh-bridge.sock',
      ]);

      expect(mockCreateExecSocketBridge).toHaveBeenCalledWith(
        expect.objectContaining({ socketPath: '/tmp/lh-bridge.sock' }),
      );
      expect(closeFn).toHaveBeenCalledTimes(1);
      expect(process.listenerCount('SIGINT')).toBe(beforeInt);
      expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
    });

    it('rejects partial pre-issued relay credentials', async () => {
      const program = createProgram();
      await program.parseAsync([
        'node',
        'test',
        'device',
        'bridge',
        '--stdio',
        '--relay-url',
        'wss://gateway.example.com/ws/exec/sess-3?role=client',
      ]);

      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(mockResolveToken).not.toHaveBeenCalled();
      expect(mockRunExecStdioBridge).not.toHaveBeenCalled();
    });

    it('requires <deviceId> when pre-issued relay credentials are not supplied', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'device', 'bridge', '--stdio']);

      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(mockResolveToken).not.toHaveBeenCalled();
      expect(mockRunExecStdioBridge).not.toHaveBeenCalled();
    });

    it('exits with code 1 when --stdio relay bridge rejects', async () => {
      process.env.LH_BRIDGE_RELAY_URL = 'wss://gateway.example.com/ws/exec/sess-fail?role=client';
      process.env.LH_BRIDGE_CLIENT_TOKEN = 'client-tok-fail';
      process.env.LH_BRIDGE_SESSION_TOKEN = '0102030405060708090a0b0c0d0e0f10';
      mockRunExecStdioBridge.mockRejectedValueOnce(new Error('relay connection refused'));

      const errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});
      try {
        const program = createProgram();
        await program.parseAsync(['node', 'test', 'device', 'bridge', '--stdio']);

        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('relay connection refused'));
        expect(exitSpy).toHaveBeenCalledWith(1);
      } finally {
        errorSpy.mockRestore();
      }
    });
  });
});
