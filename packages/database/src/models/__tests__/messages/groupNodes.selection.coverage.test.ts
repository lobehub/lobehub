import { MessageGroupType } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messageGroups, messages, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import type { MessageGroupMemberRecord } from '../../message/groupNodes';
import {
  buildMessageGroupNode,
  loadCompressedSelectionUserIds,
  MAX_COMPRESSED_GROUP_MEMBERS,
  planMessageGroupHydration,
} from '../../message/groupNodes';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'msg-cov-group-sel-user';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 2, 0, minute));

const cleanup = async () => {
  await serverDB.delete(messages).where(eq(messages.userId, userId));
  await serverDB.delete(messageGroups).where(eq(messageGroups.userId, userId));
  await serverDB.delete(users).where(eq(users.id, userId));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values({ id: userId });
});

afterEach(cleanup);

const member = (
  id: string,
  overrides: Partial<MessageGroupMemberRecord> = {},
): MessageGroupMemberRecord => ({
  carriesTodos: null,
  favorite: null,
  id,
  messageGroupId: 'g1',
  pluginApiName: null,
  pluginIdentifier: null,
  role: 'assistant',
  ...overrides,
});

const compressionGroup = (id = 'g1') => ({
  content: 'summary',
  createdAt: at(0),
  id,
  metadata: null,
  topicId: 't',
  type: MessageGroupType.Compression,
  updatedAt: at(0),
});

/**
 * One over-cap compression group whose first (omitted) member carries a
 * persisted tool selection and whose hydrated tail holds a branch point, the
 * only shape that needs active-path filtering of omitted tool selections.
 */
const overCapBranchedRecords = (toolSelection: MessageGroupMemberRecord['toolSelection']) => {
  const records = Array.from({ length: MAX_COMPRESSED_GROUP_MEMBERS + 1 }, (_, i) =>
    member(`m${i}`),
  );
  records[0] = member('m0', { toolSelection });
  records[1] = member('m1', { parentId: 'p', role: 'user' });
  records[2] = member('m2', { parentId: 'p' });
  return records;
};

describe('groupNodes · compressed tool selection', () => {
  it('marks a branched over-cap group whose omitted member has a tool selection', () => {
    const plan = planMessageGroupHydration(
      [{ id: 'g1', type: MessageGroupType.Compression }],
      overCapBranchedRecords({ agentId: 'a1', selectedToolIds: ['call-1'] }),
    );

    expect(plan.selectionBranchGroupIds).toEqual(['g1']);
    expect(plan.idsToHydrate).not.toContain('m0');
  });

  it('leaves a branched group without an omitted tool selection unmarked', () => {
    const plan = planMessageGroupHydration(
      [{ id: 'g1', type: MessageGroupType.Compression }],
      overCapBranchedRecords(null),
    );

    expect(plan.selectionBranchGroupIds).toEqual([]);
  });

  it('projects omitted tool selections and drops blank tool ids', () => {
    const plan = planMessageGroupHydration(
      [{ id: 'g1', type: MessageGroupType.Compression }],
      overCapBranchedRecords({ agentId: 'a1', selectedToolIds: ['call-1', '', 'call-2'] }),
    );

    const node = buildMessageGroupNode(compressionGroup() as any, plan, new Map(), new Map());

    expect((node as any).compressedToolSelections).toEqual([
      { agentId: 'a1', selectedToolIds: ['call-1', 'call-2'] },
    ]);
  });

  it('drops an omitted tool selection whose ids are all blank', () => {
    const plan = planMessageGroupHydration(
      [{ id: 'g1', type: MessageGroupType.Compression }],
      overCapBranchedRecords({ agentId: 'a1', selectedToolIds: [''] }),
    );

    const node = buildMessageGroupNode(compressionGroup() as any, plan, new Map(), new Map());

    expect(node).not.toHaveProperty('compressedToolSelections');
  });

  it('carries the thread id shared by every member of a compression group', () => {
    const records = [
      member('m1', { role: 'user', threadId: 'th-1' }),
      member('m2', { threadId: 'th-1' }),
    ];
    const plan = planMessageGroupHydration(
      [{ id: 'g1', type: MessageGroupType.Compression }],
      records,
    );

    const node = buildMessageGroupNode(compressionGroup() as any, plan, new Map(), new Map());

    expect((node as any).threadId).toBe('th-1');
  });

  it('drops the thread id when members disagree', () => {
    const records = [
      member('m1', { role: 'user', threadId: 'th-1' }),
      member('m2', { threadId: 'th-2' }),
    ];
    const plan = planMessageGroupHydration(
      [{ id: 'g1', type: MessageGroupType.Compression }],
      records,
    );

    const node = buildMessageGroupNode(compressionGroup() as any, plan, new Map(), new Map());

    expect(node).not.toHaveProperty('threadId');
  });
});

describe('loadCompressedSelectionUserIds', () => {
  it('returns an empty map without querying for no groups', async () => {
    expect(await loadCompressedSelectionUserIds(serverDB, [], eq(messages.userId, userId))).toEqual(
      new Map(),
    );
  });

  it('resolves the active user turns per group from rows only', async () => {
    await serverDB.insert(messageGroups).values([
      { id: 'g-sel', type: 'compression', userId },
      { id: 'g-sel-2', userId },
    ]);
    await serverDB.insert(messages).values([
      {
        agentId: null,
        content: 'first turn',
        createdAt: at(0),
        id: 'sel-u1',
        messageGroupId: 'g-sel',
        role: 'user',
        userId,
      },
      {
        agentId: null,
        content: 'reply',
        createdAt: at(1),
        id: 'sel-a1',
        messageGroupId: 'g-sel',
        role: 'assistant',
        tools: [{ apiName: 'runTool', arguments: '{}', id: 'call-1', identifier: 'tool' }],
        userId,
      },
      {
        agentId: null,
        content: 'second turn',
        createdAt: at(2),
        id: 'sel-u2',
        messageGroupId: 'g-sel',
        role: 'user',
        userId,
      },
      {
        agentId: null,
        content: 'other group',
        createdAt: at(3),
        id: 'sel-other-u1',
        messageGroupId: 'g-sel-2',
        role: 'user',
        userId,
      },
    ]);

    const result = await loadCompressedSelectionUserIds(
      serverDB,
      ['g-sel', 'g-sel-2', 'g-empty'],
      eq(messages.userId, userId),
    );

    expect([...result.get('g-sel')!].sort()).toEqual(['sel-u1', 'sel-u2']);
    expect([...result.get('g-sel-2')!]).toEqual(['sel-other-u1']);
    expect([...result.get('g-empty')!]).toEqual([]);
  });
});
