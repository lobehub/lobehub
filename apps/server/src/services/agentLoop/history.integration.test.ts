import { create, toJson } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  documents,
  files,
  messageGroups,
  messagePlugins,
  messages,
  messagesFiles,
  topics,
  users,
} from '@/database/schemas';
import { type ModelMessage, ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { FileService } from '../file';
import { verifyFiles } from './attachments';
import { loadSpine } from './loadSpine';

vi.mock('../file', { spy: true });

const db = await getTestDB();
const userId = 'history-channel-user';
const topicId = 'tpc_loop_history';
const row = { userId, topicId, workspaceId: null };
const plan = create(PlanSchema, {
  generation: 3n,
  route: {
    provider: 'provider',
    model: 'logical',
    routeRef: 'same-channel',
    capabilities: ['tools', 'reasoning', 'signatures'],
  },
});
const assistant = 'msg_loop_history_call';
const resultA = 'msg_loop_history_tool_1';
const resultB = 'msg_loop_history_tool_2';
const head = 'msg_loop_history_head';
const origin = 'msg_loop_history_origin';
const turns = () => ({ db, row, state: { branchId: 'main' } });
const raw = {
  metadata: { operationId: 'older', loopRoute: 'same-channel', future: { body: null } },
  reasoning: { content: 'private reasoning', signature: 'private signature' },
  tools: ['a', 'b'].map((id) => ({
    apiName: 'read',
    identifier: 'legacy',
    id,
    arguments: '{}',
    thoughtSignature: 'private ' + id,
    opaqueExtension: { value: null },
  })),
};

/** A call without a stored result is answered by the messages engine itself. */
const ids = (history: ModelMessage[]) =>
  history.map((m) => (m.id.startsWith('context:') ? m.role + ' placeholder' : m.id));
const unanswered = 'tool placeholder';

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(messages).values([
    { ...row, id: origin, role: 'user', content: 'before window' },
    {
      ...row,
      id: assistant,
      role: 'assistant',
      parentId: origin,
      content: 'visible answer',
      provider: 'provider',
      ...raw,
    },
    { ...row, id: resultA, role: 'tool', parentId: assistant, content: '' },
    { ...row, id: resultB, role: 'tool', parentId: resultA, content: 'second result' },
    { ...row, id: head, role: 'user', parentId: resultB, content: 'current' },
    { ...row, id: 'msg_other_branch', role: 'tool', parentId: assistant, content: 'unrelated' },
  ]);
  await db.insert(messagePlugins).values([
    { id: resultA, userId, toolCallId: 'a' },
    { id: resultB, userId, toolCallId: 'b' },
    { id: 'msg_other_branch', userId, toolCallId: 'b' },
  ]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(users).where(eq(users.id, userId));
});

describe('canonical history as complete exchanges', () => {
  it('restores only a copied tool result when the next turn parents off its assistant', async () => {
    await db.update(messages).set({ parentId: assistant }).where(eq(messages.id, head));
    await db
      .update(messages)
      .set({
        tools: [
          { ...raw.tools[0], result_msg_id: resultA },
          { ...raw.tools[1], result_msg_id: 'missing' },
        ],
      })
      .where(eq(messages.id, assistant));
    const selectionVersions = new Map<string, string>();
    const history = await loadSpine({ ...turns(), selectionVersions }, plan, head);
    expect(ids(history)).toEqual([origin, assistant, resultA, unanswered, head]);
    expect(history[2]).toMatchObject({ role: 'tool', toolCallId: 'a', content: '' });
    expect(selectionVersions.get(resultA)).toBeTruthy();
    expect(selectionVersions.has('msg_other_branch')).toBe(false);
    const preview = await loadSpine(turns(), plan, assistant);
    expect(ids(preview)).toEqual([origin, assistant, resultA, unanswered]);
    const single = await loadSpine({ ...turns(), sourceOnly: true }, plan, assistant);
    expect(single[0].id).toBe(assistant);
    expect(ids(single)).not.toContain(origin);
    const send = await loadSpine(
      {
        db,
        row: { ...row, appContext: { sourceMessageId: head } },
        state: { branchId: 'main' },
      },
      plan,
    );
    expect(send).toEqual(history);
    await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, resultA));
    expect(ids(await loadSpine(turns(), plan, head))).not.toContain(resultA);
  });

  it('recovers parallel children and chains without extending a retained, complete spine', async () => {
    await db.update(messages).set({ parentId: assistant }).where(eq(messages.id, head));
    // Two unpinned b results exist. Neither one may win by database order.
    const read = async () => ids(await loadSpine(turns(), plan, head));
    expect(await read()).toEqual([origin, assistant, resultA, unanswered, head]);
    await db.delete(messages).where(eq(messages.id, 'msg_other_branch'));
    expect(await read()).toEqual([origin, assistant, resultA, resultB, head]);
    await db.update(messages).set({ parentId: assistant }).where(eq(messages.id, resultB));
    await db.update(messages).set({ parentId: resultA }).where(eq(messages.id, head));
    const complete = await loadSpine(turns(), plan, head);
    expect(ids(complete)).toEqual([origin, assistant, resultA, resultB, head]);
    await db.update(messages).set({ parentId: null }).where(eq(messages.id, resultB));
    expect(await read()).toEqual([origin, assistant, resultA, unanswered, head]);
  });

  it('reads the members of a group that is not a compression, and never touches the group', async () => {
    const group = {
      ...row,
      id: 'legacy-group',
      type: 'parallel' as const,
      content: 'stale summary with unrelated branch',
      metadata: { unknown: [1, null] },
    };
    await db.insert(messageGroups).values(group);
    await db
      .update(messages)
      .set({ messageGroupId: group.id })
      .where(inArray(messages.id, [assistant, resultA, resultB, 'msg_other_branch']));
    const read = async () => (await loadSpine(turns(), plan, head)).map((entry) => entry.content);
    expect(await read()).toEqual([
      'before window',
      'visible answer',
      '',
      'second result',
      'current',
    ]);
    await db.update(messages).set({ content: 'edited member' }).where(eq(messages.id, resultA));
    expect(await read()).toContain('edited member');
    const [unchanged] = await db.select().from(messageGroups).where(eq(messageGroups.id, group.id));
    expect(unchanged).toMatchObject(group);
  });

  it('sends the parsed text of an attached document and drops it once the file is deleted', async () => {
    const fileId = 'file_spine_document';
    vi.mocked(FileService).mockImplementation(function () {
      return { getFileAccessUrl: async () => 'https://files.test/f' } as never;
    } as never);
    await db.insert(files).values({
      id: fileId,
      userId,
      fileType: 'text/plain',
      name: 'report.txt',
      size: 6,
      url: 'private-key',
    });
    await db.insert(messagesFiles).values({ fileId, messageId: head, userId });
    await db.insert(documents).values({
      id: 'doc_spine_parse',
      userId,
      fileId,
      fileType: 'custom/document',
      content: 'report body',
      totalCharCount: 11,
      totalLineCount: 1,
      source: 'private-key',
      sourceType: 'file',
    });
    const read = async () => (await loadSpine(turns(), plan, head)).at(-1)?.content;
    expect(await read()).toContain('report body');
    await db.update(files).set({ isDeleted: true }).where(eq(files.id, fileId));
    await expect(verifyFiles(db, row, [fileId])).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(await read()).not.toContain('report body');
  });

  it('keeps raw extension fields in storage and excludes private state from the next generation on the same channel', async () => {
    const [, read] = await loadSpine(turns(), plan, head);
    expect(read).toMatchObject({
      id: assistant,
      content: 'visible answer',
      signature: '',
      reasoning: '',
    });
    expect(JSON.stringify(toJson(ModelMessageSchema, read))).not.toMatch(/private|opaque/);
    const [original] = await db
      .select({ metadata: messages.metadata, reasoning: messages.reasoning, tools: messages.tools })
      .from(messages)
      .where(eq(messages.id, assistant));
    expect(original).toEqual(raw);
  });
});
