// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, agents, deviceExecGrants, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import {
  DEVICE_STREAM_REASON_MAX,
  DeviceStreamGrantModel,
  type DeviceStreamScreen,
} from '../deviceStreamGrant';

const serverDB: LobeChatDatabase = await getTestDB();

const owner = 'stream-grant-owner';
const member = 'stream-grant-member';
const wsId = 'stream-grant-ws';
const deviceId = 'stream-device-1';
const screen: DeviceStreamScreen = { ownerId: owner, personalDeviceId: 'personal-1' };
const otherScreen: DeviceStreamScreen = { ownerId: owner, personalDeviceId: 'personal-2' };

const model = new DeviceStreamGrantModel(serverDB, wsId, screen);

const future = () => new Date(Date.now() + 60 * 60 * 1000);

const ask = (over: Partial<Parameters<DeviceStreamGrantModel['request']>[0]> = {}) => ({
  access: 'view' as const,
  deviceId,
  granteeId: member,
  reason: 'check the build',
  ...over,
});

const approve = (
  id: string,
  over: { access?: 'control' | 'view'; expiresAt?: Date; followRun?: boolean } = {},
) => {
  const decision: 'approve' = 'approve';
  return model.decide({
    access: over.access ?? 'view',
    decidedBy: owner,
    decision,
    expiresAt: over.expiresAt ?? future(),
    followRun: over.followRun ?? false,
    id,
  });
};

beforeEach(async () => {
  await serverDB.delete(deviceExecGrants);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: owner }, { id: member }]);
  await serverDB
    .insert(workspaces)
    .values({ id: wsId, name: 'WS', primaryOwnerId: owner, slug: wsId });
});

afterEach(async () => {
  await serverDB.delete(deviceExecGrants);
  await serverDB.delete(agentOperations).where(eq(agentOperations.workspaceId, wsId));
  await serverDB.delete(users);
});

describe('DeviceStreamGrantModel', () => {
  it('opens a pending request and reports it as created', async () => {
    const { created, request } = await model.request(ask({ access: 'control' }));

    expect(created).toBe(true);
    expect(request.action).toBe('control');
    expect(request.status).toBe('pending');
    expect(request.granteeId).toBe(member);
    expect(request.workspaceId).toBe(wsId);
    expect(request.operationId).toBeNull();
    expect(request.requestContext).toEqual({ screen });
  });

  it('refreshes the reason when the same ask comes again', async () => {
    const first = await model.request(ask({ reason: 'first' }));
    const second = await model.request(ask({ reason: 'second' }));

    expect(second.created).toBe(false);
    expect(second.request.id).toBe(first.request.id);
    expect(second.request.note).toBe('second');
    expect(await serverDB.select().from(deviceExecGrants)).toHaveLength(1);
  });

  it('trims the reason, cuts it at the limit, and keeps none when blank', async () => {
    const { request } = await model.request(
      ask({ reason: `  ${'x'.repeat(DEVICE_STREAM_REASON_MAX + 50)}  ` }),
    );
    expect(request.note).toBe('x'.repeat(DEVICE_STREAM_REASON_MAX));

    const blank = await model.request(ask({ access: 'control', reason: '   ' }));
    expect(blank.request.note).toBeNull();
  });

  it('revokes a pending ask left on another screen of the computer', async () => {
    const first = await model.request(ask());
    const moved = new DeviceStreamGrantModel(serverDB, wsId, otherScreen);
    const second = await moved.request(ask());

    expect(second.created).toBe(true);
    expect(second.request.id).not.toBe(first.request.id);

    const [old] = await serverDB
      .select()
      .from(deviceExecGrants)
      .where(eq(deviceExecGrants.id, first.request.id));
    expect(old.revokedAt).not.toBeNull();
  });

  it('finds a grant by id within the workspace', async () => {
    const { request } = await model.request(ask());

    expect((await model.findById(request.id))?.id).toBe(request.id);
    expect(
      await new DeviceStreamGrantModel(serverDB, 'other-ws', screen).findById(request.id),
    ).toBeUndefined();
    expect(await model.findById('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('never reads, touches or revokes a grant to run commands', async () => {
    const [execGrant] = await serverDB
      .insert(deviceExecGrants)
      .values({
        action: 'exec',
        deviceId,
        expiresAt: future(),
        granteeId: member,
        status: 'approved',
        workspaceId: wsId,
      })
      .returning();

    expect(await model.findById(execGrant.id)).toBeUndefined();
    await model.touch(execGrant.id, new Date());
    expect(await model.revoke({ deviceId, id: execGrant.id, revokedBy: owner })).toBeUndefined();
    expect(await model.listOpen(deviceId)).toHaveLength(0);

    const [row] = await serverDB
      .select()
      .from(deviceExecGrants)
      .where(eq(deviceExecGrants.id, execGrant.id));
    expect(row.lastUsedAt).toBeNull();
    expect(row.revokedAt).toBeNull();
  });

  it('answers a pending request with less access than was asked, for a while', async () => {
    const { request } = await model.request(ask({ access: 'control' }));
    const expiresAt = future();
    const approved = await model.decide({
      access: 'view',
      decidedBy: owner,
      decision: 'approve',
      expiresAt,
      followRun: false,
      id: request.id,
    });

    expect(approved?.status).toBe('approved');
    expect(approved?.action).toBe('view');
    expect(approved?.scope).toBe('user');
    expect(approved?.grantedBy).toBe(owner);
    expect(approved?.expiresAt).toEqual(expiresAt);
  });

  it('refuses to answer a request to watch with control', async () => {
    const { request } = await model.request(ask({ access: 'view' }));

    await expect(approve(request.id, { access: 'control' })).rejects.toThrow(
      'A request to watch cannot be answered with control',
    );

    const [row] = await serverDB
      .select()
      .from(deviceExecGrants)
      .where(eq(deviceExecGrants.id, request.id));
    expect(row.status).toBe('pending');
  });

  it('needs a run to follow when the grant is to end with one', async () => {
    const { request } = await model.request(ask());

    await expect(approve(request.id, { followRun: true })).rejects.toThrow(/needs operationId/);
  });

  it('approves a request to follow its run, with operation scope', async () => {
    await serverDB
      .insert(agentOperations)
      .values({ id: 'stream-op-follow', status: 'running', userId: owner, workspaceId: wsId });
    const { request } = await model.request(ask({ operationId: 'stream-op-follow' }));
    const approved = await approve(request.id, { followRun: true });

    expect(approved?.scope).toBe('operation');
    expect(approved?.operationId).toBe('stream-op-follow');
  });

  it('rejects a pending request, keeping the row for audit', async () => {
    const { request } = await model.request(ask());
    const rejected = await model.decide({
      decidedBy: owner,
      decision: 'reject',
      id: request.id,
    });

    expect(rejected?.status).toBe('rejected');
    expect(rejected?.revokedBy).toBe(owner);
    expect(rejected?.revokedAt).not.toBeNull();
    expect(
      await model.decide({ decidedBy: owner, decision: 'reject', id: request.id }),
    ).toBeUndefined();
  });

  it('answers nothing once the request is no longer pending', async () => {
    const { request } = await model.request(ask());
    expect(await approve(request.id)).toBeDefined();
    expect(await approve(request.id)).toBeUndefined();
    expect(
      await model.decide({ decidedBy: owner, decision: 'reject', id: request.id }),
    ).toBeUndefined();
  });

  it('finds the active grant that covers the access asked', async () => {
    const { request } = await model.request(ask({ access: 'control' }));
    await approve(request.id, { access: 'control' });

    expect((await model.findActive(deviceId, member, 'control'))?.action).toBe('control');
    // Watching goes on with the grant to control.
    expect((await model.findActive(deviceId, member, 'view'))?.action).toBe('control');
  });

  it('does not let a grant to watch answer a call to control', async () => {
    const { request } = await model.request(ask({ access: 'view' }));
    await approve(request.id, { access: 'view' });

    expect(await model.findActive(deviceId, member, 'control')).toBeUndefined();
    expect((await model.findActive(deviceId, member, 'view'))?.action).toBe('view');
  });

  it('ignores an expired grant, and one taken back', async () => {
    const expired = await model.request(ask());
    await model.decide({
      access: 'view',
      decidedBy: owner,
      decision: 'approve',
      expiresAt: new Date(Date.now() - 1000),
      followRun: false,
      id: expired.request.id,
    });
    expect(await model.findActive(deviceId, member, 'view')).toBeUndefined();

    const live = await model.request(ask({ access: 'control' }));
    await approve(live.request.id, { access: 'control' });
    expect(await model.findActive(deviceId, member, 'control')).toBeDefined();

    await model.revoke({ deviceId, id: live.request.id, revokedBy: owner });
    expect(await model.findActive(deviceId, member, 'control')).toBeUndefined();
  });

  it('counts an operation grant only while its run is in flight', async () => {
    await serverDB
      .insert(agentOperations)
      .values({ id: 'stream-op-live', status: 'running', userId: owner, workspaceId: wsId });
    const { request } = await model.request(ask({ operationId: 'stream-op-live' }));
    await approve(request.id, { followRun: true });
    expect(await model.findActive(deviceId, member, 'view')).toBeDefined();

    await serverDB
      .update(agentOperations)
      .set({ status: 'done' })
      .where(eq(agentOperations.id, 'stream-op-live'));
    expect(await model.findActive(deviceId, member, 'view')).toBeUndefined();
  });

  it('does not carry a grant over to another screen of the computer', async () => {
    const { request } = await model.request(ask());
    await approve(request.id);

    const moved = new DeviceStreamGrantModel(serverDB, wsId, otherScreen);
    expect(await moved.findActive(deviceId, member, 'view')).toBeUndefined();
    expect((await model.findActive(deviceId, member, 'view'))?.id).toBe(request.id);
  });

  it('finds the pending request of the member on the device', async () => {
    const { request } = await model.request(ask());

    expect((await model.findPending(deviceId, member))?.id).toBe(request.id);
    expect(await model.findPending('other-device', member)).toBeUndefined();
    expect(await model.findPending(deviceId, owner)).toBeUndefined();

    await model.decide({ decidedBy: owner, decision: 'reject', id: request.id });
    expect(await model.findPending(deviceId, member)).toBeUndefined();
  });

  it('marks a grant used within its workspace only', async () => {
    const { request } = await model.request(ask());
    await approve(request.id);
    const usedAt = new Date();

    await model.touch(request.id, usedAt);
    const [row] = await serverDB
      .select()
      .from(deviceExecGrants)
      .where(eq(deviceExecGrants.id, request.id));
    expect(row.lastUsedAt).toEqual(usedAt);

    const later = new Date(usedAt.getTime() + 60_000);
    await new DeviceStreamGrantModel(serverDB, 'other-ws', screen).touch(request.id, later);
    const [unchanged] = await serverDB
      .select()
      .from(deviceExecGrants)
      .where(eq(deviceExecGrants.id, request.id));
    expect(unchanged.lastUsedAt).toEqual(usedAt);
  });

  it('closes a grant once, and reports nothing the second time', async () => {
    const { request } = await model.request(ask());
    const revoked = await model.revoke({ deviceId, id: request.id, revokedBy: owner });

    expect(revoked?.revokedBy).toBe(owner);
    expect(revoked?.revokedAt).not.toBeNull();
    expect(await model.revoke({ deviceId, id: request.id, revokedBy: owner })).toBeUndefined();
    expect(
      await model.revoke({ deviceId: 'other-device', id: request.id, revokedBy: owner }),
    ).toBeUndefined();
  });

  it('lists who may watch and who is asking, with the run they follow', async () => {
    await serverDB.insert(agents).values({ id: 'stream-agent', title: 'Watcher', userId: owner });
    await serverDB.insert(agentOperations).values({
      agentId: 'stream-agent',
      id: 'stream-op-open',
      status: 'running',
      userId: owner,
      workspaceId: wsId,
    });

    const waiting = await model.request(
      ask({ access: 'control', operationId: 'stream-op-open', reason: 'look at the log' }),
    );
    const live = await model.request(ask({ access: 'view' }));
    await approve(live.request.id, { access: 'view' });

    const open = await model.listOpen(deviceId);
    expect(open).toHaveLength(2);

    const asked = open.find((row) => row.id === waiting.request.id);
    if (!asked) throw new Error('the pending request is missing from the open list');
    expect(asked.status).toBe('pending');
    expect(asked.access).toBe('control');
    expect(asked.reason).toBe('look at the log');
    expect(asked.agent).toEqual({ id: 'stream-agent', title: 'Watcher' });
    expect(asked.grantee).toEqual({ avatar: null, fullName: null, id: member, username: null });

    const granted = open.find((row) => row.id === live.request.id);
    if (!granted) throw new Error('the approved grant is missing from the open list');
    expect(granted.status).toBe('approved');
    expect(granted.access).toBe('view');
    expect(granted.scope).toBe('user');
    expect(granted.agent).toBeNull();
    expect(granted.expiresAt).not.toBeNull();

    // Another device in the workspace sees none of them.
    expect(await model.listOpen('other-device')).toHaveLength(0);
  });
});
