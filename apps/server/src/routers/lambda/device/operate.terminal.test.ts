// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { operateRouter } from './operate';

const mocks = vi.hoisted(() => ({
  closeTerminal: vi.fn(),
  createTerminalSession: vi.fn(),
  readTerminal: vi.fn(),
  resizeTerminal: vi.fn(),
  writeTerminal: vi.fn(),
}));

vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: undefined,
}));
vi.mock('@/business/server/deviceOperationAudit', () => ({
  recordDeviceOperation: vi.fn(),
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRole: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: {} } }),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {},
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    closeTerminal: mocks.closeTerminal,
    createTerminalSession: mocks.createTerminalSession,
    readTerminal: mocks.readTerminal,
    resizeTerminal: mocks.resizeTerminal,
    writeTerminal: mocks.writeTerminal,
  },
}));

const caller = () => operateRouter.createCaller({ userId: 'user-1' } as never);

const read = () => caller().readTerminal({ cursor: 0, deviceId: 'device-1', id: 'term-1' });

describe('terminal relay errors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    '{"error":"DEVICE_NOT_FOUND","success":false}',
    '{"error":"DEVICE_OFFLINE","success":false}',
    'DEVICE_CHANNEL_UNAVAILABLE (HTTP 503)',
    '{"error":"NO_CAPABLE_CONNECTION","clientKinds":["cli"],"channels":["desktop"]}',
  ])('answers 412 with the gateway text when the device is unreachable: %s', async (reason) => {
    mocks.readTerminal.mockRejectedValue(new Error(reason));

    await expect(read()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: reason });
  });

  it.each([
    '{"error":"DEVICE_GATEWAY_ERROR","success":false}',
    'DEVICE_GATEWAY_UNREACHABLE: connect ECONNREFUSED',
    'DEVICE_RESPONSE_TIMEOUT: The operation was aborted due to timeout',
    'Device gateway is not configured on this deployment.',
  ])('answers 500 for gateway and timeout failures: %s', async (reason) => {
    mocks.readTerminal.mockRejectedValue(new Error(reason));

    await expect(read()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: reason });
  });

  it('applies the same mapping when opening a shell', async () => {
    const reason = '{"error":"DEVICE_NOT_FOUND","success":false}';
    mocks.createTerminalSession.mockRejectedValue(new Error(reason));

    await expect(
      caller().createTerminalSession({ cols: 80, deviceId: 'device-1', rows: 24 }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: reason });
  });

  it('passes a successful read through', async () => {
    const result = { chunk: '', exited: false, nextCursor: 3 };
    mocks.readTerminal.mockResolvedValue(result);

    await expect(read()).resolves.toEqual(result);
  });
});
