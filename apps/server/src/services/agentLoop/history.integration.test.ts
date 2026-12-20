import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { verifyFiles } from './attachments';
import { loadSpine } from './history';
import { evidenceFor } from './modelEvidence';
import { payloadFor } from './modelInput';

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
const turns = (historyCount: number) => ({ db, row, state: { historyCount } });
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
    const history = await loadSpine({ ...turns(2), selectionVersions }, plan, head);
    expect(history.map((m) => m.id)).toEqual([assistant, resultA, head]);
    expect(history[1]).toMatchObject({
      role: 'tool',
      toolCallId: 'a',
      content: '',
      parentId: assistant,
    });
    expect(selectionVersions.get(resultA)).toBeTruthy();
    expect(selectionVersions.has('msg_other_branch')).toBe(false);
    const preview = await loadSpine(turns(1), plan, assistant);
    expect(preview.map((m) => m.id)).toEqual([assistant, resultA]);
    const single = await loadSpine({ ...turns(3), sourceOnly: true }, plan, assistant);
    expect(single.map((m) => m.id)).toEqual([assistant]);
    const send = await loadSpine(
      {
        db,
        row: { ...row, appContext: { sourceMessageId: head } },
        state: { branchId: 'main', historyCount: 1 },
      },
      plan,
    );
    expect(send.map((m) => m.id)).toEqual([assistant, resultA, head]);
    await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, resultA));
    expect((await loadSpine(turns(2), plan, head)).map((m) => m.id)).toEqual([assistant, head]);
  });

  it('recovers parallel children and chains without extending a retained, complete spine', async () => {
    await db.update(messages).set({ parentId: assistant }).where(eq(messages.id, head));
    // Two unpinned b results exist. Neither one may win by database order.
    const read = async () => (await loadSpine(turns(2), plan, head)).map((m) => m.id);
    expect(await read()).toEqual([assistant, resultA, head]);
    await db.delete(messages).where(eq(messages.id, 'msg_other_branch'));
    expect(await read()).toEqual([assistant, resultA, resultB, head]);
    await db.update(messages).set({ parentId: assistant }).where(eq(messages.id, resultB));
    await db.update(messages).set({ parentId: resultA }).where(eq(messages.id, head));
    const complete = await loadSpine(turns(2), plan, head);
    expect(complete.map((m) => m.id)).toEqual([assistant, resultA, resultB, head]);
    await db.update(messages).set({ parentId: null }).where(eq(messages.id, resultB));
    expect(await read()).toEqual([assistant, resultA, head]);
  });

  it('reports fixed omission counts after trimming, without private values, sibling fields or field names', async () => {
    await db
      .update(messages)
      .set({ metadata: { siblingField: true } })
      .where(eq(messages.id, 'msg_other_branch'));
    const historyOmissions = {};
    const read = await loadSpine({ ...turns(2), historyOmissions }, plan, head);
    const expected = {
      privateReasoning: 1,
      privateSignatures: 3,
      unknownMetadataFields: 1,
      unknownToolFields: 2,
    };
    expect(historyOmissions).toEqual(expected);
    const details = (trace: boolean) =>
      JSON.parse(
        evidenceFor({
          trace,
          digest: 'digest',
          called: true,
          diagnostics: {},
          output: false,
          historyOmissions,
        }).mappingJson,
      );
    expect(details(true).historyOmissions).toEqual(expected);
    expect(details(false).historyOmissions).toBeUndefined();
    for (const marker of ['opaqueExtension', 'future', 'private reasoning', 'private signature']) {
      expect(JSON.stringify([details(true), read])).not.toContain(marker);
    }
    const trimmed = {};
    await loadSpine({ ...turns(1), historyOmissions: trimmed }, plan, head);
    expect(trimmed).toEqual({});
  });

  it.each(['compression', 'parallel'] as const)(
    'reconstructs only visible members of a legacy %s group without mutating its UI summary',
    async (type) => {
      const group = {
        ...row,
        id: 'legacy-group',
        type,
        content: 'stale summary with unrelated branch',
        metadata: { unknown: [1, null] },
      };
      await db.insert(messageGroups).values(group);
      await db
        .update(messages)
        .set({ messageGroupId: group.id })
        .where(inArray(messages.id, [assistant, resultA, resultB, 'msg_other_branch']));
      const read = async () =>
        (await loadSpine(turns(5), plan, head)).map((entry) => entry.content);
      expect(await read()).toEqual([
        'before window',
        'visible answer',
        '',
        'second result',
        'current',
      ]);
      await db.update(messages).set({ content: 'edited member' }).where(eq(messages.id, resultA));
      expect(await read()).toEqual([
        'before window',
        'visible answer',
        'edited member',
        'second result',
        'current',
      ]);
      const [unchanged] = await db
        .select()
        .from(messageGroups)
        .where(eq(messageGroups.id, group.id));
      expect(unchanged).toMatchObject(group);
    },
  );

  it('rechecks the active file and parse after compiling an authorized text substitute', async () => {
    const fileId = 'file_spine_document';
    const docId = 'doc_spine_parse';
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
      id: docId,
      userId,
      fileId,
      fileType: 'custom/document',
      content: 'report body',
      totalCharCount: 11,
      totalLineCount: 1,
      source: 'private-key',
      sourceType: 'file',
    });
    const input = create(StreamModelRequestSchema, {
      messages: await loadSpine(turns(1), plan, head),
      plan,
    });
    const part = input.messages[0].parts[0];
    expect(part.kind).toBe('excerpt');
    part.attachmentRef = '';
    part.kind = 'text';
    const payload = () =>
      payloadFor(
        db,
        {
          userId,
          topicId,
          agentId: 'agent',
          operationId: 'turn',
          hasHooks: undefined,
          deploymentId: 'deploy',
          workspaceId: undefined,
          plan,
          trigger: undefined,
          agentShare: undefined,
        },
        input,
      );
    expect(JSON.stringify((await payload()).messages)).toContain('report body');
    await db.update(documents).set({ isDeleted: true }).where(eq(documents.id, docId));
    await expect(payload()).rejects.toMatchObject({ code: Code.PermissionDenied });
    expect(
      (await loadSpine(turns(1), plan, head))[0].parts.map((part) => part.text),
    ).not.toContainEqual(expect.stringContaining('report body'));
    await db.update(files).set({ isDeleted: true }).where(eq(files.id, fileId));
    await expect(verifyFiles(db, row, [fileId])).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await expect(loadSpine(turns(1), plan, head)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });

  it('extends a window only to the parent call, never to an identically named sibling or an earlier prompt', async () => {
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([assistant, resultA, resultB, head]);
    expect(read[0].toolCalls.map((c) => c.id)).toEqual(['a', 'b']);
    expect(read[1]).toMatchObject({ role: 'tool', toolCallId: 'a', content: '' });
    expect(read[2]).toMatchObject({ role: 'tool', toolCallId: 'b', content: 'second result' });
    expect((await loadSpine(turns(1), plan, head)).map((m) => m.id)).toEqual([head]);
    expect(await loadSpine(turns(0), plan, head)).toEqual([]);
  });

  it.each([
    { label: 'no parent calls', tools: null },
    { label: 'only an out-of-window match', tools: raw.tools.slice(0, 1) },
  ])('keeps an orphan result inside the configured window with $label', async ({ tools }) => {
    await db.update(messages).set({ tools }).where(eq(messages.id, assistant));
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([resultB, head]);
    expect(read[0]).toMatchObject({ role: 'tool', toolCallId: 'b', content: 'second result' });
    expect((await loadSpine(turns(4), plan, head)).map((m) => m.id)).toEqual([
      assistant,
      resultA,
      resultB,
      head,
    ]);
  });

  it('does not extend a broken result chain with more orphan rows', async () => {
    await db.update(messages).set({ parentId: null }).where(eq(messages.id, resultA));
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([resultB, head]);
  });

  it('pairs an anonymous call with its anonymous result at the window boundary', async () => {
    await db
      .update(messages)
      .set({ tools: [raw.tools[0], { ...raw.tools[1], id: '' }] })
      .where(eq(messages.id, assistant));
    await db.update(messagePlugins).set({ toolCallId: '' }).where(eq(messagePlugins.id, resultB));
    const read = await loadSpine(turns(2), plan, head);
    expect(read.map((m) => m.id)).toEqual([assistant, resultA, resultB, head]);
  });

  it('keeps raw extension fields in storage and excludes private state from the next generation on the same channel', async () => {
    const read = await loadSpine(turns(4), plan, head);
    expect(read[0]).toMatchObject({
      id: assistant,
      content: 'visible answer',
      signature: '',
      reasoning: '',
    });
    expect(read[0].toolCalls.every((c) => !c.signature)).toBe(true);
    const [original] = await db
      .select({ metadata: messages.metadata, reasoning: messages.reasoning, tools: messages.tools })
      .from(messages)
      .where(eq(messages.id, assistant));
    expect(original).toEqual(raw);
  });
});
