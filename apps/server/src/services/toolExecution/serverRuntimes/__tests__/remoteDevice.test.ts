import { RemoteDeviceIdentifier } from '@lobechat/builtin-tool-remote-device';
import { RemoteDeviceExecutionRuntime } from '@lobechat/builtin-tool-remote-device/executionRuntime';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ToolExecutionContext } from '../../types';

// Mock deviceGateway
const mockQueryDeviceList = vi.fn();
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    queryDeviceList: (...args: any[]) => mockQueryDeviceList(...args),
  },
}));

// Mock the DeviceModel so the runtime's DB-backed lookups are observable.
const mockQueryPersonal = vi.fn();
const mockQueryWorkspaceDevices = vi.fn();
const mockQueryWorkspaceHiddenDeviceIds = vi.fn();
vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      queryPersonal: mockQueryPersonal,
      queryWorkspaceDevices: mockQueryWorkspaceDevices,
      queryWorkspaceHiddenDeviceIds: mockQueryWorkspaceHiddenDeviceIds,
    };
  }),
}));

// The agent's device pool binding, which limits the devices the model may list.
const mockQueryAgencyRouting = vi.fn();
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return { queryAgencyRoutingByIds: mockQueryAgencyRouting };
  }),
}));
const mockMemberDeviceIds = vi.fn();
vi.mock('@/server/services/agentDevicePool', () => ({
  AgentDevicePoolService: vi.fn().mockImplementation(function () {
    return { memberDeviceIds: mockMemberDeviceIds };
  }),
}));

// Import after mock setup
const { remoteDeviceRuntime } = await import('../remoteDevice');

/** Minimal drizzle-like chain that resolves a live agent's workspace_id lookup. */
const makeServerDB = (workspaceId: string | null) =>
  ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([{ workspaceId }]),
        }),
      }),
    }),
  }) as any;

beforeEach(() => {
  mockQueryAgencyRouting.mockReset();
  mockQueryAgencyRouting.mockResolvedValue([]);
  mockMemberDeviceIds.mockReset();
  mockQueryDeviceList.mockReset();
  mockQueryPersonal.mockReset();
  mockQueryPersonal.mockResolvedValue([]);
  mockQueryWorkspaceDevices.mockReset();
  mockQueryWorkspaceDevices.mockResolvedValue([]);
  mockQueryWorkspaceHiddenDeviceIds.mockReset();
  mockQueryWorkspaceHiddenDeviceIds.mockResolvedValue([]);
});

const personalDeviceRow = () => ({
  deviceId: 'd-personal',
  hostname: 'laptop',
  lastSeen: '2024-01-01',
  online: true,
  platform: 'darwin',
});

const workspaceExecutionContext = () => ({
  serverDB: makeServerDB('ws-1'),
  toolManifestMap: {},
  userId: 'user-1',
  workspaceId: 'ws-1',
});

describe('remoteDeviceRuntime', () => {
  it('should have the correct identifier', () => {
    expect(remoteDeviceRuntime.identifier).toBe(RemoteDeviceIdentifier);
  });

  describe('factory', () => {
    it('should throw when userId is missing', () => {
      const context: ToolExecutionContext = {
        toolManifestMap: {},
      };

      expect(() => remoteDeviceRuntime.factory(context)).toThrow(
        'userId is required for Remote Device execution',
      );
    });

    it('should return a RemoteDeviceExecutionRuntime instance', () => {
      const context: ToolExecutionContext = {
        toolManifestMap: {},
        userId: 'user-1',
      };

      const runtime = remoteDeviceRuntime.factory(context);

      expect(runtime).toBeInstanceOf(RemoteDeviceExecutionRuntime);
    });

    /** @example Workspace discovery without a registry connection fails closed. */
    it('does not expose raw workspace Gateway devices when the database is unavailable', async () => {
      mockQueryDeviceList.mockResolvedValue([
        {
          deviceId: 'gateway-only-workspace-device',
          hostname: 'stale-client',
          lastSeen: '2026-09-09T00:00:00.000Z',
          online: true,
          platform: 'darwin',
        },
      ]);
      const context: ToolExecutionContext = {
        toolManifestMap: {},
        userId: 'user-1',
        workspaceId: 'workspace-1',
      };

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;
      const result = await runtime.listOnlineDevices();

      expect(mockQueryDeviceList).not.toHaveBeenCalled();
      expect(result.state).toEqual({ devices: [] });
    });

    it('should query only the personal pool when no workspaceId is in context', async () => {
      const context: ToolExecutionContext = {
        toolManifestMap: {},
        userId: 'user-1',
      };

      const mockDevices = [
        {
          deviceId: 'd1',
          hostname: 'host1',
          lastSeen: '2024-01-01',
          online: true,
          platform: 'darwin',
        },
      ];
      mockQueryDeviceList.mockResolvedValue(mockDevices);

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;

      const result = await runtime.listOnlineDevices();

      expect(mockQueryDeviceList).toHaveBeenCalledTimes(1);
      expect(mockQueryDeviceList).toHaveBeenCalledWith('user-1', undefined);
      expect(result.success).toBe(true);
    });

    it("lists the workspace devices plus the caller's own personal devices in a workspace run", async () => {
      const context: ToolExecutionContext = workspaceExecutionContext();

      const personalDevice = personalDeviceRow();
      const workspaceDevice = {
        deviceId: 'd-workspace',
        hostname: 'shared-mac',
        lastSeen: '2024-01-01',
        online: true,
        platform: 'darwin',
      };

      mockQueryDeviceList.mockImplementation(function (_userId: string, wsId?: string) {
        return Promise.resolve(wsId ? [workspaceDevice] : [personalDevice]);
      });
      mockQueryWorkspaceDevices.mockResolvedValue([
        { ...workspaceDevice, lastSeenAt: new Date(workspaceDevice.lastSeen) },
      ]);

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;

      const result = await runtime.listOnlineDevices();

      // Both pools are read, each under its own principal.
      expect(mockQueryDeviceList).toHaveBeenCalledWith('user-1', 'ws-1');
      expect(mockQueryDeviceList).toHaveBeenCalledWith('user-1', undefined);
      expect(result.success).toBe(true);
      const parsed = JSON.parse(result.content);
      expect(parsed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ deviceId: 'd-workspace', scope: 'workspace' }),
          expect.objectContaining({ deviceId: 'd-personal', scope: 'personal' }),
        ]),
      );
      expect(parsed).toHaveLength(2);
    });

    it('lists a personal device already shared into the workspace once, as its workspace enrollment', async () => {
      const context: ToolExecutionContext = workspaceExecutionContext();

      const personalDevice = personalDeviceRow();
      const sharedCopy = {
        deviceId: 'd-shared-copy',
        hostname: 'laptop',
        lastSeen: '2024-01-01',
        online: true,
        platform: 'darwin',
      };
      mockQueryDeviceList.mockImplementation(function (_userId: string, wsId?: string) {
        return Promise.resolve(wsId ? [sharedCopy] : [personalDevice]);
      });
      mockQueryWorkspaceDevices.mockResolvedValue([
        {
          ...sharedCopy,
          lastSeenAt: new Date(sharedCopy.lastSeen),
          sharedFromDeviceId: 'd-personal',
        },
      ]);

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;
      const parsed = JSON.parse((await runtime.listOnlineDevices()).content);

      expect(parsed).toEqual([
        expect.objectContaining({ deviceId: 'd-shared-copy', scope: 'workspace' }),
      ]);
    });

    it('keeps listing the workspace pool after a personal device was activated', async () => {
      const context: ToolExecutionContext = {
        ...workspaceExecutionContext(),
        activeDeviceScope: 'personal',
      };
      mockQueryDeviceList.mockImplementation(function (_userId: string, wsId?: string) {
        return Promise.resolve(
          wsId
            ? [
                {
                  deviceId: 'd-ws',
                  hostname: 'ws',
                  lastSeen: '2024-01-01',
                  online: true,
                  platform: 'linux',
                },
              ]
            : [personalDeviceRow()],
        );
      });
      mockQueryWorkspaceDevices.mockResolvedValue([
        { deviceId: 'd-ws', hostname: 'ws', lastSeenAt: new Date('2024-01-01'), platform: 'linux' },
      ]);

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;
      const parsed = JSON.parse((await runtime.listOnlineDevices()).content);

      expect(parsed.map((d: { deviceId: string }) => d.deviceId).sort()).toEqual([
        'd-personal',
        'd-ws',
      ]);
    });

    it("never lists the caller's personal devices to a share visitor", async () => {
      const context: ToolExecutionContext = {
        ...workspaceExecutionContext(),
        agentShareVisitor: { shareId: 'share-1' } as any,
      };
      mockQueryDeviceList.mockImplementation(function (_userId: string, wsId?: string) {
        return Promise.resolve(wsId ? [] : [personalDeviceRow()]);
      });

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;
      await runtime.listOnlineDevices();

      expect(mockQueryDeviceList).toHaveBeenCalledTimes(1);
      expect(mockQueryDeviceList).toHaveBeenCalledWith('user-1', 'ws-1');
    });

    it('recovers the workspace scope from the running agent when context.workspaceId is missing', async () => {
      const context: ToolExecutionContext = {
        agentId: 'agt-1',
        serverDB: makeServerDB('ws-1'),
        toolManifestMap: {},
        userId: 'user-1',
      };

      const personalDevice = personalDeviceRow();
      const workspaceDevice = {
        deviceId: 'd-workspace',
        hostname: 'shared-mac',
        lastSeen: '2024-01-01',
        online: true,
        platform: 'darwin',
      };
      mockQueryDeviceList.mockImplementation(function (_userId: string, wsId?: string) {
        return Promise.resolve(wsId ? [workspaceDevice] : [personalDevice]);
      });
      mockQueryWorkspaceDevices.mockResolvedValue([
        { ...workspaceDevice, lastSeenAt: new Date(workspaceDevice.lastSeen) },
      ]);

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;

      const result = await runtime.listOnlineDevices();

      // The recovered workspace id drives the workspace gateway pool query.
      expect(mockQueryDeviceList).toHaveBeenCalledWith('user-1', 'ws-1');
      const parsed = JSON.parse(result.content);
      expect(parsed).toEqual(
        expect.arrayContaining([expect.objectContaining({ deviceId: 'd-workspace' })]),
      );
    });

    it('stays personal-only when the running agent has no workspace', async () => {
      const context: ToolExecutionContext = {
        agentId: 'agt-personal',
        serverDB: makeServerDB(null),
        toolManifestMap: {},
        userId: 'user-1',
      };
      mockQueryDeviceList.mockResolvedValue([personalDeviceRow()]);

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;
      await runtime.listOnlineDevices();

      expect(mockQueryDeviceList).toHaveBeenCalledTimes(1);
      expect(mockQueryDeviceList).toHaveBeenCalledWith('user-1', undefined);
    });

    it('surfaces a DB-registered workspace device (with its alias) merged with gateway online status (no duplicate)', async () => {
      const context: ToolExecutionContext = workspaceExecutionContext();

      const gatewayWorkspaceDevice = {
        deviceId: 'd-ws',
        hostname: 'VM-7-11-ubuntu',
        lastSeen: '2024-01-02',
        online: true,
        platform: 'linux',
      };
      mockQueryDeviceList.mockImplementation(function (_userId: string, wsId?: string) {
        return Promise.resolve(wsId ? [gatewayWorkspaceDevice] : []);
      });
      mockQueryWorkspaceDevices.mockResolvedValue([
        {
          deviceId: 'd-ws',
          friendlyName: 'Build Server',
          hostname: 'VM-7-11-ubuntu',
          lastSeenAt: new Date('2024-01-01'),
          platform: 'linux',
        },
      ]);

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;
      const result = await runtime.listOnlineDevices();

      const parsed = JSON.parse(result.content);
      const wsEntries = parsed.filter((d: { deviceId: string }) => d.deviceId === 'd-ws');
      expect(wsEntries).toHaveLength(1);
      // The user-set alias is surfaced so the model/user can recognise it.
      expect(wsEntries[0]).toMatchObject({
        deviceId: 'd-ws',
        friendlyName: 'Build Server',
        online: true,
        scope: 'workspace',
      });
    });

    /** @example A registry outage cannot authorize raw workspace Gateway presence. */
    it('fails closed when the workspace DB lookup fails', async () => {
      const context: ToolExecutionContext = workspaceExecutionContext();

      mockQueryWorkspaceDevices.mockRejectedValue(new Error('db down'));
      mockQueryDeviceList.mockImplementation(function (_userId: string, wsId?: string) {
        return Promise.resolve(
          wsId
            ? [
                {
                  deviceId: 'd-ws',
                  hostname: 'VM-7-11-ubuntu',
                  lastSeen: '2024-01-02',
                  online: true,
                  platform: 'linux',
                },
              ]
            : [],
        );
      });

      const runtime = remoteDeviceRuntime.factory(context) as RemoteDeviceExecutionRuntime;
      const result = await runtime.listOnlineDevices();

      expect(result.state).toEqual({ devices: [] });
      expect(result.content).toContain('No online devices found');
    });
  });

  describe('device pool scope', () => {
    const online = (deviceId: string) => ({
      deviceId,
      hostname: deviceId,
      lastSeen: '2024-01-01',
      online: true,
      platform: 'linux',
    });
    const setup = (devicePoolId: string | undefined) => {
      mockQueryAgencyRouting.mockResolvedValue([{ agencyConfig: { devicePoolId } }]);
      const devices = [online('d-in-pool'), online('d-outside')];
      mockQueryDeviceList.mockResolvedValue(devices);
      mockQueryPersonal.mockResolvedValue(
        devices.map((d) => ({ ...d, lastSeenAt: new Date(d.lastSeen) })),
      );
      return remoteDeviceRuntime.factory({
        agentId: 'agt-1',
        serverDB: makeServerDB(null),
        toolManifestMap: {},
        userId: 'user-1',
      }) as RemoteDeviceExecutionRuntime;
    };

    it('lists only the devices of the pool an agent is bound to', async () => {
      mockMemberDeviceIds.mockResolvedValue(new Set(['d-in-pool']));
      const result = await setup('pool-1').listOnlineDevices();

      expect(mockMemberDeviceIds).toHaveBeenCalledWith('pool-1');
      expect((result.state as { devices: { deviceId: string }[] }).devices).toEqual([
        expect.objectContaining({ deviceId: 'd-in-pool' }),
      ]);
    });

    it('lists no device when the bound pool is outside the caller scope', async () => {
      mockMemberDeviceIds.mockResolvedValue(null);
      const result = await setup('pool-1').listOnlineDevices();

      expect(result.state).toEqual({ devices: [] });
    });

    it('lists every device of an agent without a pool', async () => {
      const result = await setup(undefined).listOnlineDevices();

      expect(mockMemberDeviceIds).not.toHaveBeenCalled();
      expect((result.state as { devices: unknown[] }).devices).toHaveLength(2);
    });
  });
});
