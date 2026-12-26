// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deviceExecGrants, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DeviceExecGrantModel } from '../deviceExecGrant';

const serverDB: LobeChatDatabase = await getTestDB();

const owner = 'exec-grant-touch-cov-owner';
const member = 'exec-grant-touch-cov-member';
const wsId = 'exec-grant-touch-cov-ws';
const otherWsId = 'exec-grant-touch-cov-ws-other';

const readGrant = async (id: string) =>
  (await serverDB.select().from(deviceExecGrants).where(eq(deviceExecGrants.id, id)))[0];

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [owner, member]));
  await serverDB.insert(users).values([{ id: owner }, { id: member }]);
  await serverDB.insert(workspaces).values([
    { id: wsId, name: 'WS', primaryOwnerId: owner, slug: wsId },
    { id: otherWsId, name: 'Other WS', primaryOwnerId: owner, slug: otherWsId },
  ]);
});

afterEach(async () => {
  vi.useRealTimers();
  // Workspaces and grants cascade from the users.
  await serverDB.delete(users).where(inArray(users.id, [owner, member]));
});

describe('DeviceExecGrantModel.touch', () => {
  it('stamps lastUsedAt on the grant of its own workspace', async () => {
    const model = new DeviceExecGrantModel(serverDB, wsId);
    const grant = await model.grant({ deviceId: 'dev-touch', grantedBy: owner, granteeId: member });
    expect(grant.lastUsedAt).toBeNull();

    const usedAt = new Date('2026-12-01T08:30:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(usedAt);
    await model.touch(grant.id);
    vi.useRealTimers();

    const stored = await readGrant(grant.id);
    expect(stored.lastUsedAt?.toISOString()).toBe(usedAt.toISOString());
    // The touch is visible through the active lookup the exec path uses.
    expect((await model.findActive('dev-touch', member))?.lastUsedAt?.toISOString()).toBe(
      usedAt.toISOString(),
    );
  });

  it('does not touch a grant that belongs to another workspace', async () => {
    const otherModel = new DeviceExecGrantModel(serverDB, otherWsId);
    const foreign = await otherModel.grant({
      deviceId: 'dev-touch',
      grantedBy: owner,
      granteeId: member,
    });

    await new DeviceExecGrantModel(serverDB, wsId).touch(foreign.id);

    expect((await readGrant(foreign.id)).lastUsedAt).toBeNull();
  });

  it('only touches the named grant, not other grants in the same workspace', async () => {
    const model = new DeviceExecGrantModel(serverDB, wsId);
    const used = await model.grant({ deviceId: 'dev-a', grantedBy: owner, granteeId: member });
    const idle = await model.grant({ deviceId: 'dev-b', grantedBy: owner, granteeId: member });

    await model.touch(used.id);

    expect((await readGrant(used.id)).lastUsedAt).toBeInstanceOf(Date);
    expect((await readGrant(idle.id)).lastUsedAt).toBeNull();
  });
});
