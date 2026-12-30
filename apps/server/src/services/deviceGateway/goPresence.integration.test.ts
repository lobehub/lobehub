import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  devices,
  deviceWorkspaceBindings,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';

import { DeviceGateway } from '.';

const db = await getTestDB();
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('@/envs/gateway', () => ({ gatewayEnv: {} }));

const [me, colleague, workspaceId] = ['go-presence-me', 'go-presence-colleague', 'go-presence-ws'];
const token = 'd'.repeat(32);
const seenAt = new Date('2026-12-01T00:00:00Z');

interface Question {
  deviceIds: string[];
  mode?: string;
  userId?: string;
  workspaceId?: string;
}
const asked: Question[] = [];
let status = 200;
let canonicalStatus: number | undefined;
let canonicalOnlyIds: Set<string> | undefined;
let canonicalChannel: 'cli' | 'desktop' = 'desktop';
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
  const isCanonical = question.mode === 'canonical';
  const replyStatus = isCanonical && canonicalStatus !== undefined ? canonicalStatus : status;
  const matchedIds = canonicalOnlyIds
    ? question.deviceIds.filter((id) =>
        isCanonical ? canonicalOnlyIds!.has(id) : !canonicalOnlyIds!.has(id),
      )
    : question.deviceIds;
  response.writeHead(replyStatus, { 'Content-Type': 'application/json' }).end(
    JSON.stringify({
      devices: [...matchedIds, 'stranger'].map((deviceId) => ({
        authority: 'go',
        capabilities: { mcpV1: true, ptyV1: isCanonical ? canonicalChannel : 'desktop' },
        deviceId,
        platform: 'darwin',
        routeVersion: 1,
        sessionEpoch: isCanonical ? 11 : 7,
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
    INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
    JWKS_KEY: 'configured',
    AGENT_RUNTIME_DEPLOYMENT_ID: 'local',
    AGENT_RUNTIME_DEVICE_GATEWAY_INTERNAL_URL: url,
    AGENT_RUNTIME_DEVICE_GATEWAY_URL: 'https://devices.invalid',
    AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: token,
    AGENT_RUNTIME_GATEWAY_URL: url,
    AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
    AGENT_RUNTIME_WORKER_URL: url,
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
  canonicalStatus = undefined;
  canonicalOnlyIds = undefined;
  canonicalChannel = 'desktop';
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
    const legacyAsked = asked.filter((q) => !q.mode);
    const canonicalAsked = asked.filter((q) => q.mode === 'canonical');
    expect(legacyAsked.map((q) => q.deviceIds.length).sort()).toEqual([1, 64]);
    expect(legacyAsked.every((q) => q.userId === me && q.workspaceId === '')).toBe(true);
    expect(canonicalAsked.map((q) => q.deviceIds.length).sort()).toEqual([1, 64]);
    expect(online).toHaveLength(65);
    expect(online.map((d) => d.deviceId)).not.toContain('stranger');
    expect(online.find((d) => d.deviceId === 'mine-3')).toEqual({
      channels: [{ channel: 'desktop', connectedAt: seenAt.toISOString(), connectionId: '11' }],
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
    const legacyAsked = asked
      .filter((q) => !q.mode)
      .sort((a, b) => (a.userId ?? '').localeCompare(b.userId ?? ''));
    expect(legacyAsked).toEqual([
      { deviceIds: ['b'], userId: colleague, workspaceId },
      { deviceIds: ['a'], userId: me, workspaceId },
    ]);
  });

  it('surfaces a canonical single-connection personal device as online in bound workspaces and aliases legacy shadow rows', async () => {
    const [personal] = await db.insert(devices).values(enrolled('mac-canon', me)).returning();
    await db.insert(devices).values({
      ...enrolled('mac-shadow-ws', me, workspaceId),
      canonicalDeviceUuid: personal.id,
      sharedFromDeviceId: 'mac-canon',
    });
    await db.insert(deviceWorkspaceBindings).values({
      deviceUuid: personal.id,
      grantedBy: me,
      legacyDeviceId: 'mac-shadow-ws',
      revision: 'rev-1',
      visibility: 'public',
      workspaceId,
    });

    canonicalOnlyIds = new Set(['mac-canon']);
    canonicalChannel = 'cli';
    const online = await new DeviceGateway().queryDeviceList(colleague, workspaceId);
    expect(online.map((d) => d.deviceId).sort()).toEqual(['mac-canon', 'mac-shadow-ws']);
    expect(online.find((d) => d.deviceId === 'mac-shadow-ws')?.channels[0]?.channel).toBe('cli');
  });

  it('degrades gracefully when an older Go gateway rejects mode=canonical with 400', async () => {
    await db.insert(devices).values(enrolled('legacy-box', me));
    canonicalStatus = 400;
    const online = await new DeviceGateway().queryDeviceList(me);
    expect(online).toHaveLength(1);
    expect(online[0].deviceId).toBe('legacy-box');
    expect(online[0].channels[0]?.connectionId).toBe('7');
  });

  it('prefers canonical presence when both canonical and legacy connections are online', async () => {
    await db.insert(devices).values(enrolled('dual-box', me));
    canonicalChannel = 'cli';
    const online = await new DeviceGateway().queryDeviceList(me);
    expect(online).toHaveLength(1);
    expect(online[0].channels[0]).toMatchObject({ channel: 'cli', connectionId: '11' });
  });

  it('takes nothing for online while the gateway cannot say', async () => {
    await db.insert(devices).values(enrolled('a', me));
    status = 503;
    const gateway = new DeviceGateway();
    expect(await gateway.queryDeviceList(me)).toEqual([]);
    expect(await gateway.readDeviceList(me)).toBeNull();
    expect(await gateway.queryDeviceStatus(me)).toEqual({ deviceCount: 0, online: false });
    expect(asked.filter((q) => !q.mode)).toHaveLength(3);
  });

  it('does not ask when devices connect to another gateway', async () => {
    await db.insert(devices).values(enrolled('a', me));
    vi.stubEnv('DEVICE_GATEWAY_URL', 'https://old.invalid');
    expect(await new DeviceGateway().queryDeviceList(me)).toEqual([]);
    expect(asked).toEqual([]);
  });
});
