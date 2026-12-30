// @vitest-environment node
import { MessageGroupType } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TOOL_CALL_ID_TOO_LONG_ERROR_NAME } from '@/utils/toolCallIdIssue';

import { getTestDB } from '../../../core/getTestDB';
import { messageGroups, messagePlugins, messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { HumanApprovalTargetNotFoundError, MessageModel } from '../../message';
import { MAX_COMPRESSED_GROUP_MEMBERS } from '../../message/groupNodes';
import { seedCursorRounds } from './cursorQueryTestUtils';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'msg-edge-message-user';
const topicId = 'msg-edge-topic';

const messageModel = new MessageModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(topics).values({ id: topicId, title: 'DB coverage C', userId });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('MessageModel.findReasoningByIds', () => {
  it('skips a reasoning stored as a JSON null literal', async () => {
    await serverDB.insert(messages).values([
      {
        content: 'answer',
        id: 'msg-edge-reasoning-set',
        reasoning: { content: 'step by step' },
        role: 'assistant',
        userId,
      },
      {
        content: 'answer without thoughts',
        id: 'msg-edge-reasoning-json-null',
        // A jsonb `null` passes `IS NOT NULL` but carries no reasoning.
        reasoning: sql`'null'::jsonb` as any,
        role: 'assistant',
        userId,
      },
    ]);

    const result = await messageModel.findReasoningByIds([
      'msg-edge-reasoning-set',
      'msg-edge-reasoning-json-null',
    ]);

    expect(result).toEqual({ 'msg-edge-reasoning-set': { content: 'step by step' } });
  });
});

describe('MessageModel.resolveHumanApproval', () => {
  it('fails closed with a message-target error when the tool message belongs to a share visitor', async () => {
    // The visitor turn: its plugin row is in the owner's plugin scope, but the
    // message itself is hidden from a default (visitor-excluding) model.
    await serverDB
      .insert(topics)
      .values({ id: 'msg-edge-visitor-topic', senderId: 'msg-edge-visitor', userId });
    await serverDB.insert(messages).values({
      content: 'before',
      id: 'msg-edge-visitor-tool',
      role: 'tool',
      topicId: 'msg-edge-visitor-topic',
      userId,
    });
    const pending = { batchId: 'batch-c', itemIndex: 0, operationId: 'op-c', status: 'pending' };
    await serverDB.insert(messagePlugins).values({
      apiName: 'editFile',
      id: 'msg-edge-visitor-tool',
      identifier: 'lobe-local-system',
      intervention: pending as any,
      toolCallId: 'call-msg-edge-visitor',
      userId,
    });

    const error = await messageModel
      .resolveHumanApproval(
        [
          {
            content: 'approved',
            id: 'msg-edge-visitor-tool',
            intervention: { resolutionRequestId: 'req-c', status: 'approved' },
          },
        ],
        { publishResult: true },
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HumanApprovalTargetNotFoundError);
    expect(error).toMatchObject({
      message: 'Message not found: msg-edge-visitor-tool',
      messageId: 'msg-edge-visitor-tool',
      target: 'message',
    });

    // The claim rolled back: neither the content nor the intervention moved.
    const [message] = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.id, 'msg-edge-visitor-tool'));
    const [plugin] = await serverDB
      .select()
      .from(messagePlugins)
      .where(eq(messagePlugins.id, 'msg-edge-visitor-tool'));
    expect(message.content).toBe('before');
    expect(plugin.intervention).toEqual(pending);
  });
});

describe('MessageModel.query with stableHeadChunkSize', () => {
  it('keeps a full page whole when the topic holds exactly pageSize rows', async () => {
    const stableTopicId = 'msg-edge-stable-exact';
    // 4 rounds of (user + 2 assistant steps) = 12 rows, exactly one page.
    const { ids } = await seedCursorRounds(serverDB, userId, stableTopicId, 4, 2);

    const page = await messageModel.query({
      pageSize: 12,
      stableHeadChunkSize: 5,
      topicId: stableTopicId,
    });

    expect(page.map((message) => message.id)).toEqual(ids);
  });
});

describe('MessageModel.create tool message failures', () => {
  it('rethrows a plugin insert error that is not an index-size error and rolls the message back', async () => {
    const error = await messageModel
      .create({
        content: '',
        plugin: { apiName: 'Bash', arguments: '{}', identifier: 'claude-code', type: 'default' },
        // Postgres jsonb rejects the `\u0000` escape; only content/arguments/state/error
        // are sanitized, so this fails inside the plugin insert.
        pluginIntervention: { rejectedReason: 'bad\u0000input', status: 'rejected' } as any,
        role: 'tool',
        tool_call_id: 'toolu_dbcov_c_null_byte',
        topicId,
      })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).not.toBe(TOOL_CALL_ID_TOO_LONG_ERROR_NAME);
    const cause = ((error as Error).cause ?? error) as { code?: string; message: string };
    expect(cause.code).toBe('22P05');
    expect(cause.message).toMatch(/unsupported Unicode escape sequence/);
    expect(await serverDB.select().from(messages).where(eq(messages.userId, userId))).toEqual([]);
  });
});

describe('MessageModel.query branched compression group tool selections', () => {
  it('keeps only the omitted tool selections of user turns on the active branch', async () => {
    // Members (ascending): the first five are omitted from the hydrated slice.
    //   0 u-root  (selection: root-tool)
    //   1 a-root  (activeBranchIndex 1 → u-new; u-old is an abandoned edit)
    //   2 u-old   (selection: old-tool)  ← inactive branch
    //   3 a-old
    //   4 u-new   (selection: new-tool)  ← active branch
    //   5.. alternating assistant / user continuing u-new's chain
    const total = MAX_COMPRESSED_GROUP_MEMBERS + 6;
    const base = Date.parse('2024-03-01T00:00:00Z');
    const idOf = (i: number) => `msg-edge-br-${String(i).padStart(4, '0')}`;
    const rows: (typeof messages.$inferInsert)[] = [
      {
        content: 'root question',
        id: 'msg-edge-br-u-root',
        metadata: { selectedToolIds: ['root-tool'] },
        role: 'user',
      },
      {
        content: 'root answer',
        id: 'msg-edge-br-a-root',
        metadata: { activeBranchIndex: 1 },
        parentId: 'msg-edge-br-u-root',
        role: 'assistant',
      },
      {
        content: 'abandoned follow-up',
        id: 'msg-edge-br-u-old',
        metadata: { selectedToolIds: ['old-tool'] },
        parentId: 'msg-edge-br-a-root',
        role: 'user',
      },
      {
        content: 'abandoned answer',
        id: 'msg-edge-br-a-old',
        parentId: 'msg-edge-br-u-old',
        role: 'assistant',
      },
      {
        content: 'edited follow-up',
        id: 'msg-edge-br-u-new',
        metadata: { selectedToolIds: ['new-tool', ''] },
        parentId: 'msg-edge-br-a-root',
        role: 'user',
      },
    ];
    let parentId = 'msg-edge-br-u-new';
    for (let i = rows.length; i < total; i += 1) {
      rows.push({
        content: `member ${i}`,
        id: idOf(i),
        parentId,
        role: i % 2 === 1 ? 'assistant' : 'user',
      });
      parentId = idOf(i);
    }
    await serverDB.insert(messages).values(
      rows.map((row, i) => ({
        ...row,
        createdAt: new Date(base + i * 1000),
        topicId,
        userId,
      })),
    );
    await serverDB.insert(messageGroups).values({
      content: 'Summary of a branched conversation',
      createdAt: new Date(base + total * 1000),
      id: 'msg-edge-br-group',
      topicId,
      type: MessageGroupType.Compression,
      userId,
    });
    await serverDB
      .update(messages)
      .set({ messageGroupId: 'msg-edge-br-group' })
      .where(eq(messages.userId, userId));

    const result = await messageModel.query({ topicId });
    const node = result.find((message) => message.role === 'compressedGroup') as any;

    expect(node.compressedOmittedIds).toEqual([
      'msg-edge-br-u-root',
      'msg-edge-br-a-root',
      'msg-edge-br-u-old',
      'msg-edge-br-a-old',
      'msg-edge-br-u-new',
      idOf(5),
    ]);
    // u-old's selection is dropped: its turn is not on the active path.
    expect(node.compressedToolSelections).toEqual([
      { agentId: null, selectedToolIds: ['root-tool'] },
      { agentId: null, selectedToolIds: ['new-tool'] },
    ]);
  });
});
