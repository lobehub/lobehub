import { AuvApiName, AuvIdentifier } from '@lobechat/builtin-tool-auv';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ToolExecutionContext } from '../../types';

type SystemInfoRead =
  { ok: true; systemInfo: Record<string, unknown> } | { ok: false; reason: string };

const executeToolCallMock = vi.fn();
const readDeviceSystemInfoMock = vi.fn<(...args: unknown[]) => Promise<SystemInfoRead>>();
const resolveDeviceClientKindMock = vi.fn();
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    // Mirrors the service: the lossy read is the detailed one minus the reason.
    queryDeviceSystemInfo: async (...args: unknown[]) => {
      const read = await readDeviceSystemInfoMock(...args);
      return read.ok ? read.systemInfo : undefined;
    },
    readDeviceSystemInfo: (...args: unknown[]) => readDeviceSystemInfoMock(...args),
  },
}));
vi.mock('@/server/services/deviceGateway/authorizedToolCall', () => ({
  executeAuthorizedDeviceToolCall: (_serverDB: unknown, ...args: unknown[]) =>
    executeToolCallMock(...args),
}));
vi.mock('@/server/services/deviceGateway/deviceChannels', () => ({
  resolveDeviceClientKind: (...args: unknown[]) => resolveDeviceClientKindMock(...args),
}));

const { auvRuntime } = await import('../auv');

// What installed desktop apps and CLIs advertise and match; a literal, so a rename of the tool
// cannot change it.
const DEVICE_TOOL_NAME = 'lobe-computer-use';
const computerUse = { ok: true, systemInfo: { supportedTools: [DEVICE_TOOL_NAME] } } as const;
const noComputerUse = { ok: true, systemInfo: { arch: 'arm64' } } as const;
const noConnection = { ok: false, reason: 'NO_CAPABLE_CONNECTION' } as const;

const baseContext: ToolExecutionContext = {
  activeDeviceId: 'device-1',
  toolManifestMap: {},
  userId: 'user-1',
};

describe('auvRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readDeviceSystemInfoMock.mockResolvedValue({
      ok: true,
      systemInfo: { supportedTools: [DEVICE_TOOL_NAME] },
    });
    resolveDeviceClientKindMock.mockResolvedValue('desktop');
    executeToolCallMock.mockResolvedValue({ content: 'ok', success: true });
  });

  it('requires a user and active device', () => {
    expect(() => auvRuntime.factory({ activeDeviceId: 'device-1', toolManifestMap: {} })).toThrow(
      'userId is required for AUV device proxy execution',
    );
    expect(() => auvRuntime.factory({ toolManifestMap: {}, userId: 'user-1' })).toThrow(
      'activeDeviceId is required for AUV device proxy execution',
    );
  });

  it('rejects old clients before forwarding a tool call', async () => {
    readDeviceSystemInfoMock
      .mockResolvedValueOnce(noComputerUse) // desktop
      .mockResolvedValueOnce(noComputerUse); // cli
    const runtime = auvRuntime.factory(baseContext);
    await expect(runtime.runCommand({ argv: ['invoke', 'display.list'] })).rejects.toThrow(
      'does not support Computer Use',
    );
    expect(executeToolCallMock).not.toHaveBeenCalled();
  });

  it('answers a guessed command name with the commands of that device', async () => {
    const stderr = 'error: unknown invoke command input.type; use `auv invoke --help`';
    const help =
      'Commands:\n  display.list   yes  yes  yes  List.\n  input.typeText yes  yes  yes  Type.';
    executeToolCallMock.mockImplementation(async (_target, { arguments: args }) =>
      JSON.parse(args).argv[1] === '--help'
        ? { content: JSON.stringify({ exitCode: 0, output: help }), success: true }
        : { content: '{}', error: stderr, success: false },
    );

    const runtime = auvRuntime.factory(baseContext);
    const result = await runtime.runCommand({ argv: ['invoke', 'input.type', 'hello'] });

    expect(executeToolCallMock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      content: expect.stringContaining('on this device are: input.typeText, display.list.'),
      error: { kind: 'stop', message: stderr },
      success: false,
    });
  });

  describe('a screen capture', () => {
    const state = {
      argv: ['invoke', 'display.capture'],
      exitCode: 0,
      output: { artifacts: [{ content_type: 'image/webp', file_path: '/runs/a.webp' }] },
    };
    const captured = { content: JSON.stringify(state), state, success: true };
    const image = { fileId: 'file-1', mediaType: 'image/webp', url: 'https://app/f/file-1' };
    const onDevice = (read: unknown) =>
      executeToolCallMock.mockImplementation(async (_target, { apiName }) =>
        apiName === 'readFile' ? read : captured,
      );

    // The device part is what installed desktop apps already do, so they need no update.
    it('comes back with its image, opened on the client that took it', async () => {
      onDevice({ content: '[Image: a.webp]', state: { images: [image] }, success: true });

      const runtime = auvRuntime.factory({ ...baseContext, operationId: 'operation-1' });
      const result = await runtime.runCommand({ argv: state.argv });

      expect(executeToolCallMock).toHaveBeenCalledTimes(2);
      expect(executeToolCallMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          clientKinds: ['desktop'],
          deviceId: 'device-1',
          operationId: 'operation-1',
        }),
        {
          apiName: 'readFile',
          arguments: JSON.stringify({ path: '/runs/a.webp' }),
          identifier: 'lobe-local-system',
        },
        30_000,
      );
      expect(result).toMatchObject({ state: { ...state, images: [image] }, success: true });
      expect(result.content).toContain('is attached to this result');
    });

    it('still succeeds when the image cannot be opened, and says why', async () => {
      onDevice({
        content: '[Image: a.webp] (upload unavailable — storage is full)',
        state: { content: '[Image: a.webp] (upload unavailable — storage is full)' },
        success: true,
      });

      const result = await auvRuntime
        .factory(baseContext)
        .runCommand({ argv: ['invoke', 'display.capture'] });

      expect(result).toMatchObject({ state, success: true });
      expect(result.content).toContain('is not attached');
      expect(result.content).toContain('storage is full');
    });
  });

  it('proxies runCommand to the active desktop device', async () => {
    const context: ToolExecutionContext = {
      ...baseContext,
      operationId: 'operation-1',
      workspaceId: 'workspace-1',
    };
    const args = { argv: ['invoke', 'display.capture'] };
    const expected = { content: 'ok', success: true };
    executeToolCallMock.mockResolvedValue(expected);

    const runtime = auvRuntime.factory(context);
    const result = await runtime.runCommand(args);

    expect(auvRuntime.identifier).toBe(AuvIdentifier);
    expect(executeToolCallMock).toHaveBeenCalledWith(
      {
        clientKinds: ['desktop'],
        deviceId: 'device-1',
        operationId: 'operation-1',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      },
      {
        apiName: AuvApiName.runCommand,
        arguments: JSON.stringify(args),
        identifier: DEVICE_TOOL_NAME,
      },
      undefined,
    );
    expect(result).toEqual(expected);
    expect(resolveDeviceClientKindMock).not.toHaveBeenCalled();
  });

  it('reads the capability from the desktop client, not a cli on the same device', async () => {
    const runtime = auvRuntime.factory(baseContext);
    await runtime.runCommand({ argv: ['invoke', 'display.list'] });

    expect(readDeviceSystemInfoMock).toHaveBeenCalledWith('user-1', 'device-1', undefined, {
      clientKinds: ['desktop'],
    });
  });

  describe('when the device does not answer the capability check', () => {
    it('dispatches to a device with a live desktop app instead of reporting it unsupported', async () => {
      // Production: a busy desktop missed the 10s system-info deadline and the
      // call failed as "does not support Computer Use" without being sent.
      readDeviceSystemInfoMock
        .mockResolvedValueOnce({ ok: false, reason: 'TIMEOUT' })
        .mockResolvedValueOnce(noConnection);

      const runtime = auvRuntime.factory(baseContext);
      const result = await runtime.runCommand({ argv: ['invoke', 'display.list'] });

      expect(resolveDeviceClientKindMock).toHaveBeenCalledWith('user-1', 'device-1', undefined);
      expect(executeToolCallMock).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ content: 'ok', success: true });
    });

    it('does not dispatch to a CLI-only device without --auv and names the flag', async () => {
      readDeviceSystemInfoMock
        .mockResolvedValueOnce({ ok: false, reason: 'TIMEOUT' })
        .mockResolvedValueOnce(noComputerUse);
      resolveDeviceClientKindMock.mockResolvedValueOnce('cli-only');

      const runtime = auvRuntime.factory(baseContext);
      const result = await runtime.runCommand({ argv: ['invoke', 'display.list'] });

      expect(executeToolCallMock).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        error: { code: 'COMPUTER_USE_DEVICE_UNAVAILABLE' },
        success: false,
      });
      expect(result.content).toContain('`lh connect` CLI');
      expect(result.content).toContain('--auv');
    });

    it('does not dispatch when the desktop is silent and the CLI lacks --auv', async () => {
      readDeviceSystemInfoMock
        .mockResolvedValueOnce({ ok: false, reason: 'TIMEOUT' })
        .mockResolvedValueOnce(noComputerUse);
      resolveDeviceClientKindMock.mockResolvedValueOnce('mixed');

      const runtime = auvRuntime.factory(baseContext);
      const result = await runtime.runCommand({ argv: ['invoke', 'display.list'] });

      expect(executeToolCallMock).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        error: { code: 'COMPUTER_USE_DEVICE_UNAVAILABLE' },
        success: false,
      });
      expect(result.content).toContain('TIMEOUT');
      expect(result.content).toContain('--auv');
    });

    it('reports the gateway reason, not a missing capability, when presence is unknown', async () => {
      readDeviceSystemInfoMock
        .mockResolvedValueOnce({ ok: false, reason: 'DEVICE_NOT_FOUND' })
        .mockResolvedValueOnce({ ok: false, reason: 'DEVICE_NOT_FOUND' });
      resolveDeviceClientKindMock.mockResolvedValueOnce('unknown');

      const runtime = auvRuntime.factory(baseContext);
      const result = await runtime.runCommand({ argv: ['invoke', 'display.list'] });

      expect(executeToolCallMock).not.toHaveBeenCalled();
      expect(result.success).toBe(false);
      expect(result.content).toContain('DEVICE_NOT_FOUND');
      expect(result.content).not.toContain('does not support');
    });
  });

  describe('choosing the client on the device', () => {
    const dispatchedClientKinds = () => executeToolCallMock.mock.calls[0]?.[0]?.clientKinds;

    // ROOT CAUSE:
    //
    // The runtime read the capability only from the desktop app and the tool
    // routed only to it, so a device running just `lh connect --auv` was told
    // the CLI cannot run Computer Use.
    //
    // The fix asks the CLI when the desktop app does not offer it, and sends
    // the call to the client that does.
    it('runs on `lh connect --auv` when the device has no desktop app', async () => {
      readDeviceSystemInfoMock
        .mockResolvedValueOnce(noConnection) // desktop
        .mockResolvedValueOnce(computerUse); // cli

      const result = await auvRuntime
        .factory(baseContext)
        .runCommand({ argv: ['invoke', 'display.list'] });

      expect(readDeviceSystemInfoMock).toHaveBeenLastCalledWith('user-1', 'device-1', undefined, {
        clientKinds: ['cli'],
      });
      expect(dispatchedClientKinds()).toEqual(['cli']);
      expect(result).toEqual({ content: 'ok', success: true });
    });

    it('prefers the desktop app when both clients offer Computer Use', async () => {
      await auvRuntime.factory(baseContext).runCommand({ argv: ['invoke', 'display.list'] });

      expect(readDeviceSystemInfoMock).toHaveBeenCalledTimes(1);
      expect(dispatchedClientKinds()).toEqual(['desktop']);
    });

    it('falls back to `lh connect --auv` beside a desktop app that predates Computer Use', async () => {
      readDeviceSystemInfoMock
        .mockResolvedValueOnce(noComputerUse) // desktop
        .mockResolvedValueOnce(computerUse); // cli

      await auvRuntime.factory(baseContext).runCommand({ argv: ['invoke', 'display.list'] });

      expect(dispatchedClientKinds()).toEqual(['cli']);
    });
  });
});
