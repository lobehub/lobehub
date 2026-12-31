// @vitest-environment node
import { MessageGroupType } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { CompressionRepository } from '../../../repositories/compression';
import { messageGroups, messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';
import { MessageByIdsQueries } from '../../message/queryByIds';
import { MessagePageQueries } from '../../message/queryWithWhere';
import { MessageRelationQueries } from '../../message/relations';
import type { MessageScopeArgs } from '../../message/scope';

const userId = 'pending-compression-test-user';
const topicId = 'pending-compression-test-topic';

let messageModel: MessageModel;
let serverDB: LobeChatDatabase;

beforeEach(async () => {
  serverDB = await getTestDB();

  await serverDB.delete(messageGroups);
  await serverDB.delete(messages);
  await serverDB.delete(topics);
  await serverDB.delete(users);

  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(topics).values({ id: topicId, userId });
  await serverDB.insert(messages).values([
    {
      content: 'first question',
      createdAt: new Date(1000),
      id: 'm1',
      role: 'user',
      topicId,
      userId,
    },
    {
      content: 'first answer',
      createdAt: new Date(2000),
      id: 'm2',
      parentId: 'm1',
      role: 'assistant',
      topicId,
      userId,
    },
    {
      content: 'second question',
      createdAt: new Date(3000),
      id: 'm3',
      parentId: 'm2',
      role: 'user',
      topicId,
      userId,
    },
  ]);

  messageModel = new MessageModel(serverDB, userId);
});

afterEach(async () => {
  await serverDB.delete(users);
});

/** Mirrors `CompressionRepository.createCompressionGroup`: it dates the group at its newest member. */
const insertCompressionGroup = async ({
  content,
  id,
  memberIds,
}: {
  content: string;
  id: string;
  memberIds: string[];
}) => {
  await serverDB.insert(messageGroups).values({
    content,
    createdAt: new Date(2000),
    id,
    topicId,
    type: MessageGroupType.Compression,
    userId,
  });
  if (memberIds.length > 0) {
    await serverDB
      .update(messages)
      .set({ messageGroupId: id })
      .where(inArray(messages.id, memberIds));
  }
};

describe('MessageModel query pending compression groups', () => {
  it('returns the pending group as a placeholder to UI reads', async () => {
    await insertCompressionGroup({ content: '...', id: 'pending-group', memberIds: ['m1', 'm2'] });

    const rows = await messageModel.query({ topicId });

    expect(rows.map(({ id }) => id)).toEqual(['pending-group', 'm3']);
    expect(rows[0]).toMatchObject({ content: '...', role: 'compressedGroup' });
  });

  it('expands a pending group back to its members for model history reads', async () => {
    await insertCompressionGroup({ content: '...', id: 'pending-group', memberIds: ['m1', 'm2'] });

    const rows = await messageModel.query({
      expandPendingCompressionGroups: true,
      skipCompressedMembers: true,
      topicId,
    });

    expect(rows.map(({ id }) => id)).toEqual(['m1', 'm2', 'm3']);
    expect(rows.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
    expect(rows.map(({ content }) => content)).toEqual([
      'first question',
      'first answer',
      'second question',
    ]);
  });

  it('keeps returning a finalized compression group as its summary', async () => {
    await insertCompressionGroup({
      content: 'Earlier conversation summary',
      id: 'done-group',
      memberIds: ['m1', 'm2'],
    });

    const rows = await messageModel.query({
      expandPendingCompressionGroups: true,
      skipCompressedMembers: true,
      topicId,
    });

    expect(rows.map(({ id }) => id)).toEqual(['done-group', 'm3']);
    expect(rows[0]).toMatchObject({
      content: 'Earlier conversation summary',
      role: 'compressedGroup',
    });
  });

  it('keeps the previous summary visible while its replacement is pending', async () => {
    await insertCompressionGroup({
      content: 'Earlier conversation summary',
      id: 'done-group',
      memberIds: ['m1', 'm2'],
    });
    await insertCompressionGroup({
      content: '...',
      id: 'pending-group',
      memberIds: [],
    });

    const rows = await messageModel.query({
      expandPendingCompressionGroups: true,
      skipCompressedMembers: true,
      topicId,
    });

    expect(rows.map(({ id }) => id)).toEqual(['done-group', 'm3']);
    expect(rows[0]).toMatchObject({
      content: 'Earlier conversation summary',
      role: 'compressedGroup',
    });
  });

  it('does not hide unrelated group nodes while expanding a pending group', async () => {
    await insertCompressionGroup({ content: '...', id: 'pending-group', memberIds: ['m1', 'm2'] });
    await serverDB.insert(messageGroups).values({
      content: null,
      id: 'compare-group',
      topicId,
      type: MessageGroupType.Parallel,
      userId,
    });
    await serverDB
      .update(messages)
      .set({ messageGroupId: 'compare-group' })
      .where(eq(messages.id, 'm3'));

    const rows = await messageModel.query({
      expandPendingCompressionGroups: true,
      skipCompressedMembers: true,
      topicId,
    });

    expect(rows.map(({ id }) => id)).toEqual(expect.arrayContaining(['m1', 'm2', 'compare-group']));
    expect(rows.map(({ id }) => id)).not.toContain('pending-group');
  });

  it('retries when a pending replacement finalizes during the read', async () => {
    await insertCompressionGroup({
      content: 'Earlier conversation summary',
      id: 'done-group',
      memberIds: ['m1', 'm2'],
    });
    await insertCompressionGroup({
      content: '...',
      id: 'pending-group',
      memberIds: [],
    });

    const scopeArgs: MessageScopeArgs = [serverDB, userId, undefined, undefined, {}];
    const relations = new MessageRelationQueries(...scopeArgs);
    const byIds = new MessageByIdsQueries(scopeArgs, { relations });
    const page = new MessagePageQueries(scopeArgs, { relations, byIds });

    const originalQueryMessageGroupNodesForPage = (page as any).queryMessageGroupNodesForPage;
    let groupNodeReads = 0;
    (page as any).queryMessageGroupNodesForPage = async (params: any) => {
      groupNodeReads += 1;
      if (groupNodeReads === 1) {
        // Finalize the replacement after the base message SELECT but before the
        // group-node read, as a concurrent finalize would.
        await new CompressionRepository(serverDB, userId).finalizeCompressionGroup({
          content: 'Replacement summary',
          groupId: 'pending-group',
          sourceGroupIds: ['done-group'],
          topicId,
        });
      }
      return originalQueryMessageGroupNodesForPage(params);
    };

    const rows = await page.queryWithWhere({
      expandPendingCompressionGroups: true,
      skipCompressedMembers: true,
      topicId,
    });

    expect(groupNodeReads).toBe(2);
    expect(rows.map(({ id }) => id)).toEqual(['pending-group', 'm3']);
    expect(rows[0]).toMatchObject({
      content: 'Replacement summary',
      role: 'compressedGroup',
    });
  });
});
