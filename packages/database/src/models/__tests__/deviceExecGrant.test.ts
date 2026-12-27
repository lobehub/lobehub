// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deviceExecGrants, devices, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DeviceExecGrantModel } from '../deviceExecGrant';

const serverDB: LobeChatDatabase = await getTestDB();

const owner = 'exec-grant-owner';
const member = 'exec-grant-member';
const wsId = 'exec-grant-ws';
const model = new DeviceExecGrantModel(serverDB, wsId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: owner }, { id: member }]);
  await serverDB
    .insert(workspaces)
    .values({ id: wsId, name: 'WS', primaryOwnerId: owner, slug: wsId });
});

afterEach(async () => {
  await serverDB.delete(deviceExecGrants);
  await serverDB.delete(devices);
  await serverDB.delete(users);
});

describe('DeviceExecGrantModel', () => {
  it('finds nothing before a grant and the grant after it', async () => {
    expect(await model.findActive('dev-1', member)).toBeUndefined();
    await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member });
    expect((await model.findActive('dev-1', member))?.granteeId).toBe(member);
  });

  it('scopes a grant to its device, member and workspace', async () => {
    await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member });
    expect(await model.findActive('dev-2', member)).toBeUndefined();
    expect(await model.findActive('dev-1', owner)).toBeUndefined();
    expect(
      await new DeviceExecGrantModel(serverDB, 'other-ws').findActive('dev-1', member),
    ).toBeUndefined();
  });

  it('ignores an expired grant', async () => {
    await model.grant({
      deviceId: 'dev-1',
      expiresAt: new Date(Date.now() - 1000),
      grantedBy: owner,
      granteeId: member,
    });
    expect(await model.findActive('dev-1', member)).toBeUndefined();
  });

  it('revokes, keeping the row for audit', async () => {
    await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member });
    expect(await model.revoke({ deviceId: 'dev-1', granteeId: member, revokedBy: owner })).toBe(
      true,
    );
    expect(await model.findActive('dev-1', member)).toBeUndefined();
    expect(await model.revoke({ deviceId: 'dev-1', granteeId: member, revokedBy: owner })).toBe(
      false,
    );
    const rows = await serverDB.select().from(deviceExecGrants);
    expect(rows).toHaveLength(1);
    expect(rows[0].revokedBy).toBe(owner);
  });

  it('keeps one active grant per member and device when granted again', async () => {
    await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member });
    await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member });
    expect(await model.listActive('dev-1')).toHaveLength(1);
  });

  it('stores the note, trimmed, and leaves it null when blank', async () => {
    await model.grant({
      deviceId: 'dev-1',
      grantedBy: owner,
      granteeId: member,
      note: '  deploy staging this week ',
    });
    expect((await model.findActive('dev-1', member))?.note).toBe('deploy staging this week');
    await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member, note: '   ' });
    expect((await model.findActive('dev-1', member))?.note).toBeNull();
  });

  it('lists grants with their device and people, dropping devices that left the workspace', async () => {
    await serverDB.update(users).set({ fullName: 'Member A' }).where(eq(users.id, member));
    await serverDB.insert(devices).values({
      deviceId: 'dev-1',
      friendlyName: 'Build box',
      identitySource: 'machine-id',
      userId: owner,
      visibility: 'public',
      workspaceId: wsId,
    });
    await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member, note: 'deploy' });
    await model.grant({ deviceId: 'gone', grantedBy: owner, granteeId: member });

    const rows = await model.listActiveWithContext();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      device: { enrollerUserId: owner, friendlyName: 'Build box', visibility: 'public' },
      deviceId: 'dev-1',
      grantedBy: { id: owner },
      grantee: { fullName: 'Member A', id: member },
      note: 'deploy',
    });
  });

  describe('requests', () => {
    it('keeps one pending request per member and device, refreshing its command', async () => {
      const first = await model.request({ command: 'ls', deviceId: 'dev-1', granteeId: member });
      const again = await model.request({ command: 'pwd', deviceId: 'dev-1', granteeId: member });
      expect(first.created).toBe(true);
      expect(again.created).toBe(false);
      expect(again.request.id).toBe(first.request.id);
      expect(again.request.requestedCommand).toBe('pwd');
      expect(first.request.grantedBy).toBeNull();
    });

    it('does not let a pending request pass as a grant', async () => {
      await model.request({ deviceId: 'dev-1', granteeId: member });
      expect(await model.findActive('dev-1', member)).toBeUndefined();
      expect(await model.listActive('dev-1')).toHaveLength(0);
      expect(await model.listOpen('dev-1')).toHaveLength(1);
    });

    it('turns an approved request into the active grant, replacing an earlier one', async () => {
      await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member });
      const { request } = await model.request({ deviceId: 'dev-1', granteeId: member });
      const expiresAt = new Date(Date.now() + 3_600_000);
      const approved = await model.decide({
        decidedBy: owner,
        decision: 'approve',
        expiresAt,
        id: request.id,
      });
      expect(approved).toMatchObject({ grantedBy: owner, status: 'approved' });
      const active = await model.listActive('dev-1');
      expect(active.map((g) => g.id)).toEqual([request.id]);
      expect(active[0].expiresAt?.getTime()).toBe(expiresAt.getTime());
    });

    it('closes a rejected request, and decides a request only once', async () => {
      const { request } = await model.request({ deviceId: 'dev-1', granteeId: member });
      const rejected = await model.decide({ decidedBy: owner, decision: 'reject', id: request.id });
      expect(rejected).toMatchObject({ revokedBy: owner, status: 'rejected' });
      expect(await model.listOpen('dev-1')).toHaveLength(0);
      expect(
        await model.decide({ decidedBy: owner, decision: 'approve', id: request.id }),
      ).toBeUndefined();
      expect(await model.findActive('dev-1', member)).toBeUndefined();
    });

    it('starts a new request after the earlier one was rejected', async () => {
      const first = await model.request({ deviceId: 'dev-1', granteeId: member });
      await model.decide({ decidedBy: owner, decision: 'reject', id: first.request.id });
      const second = await model.request({ deviceId: 'dev-1', granteeId: member });
      expect(second.created).toBe(true);
      expect(second.request.id).not.toBe(first.request.id);
    });

    it('cuts a long command', async () => {
      const { request } = await model.request({
        command: 'x'.repeat(2000),
        deviceId: 'dev-1',
        granteeId: member,
      });
      expect(request.requestedCommand).toHaveLength(500);
    });
  });

  describe('concurrency', () => {
    it('shares one row between concurrent requests from the same member', async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => model.request({ deviceId: 'dev-1', granteeId: member })),
      );
      expect(new Set(results.map((r) => r.request.id)).size).toBe(1);
      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(await model.listOpen('dev-1')).toHaveLength(1);
    });

    it('lets only the first of two decisions win', async () => {
      const { request } = await model.request({ deviceId: 'dev-1', granteeId: member });
      const [first, second] = await Promise.all([
        model.decide({ decidedBy: owner, decision: 'approve', id: request.id }),
        model.decide({ decidedBy: owner, decision: 'reject', id: request.id }),
      ]);
      expect([first, second].filter(Boolean)).toHaveLength(1);
      const [row] = await serverDB
        .select()
        .from(deviceExecGrants)
        .where(eq(deviceExecGrants.id, request.id));
      expect(row.status === 'approved' ? row.revokedAt : row.status).toEqual(
        row.status === 'approved' ? null : 'rejected',
      );
    });

    it.each(['grant', 'decide'])('closes all pending runs on user-wide %s', async (action) => {
      const params = { deviceId: 'dev-1', granteeId: member };
      const { request } = await model.request({ ...params, operationId: 'run-a' });
      await model.request({ ...params, operationId: 'run-b' });
      if (action === 'grant') await model.grant({ ...params, grantedBy: owner });
      else await model.decide({ decidedBy: owner, decision: 'approve', id: request.id });
      expect(await model.listOpen(params.deviceId)).toEqual([
        expect.objectContaining({ scope: 'user', status: 'approved' }),
      ]);
    });

    it('turns a pending request into the grant when a manager grants directly', async () => {
      const { request } = await model.request({ deviceId: 'dev-1', granteeId: member });
      const granted = await model.grant({ deviceId: 'dev-1', grantedBy: owner, granteeId: member });
      expect(granted.id).toBe(request.id);
      expect(granted.status).toBe('approved');
      expect(await model.listOpen('dev-1')).toHaveLength(1);
    });
  });
});
