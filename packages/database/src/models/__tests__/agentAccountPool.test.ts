// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentProviderAccounts, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentAccountPoolModel } from '../agentAccountPool';
import { UserModel } from '../user';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'account-pool-admin';
const teammateId = 'account-pool-teammate';
const workspaceId = 'account-pool-workspace';

const insertAccount = async (values: Partial<typeof agentProviderAccounts.$inferInsert>) => {
  const [row] = await serverDB
    .insert(agentProviderAccounts)
    .values({ provider: 'claude-code', userId, ...values })
    .returning();
  return row;
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: teammateId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Account Pool Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentAccountPoolModel', () => {
  it('shares a workspace pool with every member and hides it from personal scope', async () => {
    const admin = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    const pool = await admin.create({ name: 'Team pool', provider: 'claude-code' });
    expect(pool.workspaceId).toBe(workspaceId);

    const teammate = new AgentAccountPoolModel(serverDB, teammateId, workspaceId);
    expect((await teammate.list()).map((p) => p.id)).toEqual([pool.id]);
    expect(await teammate.findById(pool.id)).toMatchObject({ id: pool.id, members: [] });

    const personal = new AgentAccountPoolModel(serverDB, userId);
    expect(await personal.list()).toEqual([]);
    expect(await personal.findById(pool.id)).toBeNull();
    expect(await personal.delete(pool.id)).toBe(false);
  });

  it('updates and deletes a pool, cascading its members', async () => {
    const model = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Draft', provider: 'claude-code' });
    const account = await insertAccount({ visibility: 'public', workspaceId });
    await model.setMember(pool.id, account.id);

    const updated = await model.update(pool.id, { description: 'Shared', name: 'Renamed' });
    expect(updated).toMatchObject({ description: 'Shared', name: 'Renamed' });

    expect(await model.delete(pool.id)).toBe(true);
    expect(await model.list()).toEqual([]);
    expect(await model.listMembers(pool.id)).toEqual([]);
  });

  it('adds members, updates priority and paused, and orders them by priority', async () => {
    const model = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Team pool', provider: 'claude-code' });
    const first = await insertAccount({ label: 'A', visibility: 'public', workspaceId });
    const second = await insertAccount({ label: 'B', visibility: 'public', workspaceId });

    await model.setMember(pool.id, first.id, { priority: 5 });
    await model.setMember(pool.id, second.id, { priority: 1 });
    expect((await model.listMembers(pool.id)).map((m) => m.accountId)).toEqual([
      second.id,
      first.id,
    ]);

    // an upsert only changes the fields it names
    const paused = await model.setMember(pool.id, first.id, { paused: true });
    expect(paused).toMatchObject({ paused: true, priority: 5 });
    const reprioritized = await model.setMember(pool.id, first.id, { priority: 0 });
    expect(reprioritized).toMatchObject({ paused: true, priority: 0 });

    const [listed] = await model.list();
    expect(listed.members.map((m) => m.accountId)).toEqual([first.id, second.id]);

    expect(await model.removeMember(pool.id, first.id)).toBe(true);
    expect(await model.removeMember(pool.id, first.id)).toBe(false);
    expect((await model.listMembers(pool.id)).map((m) => m.accountId)).toEqual([second.id]);
  });

  it('refuses private, other-provider and out-of-scope accounts', async () => {
    const model = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Team pool', provider: 'claude-code' });

    const privateAccount = await insertAccount({ visibility: 'private', workspaceId });
    const codex = await insertAccount({ provider: 'codex', visibility: 'public', workspaceId });
    const personalAccount = await insertAccount({});

    expect(await model.setMember(pool.id, privateAccount.id)).toBeUndefined();
    expect(await model.setMember(pool.id, codex.id)).toBeUndefined();
    expect(await model.setMember(pool.id, personalAccount.id)).toBeUndefined();
    expect(await model.listMembers(pool.id)).toEqual([]);

    // a pool of another scope cannot be written to
    const personal = new AgentAccountPoolModel(serverDB, userId);
    const shared = await insertAccount({ visibility: 'public', workspaceId });
    expect(await personal.setMember(pool.id, shared.id)).toBeUndefined();
  });

  it('keeps a workspace pool when its creator deletes their account, and drops a personal one', async () => {
    const shared = await new AgentAccountPoolModel(serverDB, teammateId, workspaceId).create({
      name: 'Team pool',
      provider: 'claude-code',
    });
    const mine = await new AgentAccountPoolModel(serverDB, teammateId).create({
      name: 'Mine',
      provider: 'claude-code',
    });

    await UserModel.deleteUser(serverDB, teammateId);

    const admin = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    expect(await admin.findById(shared.id)).toMatchObject({ id: shared.id, userId: null });
    expect(
      await serverDB.query.agentAccountPools.findFirst({
        where: (pools, { eq }) => eq(pools.id, mine.id),
      }),
    ).toBeUndefined();
  });

  it('lets a personal pool hold the user’s own accounts', async () => {
    const model = new AgentAccountPoolModel(serverDB, userId);
    const pool = await model.create({ name: 'Mine', provider: 'claude-code' });
    const account = await insertAccount({});

    expect(await model.setMember(pool.id, account.id)).toMatchObject({ accountId: account.id });
    expect(pool.workspaceId).toBeNull();
  });
});
