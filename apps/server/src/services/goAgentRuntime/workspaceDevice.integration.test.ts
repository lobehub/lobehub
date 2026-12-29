import { Code } from '@connectrpc/connect';
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  DeviceExecGrantModel,
  type ExecGrantCallerContext,
} from '@/database/models/deviceExecGrant';
import { deviceExecGrants, devices, users, workspaceMembers, workspaces } from '@/database/schemas';

import { resolveTerminalGrant, terminalGrantInput } from './terminalGrant';
import { workspaceDeviceGrant } from './workspaceDevice';

const db = await getTestDB();
const userId = 'ws-device-member';
const holder = 'ws-device-owner';
const other = 'ws-device-other';
const workspaceId = 'ws-device-one';
const second = 'ws-device-two';
const deviceId = 'same-hostname';
const actor = { userId, workspaceId };
const grants = new DeviceExecGrantModel(db, workspaceId);
const grant = () => grants.grant({ granteeId: userId, grantedBy: holder, deviceId });
/** What `assertDeviceExecAllowed` finds, then the access that comes of it. */
const access = async (by?: ExecGrantCallerContext) =>
  workspaceDeviceGrant(
    db,
    actor,
    deviceId,
    (await grants.acquireActive(deviceId, userId, by))?.grant.id,
  );
beforeEach(async () => {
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
    const opened = await access();
    const input = { ...actor, deviceId, deviceGrantRevision: opened!.deviceGrantRevision };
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
  it('requires both live memberships, a public registration and an unexpired grant for ordinary members', async () => {
    const member = and(
      eq(workspaceMembers.workspaceId, workspaceId),
      eq(workspaceMembers.userId, userId),
    );
    const read = () => access();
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
  it('takes only what a manager of the device approved, for running commands', async () => {
    const read = () => access();
    const { request } = await grants.request({ command: 'ls', deviceId, granteeId: userId });
    expect(await read()).toBeUndefined();
    await grants.decide({ decidedBy: holder, decision: 'reject', id: request.id });
    expect(await read()).toBeUndefined();
    // Has an Agent run in one directory, and one command session of a run.
    await db.insert(deviceExecGrants).values([
      {
        action: 'run',
        deviceId,
        granteeId: userId,
        scope: 'user',
        status: 'approved',
        workingDirectory: '/work',
        workspaceId,
      },
      { deviceId, granteeId: userId, operationId: 'op_go', status: 'approved', workspaceId },
    ]);
    expect(await read()).toBeUndefined();
    await grant();
    expect((await read())?.deviceOwnerId).toBe(holder);
  });
  it('keeps a terminal that a scoped approval opened, and nothing else', async () => {
    const by = { operationId: 'op_1798459200000_agt_a_tpc_asked_go_0123456789abcdef' };
    const ask = async (scope: 'once' | 'operation') => {
      const { request } = await grants.request({ deviceId, granteeId: userId, ...by });
      await grants.decide({
        decidedBy: holder,
        decision: 'approve',
        id: request.id,
        scope,
        target: by,
      });
      return request.id;
    };
    for (const scope of ['once', 'operation'] as const) {
      const id = await ask(scope);
      // Not for another run, and not for the person at a terminal of their own.
      expect(await access()).toBeUndefined();
      expect(
        await access({ operationId: 'op_1798459200000_agt_a_tpc_other_go_0123456789abcdef' }),
      ).toBeUndefined();
      const opened = await access(by);
      expect(opened?.deviceOwnerId).toBe(holder);
      if (scope === 'once') expect(await access(by)).toBeUndefined();
      const input = {
        ...actor,
        deviceId,
        deviceGrantRevision: opened!.deviceGrantRevision,
      };
      expect(await resolveTerminalGrant(db, input)).toEqual({ deviceOwnerId: holder });
      await grants.revokeById({ deviceId, id, revokedBy: holder });
      await expect(resolveTerminalGrant(db, input)).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
    }
  });
});
