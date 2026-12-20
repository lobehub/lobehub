import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { devices, users, workspaceMembers, workspaces } from '@/database/schemas';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { GatewayRouteSchema, ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { loopDeviceDiscovery } from './deviceDiscovery';
import { resolveTerminalGrant, terminalGrantInput } from './terminalGrant';
import {
  assertWorkspaceDeviceGrant,
  bindWorkspaceDevice,
  receiptSubject,
  workspaceDeviceGrant,
} from './workspaceDevice';

const listDevices = vi.hoisted(() => vi.fn());
vi.mock('./delivery', () => ({ viewService: () => ({ listDevices }) }));
const db = await getTestDB();
const userId = 'ws-device-member';
const holder = 'ws-device-owner';
const other = 'ws-device-other';
const workspaceId = 'ws-device-one';
const second = 'ws-device-two';
const deviceId = 'same-hostname';
const actor = { userId, workspaceId };
const config = {
  LOOP_DEPLOYMENT_ID: 'ws-test',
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
const grants = new DeviceExecGrantModel(db, workspaceId);
const grant = () => grants.grant({ granteeId: userId, grantedBy: holder, deviceId });
const select = (request?: string, negotiated = true, workspace = workspaceId) =>
  loopDeviceDiscovery({ db, userId, workspaceId: workspace }, config, route, {
    canUseDevice: true,
    requestedId: request,
    canUseSharedDevice: negotiated,
  });
const tool = () =>
  create(ToolDefinitionSchema, {
    executor: 'device',
    apiName: 'runCommand',
    name: 'local',
    namespace: 'lobe-local-system',
    scopes: ['builtin', 'builtin'],
    target: deviceId,
  });
beforeEach(async () => {
  listDevices.mockReset().mockResolvedValue({
    items: [
      {
        deviceId,
        authority: 'edge',
        routeVersion: 3n,
        sessionEpoch: 23n,
        capabilitiesJson: '{"loopMcpV1":true}',
        platform: 'linux',
      },
    ],
  });
  await db.insert(users).values([userId, holder, other].map((id) => ({ id })));
  await db.insert(workspaces).values([
    { id: workspaceId, name: 'One', slug: workspaceId, primaryOwnerId: holder },
    { id: second, name: 'Two', slug: second, primaryOwnerId: other },
  ]);
  await db.insert(workspaceMembers).values([
    { workspaceId, userId: holder, role: 'owner' },
    { workspaceId, userId },
    { workspaceId: second, userId: other, role: 'owner' },
    { workspaceId: second, userId },
  ]);
  const device = {
    deviceId,
    identitySource: 'machine-id',
    platform: 'linux',
    hostname: 'controlled',
    visibility: 'public' as const,
  };
  await db.insert(devices).values([
    { ...device, workspaceId, userId: holder },
    { ...device, workspaceId: second, userId: other },
    { ...device, userId, visibility: 'private' },
  ]);
});
afterEach(async () => {
  await db.delete(workspaces).where(inArray(workspaces.id, [workspaceId, second]));
  await db.delete(users).where(inArray(users.id, [userId, holder, other]));
});
describe('public workspace device execution', () => {
  it('resolves the machine subject only for the original current terminal grant', async () => {
    await grant();
    const access = await workspaceDeviceGrant(db, actor, deviceId);
    const input = { ...actor, deviceId, deviceGrantRevision: access!.deviceGrantRevision };
    expect(terminalGrantInput.safeParse({ ...input, deviceOwnerId: other }).success).toBe(false);
    expect(await resolveTerminalGrant(db, input)).toEqual({ deviceOwnerId: holder });
    await expect(resolveTerminalGrant(db, { ...input, userId: other })).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await grants.revoke({ deviceId, granteeId: userId, revokedBy: holder });
    await expect(resolveTerminalGrant(db, input)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await grant();
    await expect(resolveTerminalGrant(db, input)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });
  it('requires exact, non-implicit access before disclosing online presence', async () => {
    expect((await select(deviceId).read()).online).toEqual([]);
    await grant();
    for (const source of [
      select(),
      select(deviceId, false),
      select(deviceId, true, second),
      select('absent'),
    ]) {
      expect((await source.read()).online).toEqual([]);
    }
    expect(listDevices).not.toHaveBeenCalled();
    const source = select(deviceId);
    const pool = await source.read();
    expect(pool.online).toMatchObject([{ deviceId, ownedByCaller: false, scope: 'workspace' }]);
    expect(pool.soleOwnDeviceId).toBeFalsy();
    expect(listDevices).toHaveBeenCalledWith(
      { userId: holder, workspaceId, deviceIds: [deviceId] },
      expect.anything(),
    );
    expect(JSON.stringify(pool.online)).not.toContain(holder);
    expect(source.mcp.has(deviceId)).toBe(false);
    expect(source.shared.get(deviceId)?.deviceOwnerId).toBe(holder);
  });
  it('binds only a built-in local tool and rejects altered owners, private MCP and connectors', async () => {
    await grant();
    const current = await workspaceDeviceGrant(db, actor, deviceId);
    expect(current).toBeDefined();
    for (const extra of [
      { namespace: 'lobe-heterogeneous-agent' },
      { namespace: 'lobe-remote-device' },
      { executor: 'browser' },
      { executor: 'plugin' },
      { scopes: ['connector', 'builtin'] },
      { scopes: ['builtin', 'builtin', 'mcp.device.v1'] },
    ])
      expect(bindWorkspaceDevice({ ...tool(), ...extra }, current)).toBe(false);
    const definition = tool();
    expect(bindWorkspaceDevice(definition, current)).toBe(true);
    const proposal = create(ProposalSchema, { deviceOwnerId: holder, target: deviceId });
    await expect(
      assertWorkspaceDeviceGrant(db, actor, definition, proposal),
    ).resolves.toBeUndefined();
    for (const invalid of [
      { ...proposal, deviceOwnerId: other },
      { ...proposal, target: 'renamed' },
    ]) {
      await expect(
        assertWorkspaceDeviceGrant(db, actor, definition, invalid),
      ).rejects.toMatchObject({ code: Code.PermissionDenied });
    }
    await expect(
      assertWorkspaceDeviceGrant(db, { ...actor, workspaceId: second }, definition, proposal),
    ).rejects.toMatchObject({ code: Code.PermissionDenied });
    expect(receiptSubject(actor, proposal)).toBe(holder);
    expect(receiptSubject(actor, undefined)).toBe(userId);
    expect(() => receiptSubject({ userId }, proposal)).toThrow();
  });
  it('fences previous proposals after revoke and re-grant and keeps the original receipt principal', async () => {
    await grant();
    const definition = tool();
    const proposal = create(ProposalSchema, { deviceOwnerId: holder, target: deviceId });
    bindWorkspaceDevice(definition, await workspaceDeviceGrant(db, actor, deviceId));
    await grants.revoke({ deviceId, granteeId: userId, revokedBy: holder });
    const check = () => assertWorkspaceDeviceGrant(db, actor, definition, proposal);
    await expect(check()).rejects.toMatchObject({ code: Code.PermissionDenied });
    await grant();
    await expect(check()).rejects.toMatchObject({ code: Code.PermissionDenied });
    expect(receiptSubject(actor, proposal)).toBe(holder);
  });
  it('requires both live memberships, a public registration and an unexpired grant for ordinary members', async () => {
    const member = and(
      eq(workspaceMembers.workspaceId, workspaceId),
      eq(workspaceMembers.userId, userId),
    );
    const read = () => workspaceDeviceGrant(db, actor, deviceId);
    await grants.grant({
      deviceId,
      grantedBy: holder,
      granteeId: userId,
      expiresAt: new Date(Date.now() - 5000),
    });
    expect(await read()).toBeUndefined();
    await db.update(workspaceMembers).set({ role: 'admin' }).where(member);
    expect((await read())?.deviceOwnerId).toBe(holder);
    await db
      .update(devices)
      .set({ visibility: 'private' })
      .where(eq(devices.workspaceId, workspaceId));
    expect(await read()).toBeUndefined();
    await db
      .update(devices)
      .set({ visibility: 'public' })
      .where(eq(devices.workspaceId, workspaceId));
    await grant();
    await db.update(workspaceMembers).set({ role: 'viewer' }).where(member);
    expect(await read()).toBeUndefined();
    await db.update(workspaceMembers).set({ role: 'member' }).where(member);
    expect((await read())?.deviceOwnerId).toBe(holder);
    await db
      .update(workspaceMembers)
      .set({ deletedAt: new Date() })
      .where(
        and(eq(workspaceMembers.userId, holder), eq(workspaceMembers.workspaceId, workspaceId)),
      );
    expect(await read()).toBeUndefined();
  });
});
