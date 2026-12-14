// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { devices, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { getTestDB } from '../../core/getTestDB';
import { DeviceExecGrantModel } from '../deviceExecGrant';

const serverDB: LobeChatDatabase = await getTestDB();

beforeEach(async () => {
  await serverDB.insert(users).values({ id: 'admin-1' });
  await serverDB
    .insert(workspaces)
    .values({ id: 'ws-1', name: 'w', primaryOwnerId: 'admin-1', slug: 'w' } as any);
  await serverDB
    .insert(devices)
    .values({ deviceId: 'dev-1', identitySource: 'machine-id', userId: 'admin-1', workspaceId: 'ws-1' });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, 'admin-1'));
});

describe('DeviceExecGrantModel', () => {
  it('finds an active grant and ignores expired or revoked ones', async () => {
    const model = new DeviceExecGrantModel(serverDB, 'ws-1');
    const g = await model.create({ deviceId: 'dev-1', grantedBy: 'admin-1', subjectId: 'a1', subjectType: 'agent' });
    expect(await model.findActive({ deviceId: 'dev-1', subjectId: 'a1', subjectType: 'agent' })).toMatchObject({ id: g!.id });
    expect(await model.findActive({ deviceId: 'dev-1', subjectId: 'a1', subjectType: 'user' })).toBeUndefined();

    await model.revoke(g!.id, 'admin-1', 'test');
    expect(await model.findActive({ deviceId: 'dev-1', subjectId: 'a1', subjectType: 'agent' })).toBeUndefined();
  });

  it('caps lifetime at 30 days and replaces an existing active grant', async () => {
    const model = new DeviceExecGrantModel(serverDB, 'ws-1');
    const first = await model.create({ deviceId: 'dev-1', grantedBy: 'admin-1', subjectId: 'a1', subjectType: 'agent' });
    const second = await model.create({
      deviceId: 'dev-1', grantedBy: 'admin-1', subjectId: 'a1', subjectType: 'agent', ttlMs: 365 * 86_400_000,
    });
    expect(second!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 86_400_000);
    expect(await model.list()).toHaveLength(1);
    expect((await model.list({ includeInactive: true })).find((r) => r.id === first!.id)?.status).toBe('revoked');
  });

  it('returns undefined for an unknown device and does not cross workspaces', async () => {
    expect(await new DeviceExecGrantModel(serverDB, 'ws-1').create({ deviceId: 'nope', grantedBy: 'admin-1', subjectId: 'a', subjectType: 'agent' })).toBeUndefined();
    expect(await new DeviceExecGrantModel(serverDB, 'ws-2').create({ deviceId: 'dev-1', grantedBy: 'admin-1', subjectId: 'a', subjectType: 'agent' })).toBeUndefined();
  });

  it('cascades revocation by subject and by device', async () => {
    const model = new DeviceExecGrantModel(serverDB, 'ws-1');
    await model.create({ deviceId: 'dev-1', grantedBy: 'admin-1', subjectId: 'u1', subjectType: 'user' });
    await model.create({ deviceId: 'dev-1', grantedBy: 'admin-1', subjectId: 'a1', subjectType: 'agent' });
    expect(await model.revokeForSubject('user', ['u1'], 'admin-1', 'left')).toBe(1);
    expect(await model.revokeForDevice('dev-1', 'admin-1', 'offline')).toBe(1);
  });
});
