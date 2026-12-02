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

  describe('getEnvironmentBuildStatus', () => {
    it('returns sanitized build status and strips any unexpected secret fields', async () => {
      const getEnvironmentBuildStatus = vi.fn().mockResolvedValue({
        cacheStats: { hits: 2, misses: 1 },
        envId: 'env-1',
        envRevisionId: 'rev-1',
        errorMessage: 'apt-get failed',
        failedStep: 'bake.packages',
        id: 'build-1',
        phase: 'ENV_BUILD_PHASE_FAILED',
        secrets: { TOKEN: 'should-never-leak' },
        steps: [
          { cached: true, durationMs: '120', name: 'base', status: 'succeeded' },
          {
            durationMs: '4500',
            errorMessage: 'package not found',
            name: 'bake.packages',
            status: 'failed',
          },
        ],
      });

      const runtime = new RemoteDeviceExecutionRuntime({
        getEnvironmentBuildStatus,
        queryDeviceList: async () => [],
      });

      const result = await runtime.getEnvironmentBuildStatus({ buildId: 'build-1' });

      expect(getEnvironmentBuildStatus).toHaveBeenCalledWith('build-1');
      expect(result.success).toBe(true);
      expect(result.content).not.toContain('should-never-leak');
      const parsed = JSON.parse(result.content);
      expect(parsed).toMatchObject({
        failedStep: 'bake.packages',
        id: 'build-1',
        phase: 'ENV_BUILD_PHASE_FAILED',
      });
      expect(parsed).not.toHaveProperty('secrets');
    });

    it('rejects an empty buildId', async () => {
      const runtime = makeRuntime([]);
      const result = await runtime.getEnvironmentBuildStatus({ buildId: '   ' });
      expect(result.success).toBe(false);
      expect(result.content).toContain('buildId');
    });

    it('reports unavailable when the host does not wire build diagnostics', async () => {
      const runtime = makeRuntime([]);
      const result = await runtime.getEnvironmentBuildStatus({ buildId: 'build-1' });
      expect(result.success).toBe(false);
      expect(result.content).toContain('not available');
    });
  });

  describe('getEnvironmentBuildLogs', () => {
    it('returns sanitized incremental logs with offset and limitBytes', async () => {
      const getEnvironmentBuildLogs = vi.fn().mockResolvedValue({
        archived: false,
        content: 'Step 1/2: installing packages\n',
        eof: false,
        nextOffset: '29',
        secretHeader: 'must-not-leak',
      });

      const runtime = new RemoteDeviceExecutionRuntime({
        getEnvironmentBuildLogs,
        queryDeviceList: async () => [],
      });

      const result = await runtime.getEnvironmentBuildLogs({
        buildId: 'build-1',
        limitBytes: 8192,
        logOffset: '0',
      });

      expect(getEnvironmentBuildLogs).toHaveBeenCalledWith('build-1', {
        limitBytes: 8192,
        logOffset: '0',
      });
      expect(result.success).toBe(true);
      expect(result.content).not.toContain('must-not-leak');
      expect(JSON.parse(result.content)).toEqual({
        archived: false,
        buildId: 'build-1',
        content: 'Step 1/2: installing packages\n',
        eof: false,
        nextOffset: '29',
      });
    });

    it('surfaces authorization errors from the host service', async () => {
      const runtime = new RemoteDeviceExecutionRuntime({
        getEnvironmentBuildLogs: vi
          .fn()
          .mockRejectedValue(new Error('build does not belong to this scope')),
        queryDeviceList: async () => [],
      });

      const result = await runtime.getEnvironmentBuildLogs({ buildId: 'build-other' });

      expect(result.success).toBe(false);
      expect(result.content).toContain('does not belong to this scope');
    });
  });
});
