import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SessionDevice from '../device/sessionDevice';
import type * as FormatUtils from '../utils/format';
import { log } from '../utils/logger';
import { deviceOwner, registerDeviceCommand } from './device';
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

vi.mock('../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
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
      expect(JSON.parse(consoleSpy.mock.calls.at(-1)![0])).toEqual({ deviceId: 'dev-3' });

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
});
