// @vitest-environment node
import {
  extractActivatedSkillsFromMessages,
  extractActivatedToolIdsFromMessages,
} from '@lobechat/agent-runtime';
import { MessageGroupType } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { MessageModel } from '@/database/models/message';
import { MAX_COMPRESSED_GROUP_MEMBERS } from '@/database/models/message/groupNodes';
import { CompressionRepository } from '@/database/repositories/compression';
import { agents, messageGroups, messagePlugins, messages, topics, users } from '@/database/schemas';

import { collectSelectedToolIds } from './turnContext';

const db = await getTestDB();
const userId = 'compressed-tool-selection-user';
const topicId = 'compressed-tool-selection-topic';
const agentId = 'compressed-tool-selection-agent';
const otherAgentId = 'compressed-tool-selection-other-agent';
const groupId = 'compressed-tool-selection-group';

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

it.each([
  { hasBranch: false, memberCount: MAX_COMPRESSED_GROUP_MEMBERS + 8, skipCompressedMembers: false },
  { hasBranch: false, memberCount: 8, skipCompressedMembers: true },
  { hasBranch: true, memberCount: MAX_COMPRESSED_GROUP_MEMBERS + 8, skipCompressedMembers: false },
])(
  'restores activations and scopes projected selections to regular reads ($memberCount members, branch=$hasBranch, skip=$skipCompressedMembers)',
  async ({ hasBranch, memberCount, skipCompressedMembers }) => {
    const at = (index: number) => new Date(Date.UTC(2024, 0, 1) + index * 1000);
    const memberId = (index: number) => `compressed-tool-selection-member-${index}`;
    await db.insert(users).values({ id: userId });
    await db.insert(agents).values([
      { id: agentId, userId },
      { id: otherAgentId, userId },
    ]);
    await db.insert(topics).values({ id: topicId, userId });
    await db.insert(messageGroups).values({
      content: 'Compressed conversation summary',
      createdAt: at(memberCount),
      id: groupId,
      topicId,
      type: MessageGroupType.Compression,
      userId,
    });

    const branchParentId = 'compressed-tool-selection-branch-parent';
    const abandonedId = 'compressed-tool-selection-abandoned';
    if (hasBranch) {
      await db.insert(messages).values([
        {
          createdAt: at(-2),
          id: branchParentId,
          messageGroupId: groupId,
          metadata: { activeBranchIndex: 1 },
          role: 'assistant',
          topicId,
          userId,
        },
        {
          createdAt: at(-1),
          id: abandonedId,
          messageGroupId: groupId,
          metadata: { selectedToolIds: ['abandoned-branch-tool'] },
          parentId: branchParentId,
          role: 'user',
          topicId,
          userId,
        },
      ]);
    }

    const memberMetadata = [
      { selectedToolIds: ['iPhone'] },
      { selectedToolIds: ['another-agent'] },
      { botSender: { platform: 'discord' }, selectedToolIds: ['bot-selection'] },
      { externalOrigin: { provider: 'github' }, selectedToolIds: ['external-selection'] },
      null,
      null,
      { selectedToolIds: ['', 42, 'notes', 'iPhone'] },
    ];
    await db.insert(messages).values(
      Array.from({ length: memberCount }, (_, index) => ({
        agentId: index === 1 ? otherAgentId : agentId,
        content: `Original member content ${index}`,
        createdAt: at(index),
        id: memberId(index),
        messageGroupId: groupId,
        metadata: memberMetadata[index],
        parentId: index > 0 ? memberId(index - 1) : hasBranch ? branchParentId : null,
        role: index === 4 || index === 5 ? 'tool' : 'user',
        topicId,
        userId,
      })),
    );
    await db.insert(messagePlugins).values([
      {
        apiName: 'activateTools',
        id: memberId(4),
        identifier: 'lobe-activator',
        state: { activatedTools: [{ identifier: 'builtin-calculator' }] },
        userId,
      },
      {
        apiName: 'activateSkill',
        id: memberId(5),
        identifier: 'builtin-skills',
        state: { id: 'skill-1', name: 'Test Skill' },
        userId,
      },
    ]);

    const messageModel = new MessageModel(db, userId);
    const history = await messageModel.query({ skipCompressedMembers, topicId });
    const group = history.find((message) => message.role === 'compressedGroup');
    expect(group?.compressedOmittedIds).toContain(memberId(0));
    if (hasBranch) expect(group?.compressedOmittedIds).toContain(abandonedId);
    expect(group?.compressedMessages?.some((message) => message.id === memberId(0))).toBe(false);
    expect(JSON.stringify(group)).not.toContain('Original member content 0');
    expect(extractActivatedToolIdsFromMessages(history)).toEqual(['builtin-calculator']);
    expect(extractActivatedSkillsFromMessages(history)).toMatchObject([
      { id: 'skill-1', name: 'Test Skill' },
    ]);

    const expectedSelections = skipCompressedMembers ? [] : ['iPhone', 'notes'];
    if (skipCompressedMembers) expect(group?.compressedToolSelections).toBeUndefined();
    expect(collectSelectedToolIds(history, ['current-tool'], { resolvedAgentId: agentId })).toEqual(
      [...expectedSelections, 'current-tool'],
    );
    expect(collectSelectedToolIds(history, [], { isInGroupMember: true })).toEqual([]);

    const compression = new CompressionRepository(db, userId);
    const sourceGroupIds = [groupId];
    const newGroupId = await compression.createCompressionGroup({
      content: '...',
      messageIds: [],
      metadata: {},
      sourceGroupIds,
      topicId,
    });
    await compression.finalizeCompressionGroup({
      content: 'Updated conversation summary',
      groupId: newGroupId,
      sourceGroupIds,
      topicId,
    });
    const recompressed = await messageModel.query({ skipCompressedMembers, topicId });
    expect(recompressed.map((message) => message.id)).toEqual([newGroupId]);
    expect(collectSelectedToolIds(recompressed, [], { resolvedAgentId: agentId })).toEqual(
      expectedSelections,
    );
  },
);
