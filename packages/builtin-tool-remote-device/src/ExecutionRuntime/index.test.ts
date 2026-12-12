import { describe, expect, it, vi } from 'vitest';

import { RemoteDeviceExecutionRuntime } from './index';

const makeRuntime = (devices: any[]) =>
  new RemoteDeviceExecutionRuntime({
    queryDeviceList: async () => devices,
  });

describe('RemoteDeviceExecutionRuntime', () => {
  describe('listOnlineDevices', () => {
    it('filters offline devices and returns the online ones', async () => {
      const runtime = makeRuntime([
        { deviceId: 'd1', hostname: 'online-host', online: true, platform: 'darwin' },
        { deviceId: 'd2', hostname: 'offline-host', online: false, platform: 'win32' },
      ]);

      const result = await runtime.listOnlineDevices();

      expect(result.success).toBe(true);
      expect(JSON.parse(result.content)).toEqual([expect.objectContaining({ deviceId: 'd1' })]);
    });

    it('lists a sleeping managed cloud device as online', async () => {
      const runtime = makeRuntime([
        { deviceId: 'c1', hostname: 'cloud', managed: true, online: false, platform: 'linux' },
        { deviceId: 'd2', hostname: 'offline-host', online: false, platform: 'win32' },
      ]);

      const result = await runtime.listOnlineDevices();

      expect(result.state).toEqual({
        devices: [expect.objectContaining({ deviceId: 'c1', managed: true, online: true })],
      });
    });

    it('returns an actionable hint when no devices are online', async () => {
      const runtime = makeRuntime([
        { deviceId: 'd2', hostname: 'offline-host', online: false, platform: 'win32' },
      ]);

      const result = await runtime.listOnlineDevices();

      expect(result.success).toBe(true);
      expect(result.content).toContain('desktop application');
    });
  });

  describe('activateDevice', () => {
    it('activates an online device and returns metadata.activeDeviceId', async () => {
      const runtime = makeRuntime([
        { deviceId: 'd1', hostname: 'host', online: true, platform: 'darwin' },
      ]);

      const result = await runtime.activateDevice({ deviceId: 'd1' });

      expect(result.success).toBe(true);
      expect(result.state).toMatchObject({
        metadata: { activeDeviceId: 'd1' },
      });
    });

    it("records the activated device's scope so later calls address its pool", async () => {
      const runtime = makeRuntime([
        { deviceId: 'd1', hostname: 'host', online: true, platform: 'darwin', scope: 'personal' },
      ]);

      const result = await runtime.activateDevice({ deviceId: 'd1' });

      expect(result.state).toMatchObject({
        metadata: { activeDeviceId: 'd1', activeDeviceScope: 'personal' },
      });
    });

    it('returns a refresh-list recovery hint when the device is not online (stale list)', async () => {
      const runtime = makeRuntime([
        // The device the model saw as "online" moments ago is now gone — the
        // stale-list race. The error must point at listOnlineDevices, not be a
        // dead end that invites blind retries.
        { deviceId: 'd1', hostname: 'host', online: false, platform: 'darwin' },
      ]);

      const result = await runtime.activateDevice({ deviceId: 'd1' });

      expect(result.success).toBe(false);
      expect(result.content).toContain('not online or does not exist');
      expect(result.content).toContain('listOnlineDevices');
      expect(result.content).toContain('desktop application or cli');
    });

    it('returns the same recovery hint for an unknown device id', async () => {
      const runtime = makeRuntime([]);

      const result = await runtime.activateDevice({ deviceId: 'ghost' });

      expect(result.success).toBe(false);
      expect(result.content).toContain('listOnlineDevices');
    });

    it('reports what the host answers for an offline device it can start', async () => {
      const waking = {
        content: 'Device "managed-a" is starting now. Retry the same call.',
        error: { code: 'DEVICE_WAKING', message: 'starting' },
        success: false,
      };
      const resolveOfflineDevice = vi.fn().mockResolvedValue(waking);
      const runtime = new RemoteDeviceExecutionRuntime({
        queryDeviceList: async () => [],
        resolveOfflineDevice,
      });

      const result = await runtime.activateDevice({ deviceId: 'managed-a' });

      expect(resolveOfflineDevice).toHaveBeenCalledWith('managed-a');
      expect(result).toEqual(waking);
    });

    it('activates a sleeping cloud device at once when the host starts it', async () => {
      const resolveOfflineDevice = vi.fn().mockResolvedValue('starting');
      const runtime = new RemoteDeviceExecutionRuntime({
        queryDeviceList: async () => [
          {
            deviceId: 'c1',
            hostname: 'cloud',
            managed: true,
            online: false,
            platform: 'linux',
          } as any,
        ],
        resolveOfflineDevice,
      });

      const result = await runtime.activateDevice({ deviceId: 'c1' });

      expect(resolveOfflineDevice).toHaveBeenCalledWith('c1');
      expect(result.success).toBe(true);
      expect(result.content).toContain('starting now');
      expect(result.state).toMatchObject({
        activatedDevice: { deviceId: 'c1', online: true },
        metadata: { activeDeviceId: 'c1' },
      });
    });

    it('keeps the default answer when the host cannot start the device', async () => {
      const runtime = new RemoteDeviceExecutionRuntime({
        queryDeviceList: async () => [],
        resolveOfflineDevice: async () => undefined,
      });

      const result = await runtime.activateDevice({ deviceId: 'ghost' });

      expect(result.success).toBe(false);
      expect(result.content).toContain('listOnlineDevices');
    });
  });
});
