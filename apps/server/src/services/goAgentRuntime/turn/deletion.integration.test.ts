// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatGroupModel } from '@/database/models/chatGroup';
import { SessionModel } from '@/database/models/session';
import { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { WorkspaceModel } from '@/database/models/workspace';
import {
  agentOperations,
  agents,
  chatGroups,
  sessions,
  threads,
  topics,
  users,
} from '@/database/schemas';
import { sourceBinding } from '@/database/utils/operationSource';
import { registerTurnDeletion } from '@/database/utils/turnDeletion';
import { hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, deployment, ids, seed } from '../host/host.testHelper';
import { drainDeleted, noteDeleted } from './deletion';
import { type FakeTurn, fakeTurn, turnId } from './turn.testHelper';

const db = await getTestDB();
const deploymentId = deployment.AGENT_RUNTIME_DEPLOYMENT_ID;
const other = 'host-other';
const model = () => new TopicModel(db, ids.user);
let turn: FakeTurn;

const add = async (id = turnId, values: Partial<typeof agentOperations.$inferInsert> = {}) => {
  const row = { agentId: ids.agent, topicId: ids.topic, userId: ids.user, ...values };
  await db.insert(agentOperations).values({
    appContext: { sourceBinding: sourceBinding(row) },
    id,
    metadata: { turn: { ask: 'sealed', deploymentId, epoch: 1 } } as never,
    status: 'running',
    ...row,
  });
};
const operation = async (id = turnId) => {
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
  return row;
};
const purged = () => turn.purge.mock.calls.flat();

beforeEach(async () => {
  await seed(db, { operation: { status: 'done' } });
  await db.insert(users).values({ id: other }).onConflictDoNothing();
  turn = fakeTurn(db);
  registerTurnDeletion(async (tx, scope) => {
    await noteDeleted(tx, scope, { deploymentId, store: turn.stores.shared });
  });
});
afterEach(async () => {
  registerTurnDeletion();
  vi.restoreAllMocks();
  await db.delete(users).where(eq(users.id, other));
});
afterAll(() => clean(db));

it('purges the turns of a deleted topic, and those of no other', async () => {
  await db.insert(topics).values({ id: 'host-kept', userId: ids.user });
  await add();
  await add('op_1798459200000_agt_a_tpc_done_go_0123456789abcdef', { status: 'done' });
  await add('op_1798459200000_agt_a_tpc_kept_go_0123456789abcdef', { topicId: 'host-kept' });
  await new TopicModel(db, other).delete(ids.topic);
  await drainDeleted(turn);
  expect(purged()).toEqual([]);

  await model().delete(ids.topic);
  expect(await drainDeleted(turn)).toBe(false);
  expect(purged().sort()).toEqual([turnId, 'op_1798459200000_agt_a_tpc_done_go_0123456789abcdef']);
  expect((await operation()).topicId).toBeNull();
  // Go ends the running one, and tells so itself.
  expect(turn.report).not.toHaveBeenCalled();
  await drainDeleted(turn);
  expect(purged()).toHaveLength(2);
});

it.each<[string, () => Promise<unknown>]>([
  [
    'a session',
    async () => {
      await db.insert(sessions).values({ id: 'host-session', userId: ids.user });
      await db.update(topics).set({ sessionId: 'host-session' });
      await new SessionModel(db, ids.user).delete('host-session');
    },
  ],
  [
    'a group',
    async () => {
      await db.insert(chatGroups).values({ id: 'host-group', userId: ids.user });
      await db.update(topics).set({ groupId: 'host-group' });
      await new ChatGroupModel(db, ids.user).delete('host-group');
    },
  ],
  ['an account', () => UserModel.deleteUser(db, ids.user)],
])('reaches the turns below %s', async (_, remove) => {
  await add();
  await remove();
  await drainDeleted(turn);
  expect(purged()).toEqual([turnId]);
});

it('reaches the turns of a workspace, whose rows are gone as well', async () => {
  const owner = new WorkspaceModel(db, ids.user);
  const workspace = await owner.create({ name: 'Host', slug: 'host-workspace' });
  await add(turnId, { workspaceId: workspace.id });
  await new WorkspaceModel(db, other).delete(workspace.id);
  await drainDeleted(turn);
  expect(purged()).toEqual([]);
  await owner.delete(workspace.id);
  expect(await operation()).toBeUndefined();
  await drainDeleted(turn);
  expect(purged()).toEqual([turnId]);
});

it('leaves a topic in the trash alone until it is purged', async () => {
  await add();
  await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, ids.topic));
  await drainDeleted(turn);
  expect(purged()).toEqual([]);
  expect(await model().purge([ids.topic])).toEqual([ids.topic]);
  await drainDeleted(turn);
  expect(purged()).toEqual([turnId]);
});

it('purges nothing after a deletion that was rolled back', async () => {
  await add();
  await expect(
    db.transaction(async (tx) => {
      await noteDeleted(tx, { topicIds: [ids.topic] }, { deploymentId, store: turn.stores.shared });
      await tx.delete(topics).where(eq(topics.id, ids.topic));
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');
  await drainDeleted(turn);
  expect(purged()).toEqual([]);
  await expect(turn.stores.shared.claim('turn:deleted', 1, 1)).resolves.toEqual([]);
});

it('deletes nothing that it cannot note', async () => {
  await add();
  vi.spyOn(turn.stores.shared, 'enqueue').mockRejectedValueOnce(new Error('Redis unavailable'));
  await expect(model().delete(ids.topic)).rejects.toThrow('Redis unavailable');
  expect((await operation()).topicId).toBe(ids.topic);
});

it('tries again what the engine could not purge, and what stands behind it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await add();
  await add('op_1798459200000_agt_a_tpc_next_go_0123456789abcdef');
  await model().delete(ids.topic);
  turn.purge.mockImplementationOnce(async () => {
    throw new Error('the turn has not ended yet');
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    await drainDeleted(turn);
    expect(purged()).toHaveLength(2);
    const [failed] = purged();
    await drainDeleted(turn);
    expect(purged()).toHaveLength(2);
    vi.setSystemTime(Date.now() + 3 * 60_000);
    await drainDeleted(turn);
    expect(purged().slice(2)).toEqual([failed]);
  } finally {
    vi.useRealTimers();
  }
});

it('ends a turn the engine never got, so that nobody waits for it', async () => {
  await add(turnId, { metadata: { turn: { ask: 'sealed', deploymentId } } as never });
  await model().delete(ids.topic);
  await drainDeleted(turn);
  expect((await operation()).status).toBe('interrupted');
  expect(turn.report).toHaveBeenCalledOnce();
  expect(purged()).toEqual([turnId]);
});

it.skipIf(process.env.TEST_SERVER_DB !== '1')(
  'includes a turn that was accepted while the deletion waited for its topic',
  async () => {
    await db.insert(sessions).values({ id: 'host-session', userId: ids.user });
    await db.update(topics).set({ sessionId: 'host-session' });
    let deleting: Promise<unknown> | undefined;
    try {
      await db.transaction(async (tx) => {
        // The uncommitted row holds a KEY SHARE lock on the topic. A statement
        // that is already waiting cannot see it.
        await tx.insert(agentOperations).values({
          id: turnId,
          metadata: { turn: { deploymentId } } as never,
          status: 'done',
          topicId: ids.topic,
          userId: ids.user,
        });
        deleting = new SessionModel(db, ids.user).delete('host-session');
        await vi.waitFor(
          async () => {
            const waiting = await tx.execute(sql`select 1 from pg_locks where not granted
              and pg_backend_pid()=any(pg_blocking_pids(pid)) limit 1`);
            expect(waiting.rows).toHaveLength(1);
          },
          { interval: 15, timeout: 3000 },
        );
      });
    } finally {
      await deleting;
    }
    await drainDeleted(turn);
    expect(purged()).toEqual([turnId]);
  },
);

it('reaches what a deleted account said to the agent of somebody else', async () => {
  await db.update(topics).set({ senderId: other }).where(eq(topics.id, ids.topic));
  await add();
  await UserModel.deleteUser(db, other);
  await drainDeleted(turn);
  expect(purged()).toEqual([turnId]);
});

it('reaches the turns of a deleted agent, also in threads of topics that stay', async () => {
  await db.insert(topics).values({ id: 'host-kept', userId: ids.user });
  await db.insert(threads).values({
    agentId: ids.agent,
    id: 'host-thread',
    topicId: 'host-kept',
    type: 'isolation',
    userId: ids.user,
  });
  await add('op_1798459200000_agt_a_tpc_thread_go_0123456789abcdef', {
    agentId: null,
    threadId: 'host-thread',
    topicId: 'host-kept',
  });
  await add();
  await db.transaction(async (tx) => {
    await noteDeleted(tx, { agentIds: [ids.agent] }, { deploymentId, store: turn.stores.shared });
    await tx.delete(agents).where(eq(agents.id, ids.agent));
  });
  await drainDeleted(turn);
  expect(purged().sort()).toEqual([
    turnId,
    'op_1798459200000_agt_a_tpc_thread_go_0123456789abcdef',
  ]);
});

describe('while the keys of turns are in two stores', () => {
  const [main, engine] = [memoryStore(), memoryStore()];
  const names = ['a', 'b'].map((end) => `op_1798459200000_agt_a_tpc_${end}_go_0123456789abcdef`);
  beforeEach(async () => {
    turn = fakeTurn(db, undefined, hostStores(main, engine));
    for (const id of names) await add(id);
    // As the deletion of the topic leaves them.
    await db.update(agentOperations).set({ topicId: null });
  });
  afterEach(async () => {
    for (const store of [main, engine])
      for (const id of names) await store.done('turn:deleted', id);
  });

  it('notes what is deleted in the one that stays', async () => {
    await db.update(agentOperations).set({ topicId: ids.topic });
    await model().delete(ids.topic);
    expect(await main.claim('turn:deleted', 10, 1)).toEqual([]);
    await drainDeleted(turn);
    expect(purged().sort()).toEqual(names);
  });

  it('cleans up what waits in either', async () => {
    // Servers of the last version note them there.
    await main.enqueue('turn:deleted', [names[0]]);
    await engine.enqueue('turn:deleted', [names[1]]);
    expect(await drainDeleted(turn)).toBe(false);
    expect(purged().sort()).toEqual(names);
  });

  it('cleans up what waits in one while the other is away, and says so', async () => {
    await main.enqueue('turn:deleted', [names[0]]);
    vi.spyOn(engine, 'claim').mockRejectedValue(new Error('away'));
    await expect(drainDeleted(turn)).rejects.toThrow('away');
    expect(purged()).toEqual([names[0]]);
  });
});
