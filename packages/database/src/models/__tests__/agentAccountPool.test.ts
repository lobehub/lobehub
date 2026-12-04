// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentProviderAccounts, agents, users, workspaces } from '../../schemas';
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
  it('lists the agents bound to each pool, counting other members’ private ones', async () => {
    const admin = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    const pool = await admin.create({ name: 'Team pool', provider: 'claude-code' });
    const other = await admin.create({ name: 'Other pool', provider: 'claude-code' });
    const bound = (accountPoolId: string) => ({ agencyConfig: { accountPoolId } });

    await serverDB.insert(agents).values([
      {
        ...bound(pool.id),
        id: 'pool-public',
        name: 'Shared bot',
        title: 'Bot',
        userId: teammateId,
        workspaceId,
      },
      {
        ...bound(pool.id),
        id: 'pool-own-private',
        title: 'Mine',
        userId,
        visibility: 'private',
        workspaceId,
      },
      {
        ...bound(pool.id),
        id: 'pool-other-private',
        title: 'Theirs',
        userId: teammateId,
        visibility: 'private',
        workspaceId,
      },
      {
        ...bound(pool.id),
        id: 'pool-trashed',
        isDeleted: true,
        title: 'Trashed',
        userId,
        workspaceId,
      },
      // Same pool id in personal scope: outside the workspace pool's scope.
      { ...bound(pool.id), id: 'pool-personal', title: 'Personal', userId },
      { ...bound(other.id), id: 'other-public', title: 'Elsewhere', userId, workspaceId },
      { id: 'unbound', title: 'Unbound', userId, workspaceId },
    ]);

    const bindings = await admin.listBindings([pool.id, other.id]);
    expect(bindings[pool.id].agents.map((a) => a.id).sort()).toEqual([
      'pool-own-private',
      'pool-public',
    ]);
    expect(bindings[pool.id].agents.find((a) => a.id === 'pool-public')).toMatchObject({
      name: 'Shared bot',
      title: 'Bot',
    });
    expect(bindings[pool.id].hiddenCount).toBe(1);
    expect(bindings[other.id]).toEqual({
      agents: [expect.objectContaining({ id: 'other-public' })],
      hiddenCount: 0,
    });

    // The teammate sees their own private agent and counts the admin's.
    const teammate = await new AgentAccountPoolModel(
      serverDB,
      teammateId,
      workspaceId,
    ).listBindings([pool.id]);
    expect(teammate[pool.id].agents.map((a) => a.id).sort()).toEqual([
      'pool-other-private',
      'pool-public',
    ]);
    expect(teammate[pool.id].hiddenCount).toBe(1);

    expect(await admin.listBindings([])).toEqual({});
  });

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

  it('reorders members into consecutive priorities, keeping unnamed ones after', async () => {
    const model = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Team pool', provider: 'claude-code' });
    const [a, b, c] = await Promise.all(
      ['A', 'B', 'C'].map((label) => insertAccount({ label, visibility: 'public', workspaceId })),
    );
    // Colliding and sparse priorities, as hand-entered numbers left them.
    await model.setMember(pool.id, a.id, { paused: true, priority: 4 });
    await model.setMember(pool.id, b.id, { priority: 0 });
    await model.setMember(pool.id, c.id, { priority: 9 });

    const reordered = await model.reorderMembers(pool.id, [c.id, a.id, 'not-a-member']);
    expect(reordered?.map((m) => [m.accountId, m.priority])).toEqual([
      [c.id, 0],
      [a.id, 1],
      [b.id, 2],
    ]);
    // Only the priority changes.
    expect(reordered?.[1]).toMatchObject({ paused: true });
    expect((await model.listMembers(pool.id)).map((m) => m.accountId)).toEqual([c.id, a.id, b.id]);

    // A pool outside the scope is refused and left alone.
    const personal = new AgentAccountPoolModel(serverDB, userId);
    expect(await personal.reorderMembers(pool.id, [b.id])).toBeUndefined();
    expect((await model.listMembers(pool.id)).map((m) => m.priority)).toEqual([0, 1, 2]);
  });

  it('reorders a large pool in one pass and leaves unchanged rows alone', async () => {
    const model = new AgentAccountPoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Big pool', provider: 'claude-code' });
    const accounts = await serverDB
      .insert(agentProviderAccounts)
      .values(
        Array.from({ length: 60 }, (_, i) => ({
          label: `acc-${i}`,
          provider: 'claude-code',
          userId,
          visibility: 'public',
          workspaceId,
        })),
      )
      .returning();
    for (const [i, account] of accounts.entries())
      await model.setMember(pool.id, account.id, { priority: i });

    const reversed = accounts.map((a) => a.id).reverse();
    const reordered = await model.reorderMembers(pool.id, reversed);
    expect(reordered?.map((m) => m.accountId)).toEqual(reversed);
    expect(reordered?.map((m) => m.priority)).toEqual(reversed.map((_, i) => i));
    expect((await model.listMembers(pool.id)).map((m) => m.accountId)).toEqual(reversed);

    // The same order again changes nothing.
    const before = await model.listMembers(pool.id);
    const again = await model.reorderMembers(pool.id, reversed);
    expect(again?.map((m) => m.updatedAt)).toEqual(before.map((m) => m.updatedAt));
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
