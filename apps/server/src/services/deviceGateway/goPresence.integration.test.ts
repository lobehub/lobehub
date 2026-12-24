import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { devices, users, workspaceMembers, workspaces } from '@/database/schemas';

import { DeviceGateway } from '.';

const db = await getTestDB();
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('@/envs/gateway', () => ({ gatewayEnv: {} }));

const [me, colleague, workspaceId] = ['go-presence-me', 'go-presence-colleague', 'go-presence-ws'];
const token = 'd'.repeat(32);
const seenAt = new Date('2026-12-01T00:00:00Z');

interface Question {
  deviceIds: string[];
  userId: string;
  workspaceId: string;
}
const asked: Question[] = [];
let status = 200;
/** Says that every device is connected, one more than it was asked about. */
const go = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const part of request) chunks.push(part as Buffer);
  const question: Question = JSON.parse(Buffer.concat(chunks).toString());
  if (
    request.url !== '/internal/v1/devices/presence' ||
    request.headers.authorization !== `Bearer ${token}`
  )
    return response.writeHead(401).end();
  asked.push(question);
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(
    JSON.stringify({
      devices: [...question.deviceIds, 'stranger'].map((deviceId) => ({
        authority: 'go',
        capabilities: { loopMcpV1: true, loopPtyV1: 'desktop' },
        deviceId,
        platform: 'darwin',
        routeVersion: 1,
        sessionEpoch: 7,
      })),
    }),
  );
});

beforeAll(async () => {
  go.listen(0, '127.0.0.1');
  await once(go, 'listening');
});
afterAll(() => go.close());

const enrolled = (deviceId: string, userId: string, workspace?: string) => ({
  deviceId,
  hostname: `${deviceId}.local`,
  identitySource: 'machine-id',
  lastSeenAt: seenAt,
  platform: 'linux',
  userId,
  visibility: workspace ? ('public' as const) : ('private' as const),
  workspaceId: workspace,
});

beforeEach(async () => {
  const url = `http://127.0.0.1:${(go.address() as AddressInfo).port}`;
  for (const [name, value] of Object.entries({
    APP_URL: 'http://localhost:3010',
    DEVICE_GATEWAY_URL: '',
    INTERNAL_RPC_PORT: '3313',
    INTERNAL_RPC_TOKENS: `loop=${'h'.repeat(32)}`,
    LOOP_DEPLOYMENT_ID: 'local',
    LOOP_DEVICE_GATEWAY_INTERNAL_URL: url,
    LOOP_DEVICE_GATEWAY_URL: 'https://devices.invalid',
    LOOP_DEVICE_RECEIPT_TOKEN: token,
    LOOP_ENABLED_AGENTS: '',
    LOOP_ENABLED_USERS: '',
    LOOP_GATEWAY_JWT_SECRET: 't'.repeat(32),
    LOOP_GATEWAY_URL: url,
    LOOP_SERVICE_TOKEN: 's'.repeat(32),
    LOOP_WORKER_URL: url,
  }))
    vi.stubEnv(name, value);
  await db.insert(users).values([{ id: me }, { id: colleague }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'One', primaryOwnerId: me, slug: workspaceId });
  await db.insert(workspaceMembers).values([
    { role: 'owner', userId: me, workspaceId },
    { userId: colleague, workspaceId },
  ]);
});
afterEach(async () => {
  asked.length = 0;
  status = 200;
  vi.unstubAllEnvs();
  await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId]));
  await db.delete(users).where(inArray(users.id, [me, colleague]));
});

describe('devices connected to the Go gateway', () => {
  it('asks about registered devices only, 64 at a time', async () => {
    await db
      .insert(devices)
      .values([
        ...Array.from({ length: 65 }, (_, i) => enrolled(`mine-${i}`, me)),
        enrolled('theirs', colleague),
        enrolled('shared', me, workspaceId),
      ]);
    const online = await new DeviceGateway().queryDeviceList(me);
    expect(asked.map((q) => q.deviceIds.length).sort()).toEqual([1, 64]);
    expect(asked.every((q) => q.userId === me && q.workspaceId === '')).toBe(true);
    expect(online).toHaveLength(65);
    expect(online.map((d) => d.deviceId)).not.toContain('stranger');
    expect(online.find((d) => d.deviceId === 'mine-3')).toEqual({
      channels: [{ channel: 'desktop', connectedAt: seenAt.toISOString(), connectionId: '7' }],
      deviceId: 'mine-3',
      hostname: 'mine-3.local',
      lastSeen: seenAt.toISOString(),
      online: true,
      platform: 'darwin',
    });
  });

  it('asks about the shared devices of a workspace in the name of who enrolled them', async () => {
    await db
      .insert(devices)
      .values([enrolled('a', me, workspaceId), enrolled('b', colleague, workspaceId)]);
    const online = await new DeviceGateway().queryDeviceList(me, workspaceId);
    expect(online.map((d) => d.deviceId).sort()).toEqual(['a', 'b']);
    expect(asked.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
      { deviceIds: ['b'], userId: colleague, workspaceId },
      { deviceIds: ['a'], userId: me, workspaceId },
    ]);
  });

  it('takes nothing for online while the gateway cannot say', async () => {
    await db.insert(devices).values(enrolled('a', me));
    status = 503;
    const gateway = new DeviceGateway();
    expect(await gateway.queryDeviceList(me)).toEqual([]);
    expect(await gateway.readDeviceList(me)).toBeNull();
    expect(await gateway.queryDeviceStatus(me)).toEqual({ deviceCount: 0, online: false });
    expect(asked).toHaveLength(3);
  });

  it('does not ask when devices connect to another gateway', async () => {
    await db.insert(devices).values(enrolled('a', me));
    vi.stubEnv('DEVICE_GATEWAY_URL', 'https://old.invalid');
    expect(await new DeviceGateway().queryDeviceList(me)).toEqual([]);
    expect(asked).toEqual([]);
  });
});
