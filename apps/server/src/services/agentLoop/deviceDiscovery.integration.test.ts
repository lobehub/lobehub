import { create } from '@bufbuild/protobuf';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { devices, users } from '@/database/schemas';
import { GatewayRouteSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { resolveDevicePlan } from '../aiAgent/pipeline/toolDiscovery/devicePlan';
import { loopDeviceDiscovery, projectDeviceLookup } from './deviceDiscovery';

const listDevices = vi.hoisted(() => vi.fn());
vi.mock('./delivery', () => ({ viewService: () => ({ listDevices }) }));
const db = await getTestDB();
const userId = 'device-test-owner';
const other = 'device-test-other';
const deviceId = 'ordinary-cli';
const config = {
  LOOP_DEPLOYMENT_ID: 'device-test',
  LOOP_ENABLED_AGENTS: [],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:2345',
  LOOP_WORKER_URL: 'http://localhost:2346',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_DEVICE_RECEIPT_TOKEN: 'r'.repeat(32),
  LOOP_DEVICE_GATEWAY_URL: 'http://localhost:2347',
};
const route = create(GatewayRouteSchema, {
  engine: 'go-v1',
  mode: 'hybrid',
  agentAuthority: 'go',
  agentRouteVersion: 2n,
  deviceAuthority: 'edge',
  deviceRouteVersion: 3n,
});
const online = {
  authority: 'edge',
  routeVersion: 3n,
  deviceId,
  sessionEpoch: 245n,
  capabilitiesJson: '{"loopMcpV1":true}',
  platform: 'linux',
};
const discovery = () =>
  loopDeviceDiscovery({ db, userId }, config, route, { canUseDevice: true, requestedId: deviceId });
beforeEach(async () => {
  listDevices.mockReset().mockResolvedValue({ items: [online] });
  await db.insert(users).values([{ id: userId }, { id: other }]);
  await db.insert(devices).values([
    {
      userId,
      deviceId,
      identitySource: 'machine-id',
      platform: 'linux',
      hostname: 'friendly',
    },
    { userId: other, deviceId: 'other-cli', identitySource: 'machine-id', platform: 'linux' },
  ]);
});
afterEach(async () => {
  await db.delete(users).where(inArray(users.id, [userId, other]));
});

describe('independent gateway presence', () => {
  it('reuses the exact project pin within one admission and checks again on a new turn', async () => {
    const lookup = () => projectDeviceLookup({ db, userId }, config, route, false);
    const source = lookup(),
      policy = { canUseDevice: true, requestedId: deviceId };
    expect(source.reuse(policy)).toBeUndefined();
    expect(await source.check('other-cli')).toBe(false);
    expect(listDevices).not.toHaveBeenCalled();
    expect(await source.check(deviceId)).toBe(true);
    expect(await source.reuse(policy)?.read()).toMatchObject({ online: [{ deviceId }] });
    expect(source.reuse({ ...policy, canUseDevice: false })).toBeUndefined();
    expect(source.reuse({ ...policy, requestedId: 'other-cli' })).toBeUndefined();
    expect(listDevices).toHaveBeenCalledTimes(1);
    listDevices.mockResolvedValueOnce({ items: [] });
    expect(await lookup().check(deviceId)).toBe(false);
    expect(listDevices).toHaveBeenCalledTimes(2);
  });
  it('admits file changes only while both explicit device capabilities are present', async () => {
    const source = discovery();
    const update = async (caps: Record<string, unknown>) => {
      listDevices.mockResolvedValue({
        items: [{ ...online, capabilitiesJson: JSON.stringify(caps) }],
      });
      await source.read();
      return source.fileVersions.has(deviceId);
    };
    expect(await update({ loopDirectoryV1: true, loopFileVersionV1: true })).toBe(true);
    expect(await update({ loopDirectoryV1: true })).toBe(false);
    expect(await update({ loopFileVersionV1: true })).toBe(false);
    await expect(update({ loopDirectoryV1: true, loopFileVersionV1: 'true' })).rejects.toThrow();
    expect(source.fileVersions.size).toBe(0);
  });
  it('routes required CLI devices via Go without querying the old gateway', async () => {
    const source = discovery();
    const pool = await source.read();
    expect(listDevices).toHaveBeenCalledWith(
      { userId, workspaceId: '', deviceIds: [deviceId] },
      expect.anything(),
    );
    expect(pool.online).toMatchObject([
      { deviceId, scope: 'personal', hostname: 'friendly', ownedByCaller: true },
    ]);
    expect(source.mcp.has(deviceId)).toBe(true);
    const deviceSystemInfo = vi.fn();
    type Args = Parameters<typeof resolveDevicePlan>;
    const resolve = () =>
      resolveDevicePlan(
        {
          deviceDiscovery: source,
          db,
          userId,
          messageModel: { update: vi.fn() },
        } as unknown as Args[0],
        {
          canUseDevice: true,
          agentConfig: { agencyConfig: {} },
          assistantMessageId: 'msg',
          topicId: 'topic',
          runFacts: { deviceSystemInfo },
        } as unknown as Args[1],
        { requestedDeviceId: deviceId, requireDevice: true, isFixedDeviceTarget: false } as Args[2],
        { gatewayConfigured: source.configured, onlineDevices: pool.online },
      );
    await expect(resolve()).resolves.toMatchObject({
      activeDeviceId: deviceId,
      activeDeviceScope: 'personal',
    });
    expect(deviceSystemInfo).not.toHaveBeenCalled();
    pool.online = [];
    await expect(resolve()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });
  it('makes zero discovery calls for missing, unauthorized and disabled devices', async () => {
    for (const policy of [
      { canUseDevice: true, requestedId: 'other-cli' },
      { canUseDevice: false, requestedId: deviceId },
      { canUseDevice: true, target: 'none' },
    ]) {
      const source = loopDeviceDiscovery({ db, userId }, config, route, policy);
      await expect(source.read()).resolves.toMatchObject({ online: [] });
    }
    await expect(
      loopDeviceDiscovery({ db, userId }, config, undefined, { canUseDevice: true }).read(),
    ).resolves.toMatchObject({ online: [] });
    expect(listDevices).not.toHaveBeenCalled();
  });
  it('rejects unregistered, repeated, expired and stale-route results', async () => {
    for (const extra of [
      { deviceId: 'other-cli' },
      { routeVersion: 1n },
      { authority: 'go' },
      { sessionEpoch: 0n },
      { capabilitiesJson: '{"token":"secret"}' },
    ]) {
      listDevices.mockResolvedValueOnce({ items: [{ ...online, ...extra }] });
      await expect(discovery().read()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    }
    listDevices.mockResolvedValueOnce({ items: [online, online] });
    await expect(discovery().read()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });
});
