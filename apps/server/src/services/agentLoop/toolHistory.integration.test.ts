import { create } from '@bufbuild/protobuf';
import { ActivatorApiName, LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  messagePlugins,
  messages,
  threads,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { loadSpine } from './loadSpine';
import { historicalToolIds } from './toolActivation';
import { toolDisplay } from './toolHistory';

const db = await getTestDB();
const userId = 'spine-tool-owner';
const collaborator = 'spine-tool-collaborator';
const workspaceId = 'spine-tool-workspace';
const topicId = 'tpc_spine_tool';
const turnId = 'op_spine_tool';
const sourceMessageId = 'msg_spine_user';
const assistantMessageId = 'msg_spine_call';
const id = 'msg_spine_result';
const actionId = 'spine-action';
const call = { id: 'spine-call', name: 'inspect', argumentsJson: '{}' };
const scope = { userId, topicId, workspaceId: null };
const plan = create(PlanSchema, {
  generation: 2n,
  tools: [{ name: call.name, namespace: 'builtin', apiName: 'inspect' }],
});
const read = (user = userId, workspace: string | null = null) =>
  loadSpine(
    { db, row: { ...scope, userId: user, workspaceId: workspace }, state: {} },
    plan,
    'msg_spine_done',
  );
const ack =
  '{"actionId":"spine-action","state":"pending_approval","executed":false,"instruction":"可继续独立工作，等待本动作的后续通知。"}';
const image = { url: 'https://images.example.test/one.png', mediaType: 'image/png' };
const extra = 'private structured display state';

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
});
afterEach(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, collaborator));
  await db.delete(users).where(eq(users.id, userId));
});

/** No execution or receipt fixture: these are the only durable business
 * rows available when a collaborator continues a long-completed operation. */
async function complete(content: string, delayed = false, success = true) {
  const loopAction = { actionId, toolName: call.name, ownerTurn: turnId, version: 2 };
  const ids = ['event:' + actionId + '/2', 'event:' + actionId + '/2'];
  await db.insert(messages).values([
    { ...scope, id: sourceMessageId, role: 'user', content: 'inspect' },
    {
      ...scope,
      id: assistantMessageId,
      parentId: sourceMessageId,
      role: 'assistant',
      tools: [
        {
          id: call.id,
          identifier: 'builtin',
          apiName: 'inspect',
          arguments: '{}',
          type: 'builtin',
        },
      ],
    },
    {
      ...scope,
      id,
      parentId: assistantMessageId,
      role: 'tool',
      content,
      metadata: { loopAction, ...(delayed && { loopAck: ack }) },
    },
    {
      ...scope,
      id: 'msg_spine_done',
      parentId: id,
      role: 'assistant',
      content: 'answer',
      metadata: delayed ? { loopNotifications: true, loopLink: { turnId, ids } } : {},
    },
  ]);
  await db.insert(messagePlugins).values({
    id,
    userId,
    toolCallId: call.id,
    type: 'builtin',
    identifier: 'builtin',
    apiName: 'inspect',
    state: {
      summary: extra,
      status: success ? 'completed' : 'failed',
      images: [{ ...image, private: extra }],
    },
    error: success ? null : { message: extra },
  });
}

describe('business history after execution records expire', () => {
  it.each([
    '',
    'x'.repeat(96 * 1024),
    '机密 tool output '.repeat(8192),
    '{"content":"literal JSON","success":true}',
  ])(
    'restores verbatim tool text and image references from the selected rows, case %#',
    async (content) => {
      await complete(content);
      const history = await read();
      expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
      expect(history[2].content === content).toBe(true);
      expect(history[2].parts.map((p) => [p.kind, JSON.parse(p.text)])).toEqual([
        ['tool-image', image],
      ]);
      expect(history[2].parts[0].text).not.toContain(extra);
    },
  );
  it('reclaims at the original source even after tool progress and a follow-up have been committed', async () => {
    await complete('persisted', true);
    await db.insert(messages).values({
      ...scope,
      id: 'msg_steer',
      parentId: 'msg_spine_done',
      role: 'user',
      content: 'steer',
      metadata: { steer: true },
    });
    const history = await loadSpine(
      { db, row: { ...scope, appContext: { sourceMessageId } }, state: { branchId: 'active' } },
      plan,
    );
    expect(history.map((m) => m.id)).toEqual([sourceMessageId]);
    expect(history[0].content).toBe('inspect');
    const preview = await loadSpine({ db, row: scope, state: {} }, plan, 'msg_steer');
    expect(preview.map((m) => m.content)).toEqual([
      'inspect',
      '',
      ack,
      'Tool update for inspect (spine-call): persisted',
      'answer',
      'steer',
    ]);
  });
  describe('an outcome that arrived after its turn had ended', () => {
    const at = (seconds: number) => new Date(1_700_000_000_000 + seconds * 1000);
    const update = 'Tool update for inspect (spine-call): declined';
    type Row = Partial<typeof messages.$inferInsert> & { role: string; id: string };
    /** Turn 1 leaves the call pending. Turns 2 and 3 follow in the same topic. */
    async function conversation(closedAt: number | undefined, extra: Row[] = []) {
      await complete('declined', true);
      const loopAction = {
        actionId,
        toolName: call.name,
        ownerTurn: turnId,
        version: closedAt ? 2 : 1,
        status: closedAt ? 'rejected' : 'pending',
        ...(closedAt && { closedAtMs: at(closedAt).getTime() }),
      };
      await db
        .update(messages)
        .set({ metadata: { loopAction, loopAck: ack, operationId: turnId } })
        .where(eq(messages.id, id));
      for (const key of [assistantMessageId, 'msg_spine_done'])
        await db
          .update(messages)
          .set({ metadata: { operationId: turnId } })
          .where(eq(messages.id, key));
      const rows: Row[] = [
        { id: 'user-2', role: 'user', createdAt: at(20) },
        ...extra,
        {
          id: 'reply-2',
          role: 'assistant',
          createdAt: at(21),
          metadata: { operationId: 'turn-2' },
        },
        { id: 'user-3', role: 'user', createdAt: at(40) },
      ];
      let parentId = 'msg_spine_done';
      for (const row of rows) {
        await db.insert(messages).values({ ...scope, content: row.id, parentId, ...row });
        parentId = row.id;
      }
    }
    const input = async (head: string, turn = {}) =>
      (await loadSpine({ db, row: { ...scope, ...turn }, state: {} }, plan, head)).map(
        (message) => message.content,
      );
    const before = ['inspect', '', ack, 'answer'];

    it('is reported once, at the first turn that started afterwards', async () => {
      await conversation(10);
      const second = await input('user-2');
      expect(second).toEqual([...before, update, 'user-2']);
      const third = await input('user-3');
      expect(third).toEqual([...second, 'reply-2', 'user-3']);
    });

    it('does not change the input of a turn that had already started', async () => {
      const steer = { id: 'steer', role: 'user', createdAt: at(35), metadata: { steer: true } };
      await conversation(30, [steer]);
      expect(await input('user-2')).toEqual([...before, 'user-2']);
      expect(await input('user-3')).toEqual([
        ...before,
        'user-2',
        'steer',
        'reply-2',
        update,
        'user-3',
      ]);
    });

    it('stays pending until there is an outcome', async () => {
      await conversation(undefined);
      expect(await input('user-3')).toEqual([...before, 'user-2', 'reply-2', 'user-3']);
    });

    it('reaches an approved continuation unless its own worker delivers it', async () => {
      await conversation(10);
      const continuation = { startedAt: at(15) };
      const tail = 'msg_spine_done';
      expect(await input(tail, { id: 'turn-x', ...continuation })).toEqual([...before, update]);
      expect(await input(tail, { id: turnId, ...continuation })).toEqual(before);
      expect(await input(tail, { id: 'turn-x', startedAt: at(5) })).toEqual(before);
    });
  });
  it('uses the failure body and keeps structured error details private', async () => {
    await complete('read failed', false, false);
    expect((await read())[2].content).toBe('read failed');
  });
  it.each([false, true])(
    'honors edits and replays a delayed acknowledgement exactly once, delayed=%s',
    async (delayed) => {
      await complete('old body', delayed);
      await db.update(messages).set({ content: 'edited' }).where(eq(messages.id, id));
      const history = await read();
      expect(history[2].content).toBe(delayed ? ack : 'edited');
      expect(history.map((m) => m.content).join(' ')).not.toContain('old body');
      if (delayed) {
        expect(history[2].parts).toEqual([]);
        expect(history.map((m) => m.role)).toEqual([
          'user',
          'assistant',
          'tool',
          'user',
          'assistant',
        ]);
        expect(history[3].content).toBe('Tool update for inspect (spine-call): edited');
        expect(history[3].parts.map((p) => JSON.parse(p.text))).toEqual([image]);
      }
    },
  );
  it.each([false, true])(
    'replays exactly the same message and approved media for a colleague, delayed=%s',
    async (delayed) => {
      await complete('shared body', delayed);
      await db.insert(users).values({ id: collaborator });
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: 'Tool', slug: workspaceId, primaryOwnerId: userId });
      await db.insert(workspaceMembers).values([
        { userId, workspaceId, role: 'owner' },
        { userId: collaborator, workspaceId },
      ]);
      await db.update(topics).set({ workspaceId }).where(eq(topics.id, topicId));
      await db.update(messages).set({ workspaceId }).where(eq(messages.topicId, topicId));
      await db.update(messagePlugins).set({ workspaceId }).where(eq(messagePlugins.userId, userId));
      const mine = await read(userId, workspaceId);
      const shared = await read(collaborator, workspaceId);
      expect(shared).toEqual(mine);
      expect(shared.map((m) => m.content).join(' ')).toContain('shared body');
      expect(shared.map((m) => m.content).join(' ')).not.toContain(extra);
    },
  );
  it('refuses media from a plugin row outside the owner scope', async () => {
    await complete('allowed');
    await db.insert(users).values({ id: collaborator });
    await db.update(messagePlugins).set({ userId: collaborator }).where(eq(messagePlugins.id, id));
    expect((await read())[2].parts).toEqual([]);
  });
  it('decodes raw payloads only at receipt ingestion', () => {
    expect(toolDisplay(ack)).toMatchObject({
      ack,
      content: '',
      state: { status: 'pending_approval' },
    });
    expect(
      toolDisplay(
        JSON.stringify({ content: 'failure', success: false, state: { summary: extra } }),
      ),
    ).toMatchObject({
      content: 'failure',
      state: { status: 'failed', summary: extra },
    });
  });
});

it.each(['continuation', 'isolation', 'standalone'] as const)(
  'selects only the authorized activations before inserting the first user message in a %s thread',
  async (type) => {
    await complete('activated');
    await db
      .update(messagePlugins)
      .set({
        identifier: LobeActivatorIdentifier,
        apiName: ActivatorApiName.activateTools,
        state: { activatedTools: [{ identifier: 'preview' }] },
      })
      .where(eq(messagePlugins.id, id));
    const branch = 'thread-selected';
    await db
      .insert(threads)
      .values({ ...scope, id: branch, type, sourceMessageId: 'msg_spine_done' });
    const read = (priorHeadId: string) =>
      historicalToolIds(
        { db, userId },
        { topicId, priorHeadId, userMessageId: 'msg_not_yet_inserted' } as Parameters<
          typeof historicalToolIds
        >[1],
        branch,
      );
    const expected = type === 'continuation' ? ['preview'] : undefined;
    expect(await read('msg_spine_done')).toEqual(expected);
    await db.insert(messages).values({
      ...scope,
      id: 'msg_thread_head',
      threadId: branch,
      parentId: 'msg_spine_done',
      role: 'user',
      content: 'follow-up',
    });
    expect(await read('msg_thread_head')).toEqual(expected);
    expect(await read(id)).toBeUndefined();
  },
);
