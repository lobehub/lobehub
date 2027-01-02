// The inbox-join carve-out for `addAgentsToGroup` (lobehub#23684). Kept out
// of `chatGroup.test.ts`, which is over the 1200-line limit and must not
// grow (`.agents/skills/source-layout/SKILL.md` §3).
// @vitest-environment node
import { INBOX_SESSION_ID } from '@lobechat/const';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { getTestDB } from '../../core/getTestDB';
import { agents as agentsTable, chatGroups, chatGroupsAgents, users } from '../../schemas';
import { ChatGroupModel } from '../chatGroup';

const userId = 'inbox-join-user';

const serverDB: LobeChatDatabase = await getTestDB();

const chatGroupModel = new ChatGroupModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('ChatGroupModel addAgentsToGroup — inbox carve-out', () => {
  it('should let the inbox join a group as a referenced member', async () => {
    // The inbox (Lobe AI) is `virtual` like a group's own members, but
    // `resolveGroupMembershipType` forces a reserved builtin slug to
    // `referenced` — removal, delete and transfer leave it alone — so the
    // old blanket refusal protected nothing. Renaming it does not change
    // its slug, so it stays resolvable (lobehub#23684).
    await serverDB.transaction(async (trx) => {
      await trx.insert(chatGroups).values({ id: 'inbox-add-group', title: 'B', userId });
      await trx.insert(agentsTable).values({
        id: 'my-inbox-joins',
        slug: INBOX_SESSION_ID,
        title: 'Inbox',
        userId,
        virtual: true,
      });
    });

    const result = await chatGroupModel.addAgentsToGroup('inbox-add-group', ['my-inbox-joins']);

    expect(result.added).toHaveLength(1);
    expect(result.added[0].agentId).toBe('my-inbox-joins');
  });

  it('should let the inbox join a second group without the poached guard firing', async () => {
    // The inbox is nobody's owned member (`referenced`), so the "a virtual
    // agent belongs to exactly one group" invariant does not extend to it —
    // it may sit on several rosters.
    await serverDB.transaction(async (trx) => {
      await trx.insert(chatGroups).values([
        { id: 'inbox-group-a', title: 'A', userId },
        { id: 'inbox-group-b', title: 'B', userId },
      ]);
      await trx.insert(agentsTable).values({
        id: 'my-inbox-multi',
        slug: INBOX_SESSION_ID,
        title: 'Inbox',
        userId,
        virtual: true,
      });
    });

    await chatGroupModel.addAgentsToGroup('inbox-group-a', ['my-inbox-multi']);
    const result = await chatGroupModel.addAgentsToGroup('inbox-group-b', ['my-inbox-multi']);

    expect(result.added).toHaveLength(1);
  });

  it('should still refuse a non-inbox builtin agent joining a group', async () => {
    // Builtins other than the inbox (the agent builders, task agent, ...) are
    // infrastructure the product does not roster; those keep the door shut.
    await serverDB.transaction(async (trx) => {
      await trx.insert(chatGroups).values({ id: 'builtin-add-group', title: 'B', userId });
      await trx.insert(agentsTable).values({
        id: 'my-builder',
        slug: 'agent-builder',
        title: 'Agent Builder',
        userId,
        virtual: true,
      });
    });

    await expect(
      chatGroupModel.addAgentsToGroup('builtin-add-group', ['my-builder']),
    ).rejects.toThrow(/builtin agent cannot join/);

    const roster = await serverDB
      .select()
      .from(chatGroupsAgents)
      .where(eq(chatGroupsAgents.agentId, 'my-builder'));
    expect(roster).toHaveLength(0);
  });
});
