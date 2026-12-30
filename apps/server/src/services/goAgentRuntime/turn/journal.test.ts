// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { GetViewResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, messagePlugins, messages } from '@/database/schemas';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { call, clean, ids, seed } from '../host/host.testHelper';
import { turnEvents } from './journal';
import { type FakeTurn, fakeTurn } from './turn.testHelper';
import type { TurnView } from './view';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const caller = { userId: ids.user };
const answerId = 'journal-answer';
let go: FakeTurn;

const holds = (view: Partial<TurnView>) =>
  go.view.mockResolvedValue(
    create(GetViewResponseSchema, {
      epoch: 1n,
      found: true,
      viewJson: JSON.stringify({ messageId: ids.assistant, status: 'running', ...view }),
      viewSeq: 1n,
    }),
  );
const operation = (values: Partial<typeof agentOperations.$inferInsert>) =>
  db.update(agentOperations).set(values).where(eq(agentOperations.id, ids.turn));
const message = (id: string, values: Partial<typeof messages.$inferInsert>) =>
  db.update(messages).set(values).where(eq(messages.id, id));

/** A released command line: it goes on from the last id, and refuses a page that does not fit. */
const reader = () => {
  let cursor = '0';
  const isAfter = (id: string, last: string) => {
    const [a, b] = id.split('-').map(BigInt);
    const [c, d = 0n] = last.split('-').map(BigInt);
    return a > c || (a === c && b > d);
  };
  return async (limit?: number) => {
    const told: string[] = [];
    for (let more = true; more;) {
      const page = await turnEvents(go, caller, ids.turn, { cursor, limit });
      expect(page.available).toBe(true);
      if (cursor === '0') expect(page.events[0].type).toBe('agent_runtime_init');
      for (const event of page.events) {
        expect(event.id).toMatch(/^\d+-\d+$/);
        expect(isAfter(event.id!, cursor)).toBe(true);
        expect(event.operationId).toBe(ids.turn);
        cursor = event.id!;
        const { content, reason, reasoning, toolsCalling } = event.data;
        told.push(
          event.type === 'stream_chunk'
            ? (content ?? (reasoning ? `(${reasoning})` : `calls ${toolsCalling[0].apiName}`))
            : event.type === 'tool_end'
              ? `${event.data.payload.toolCalling.id} ${event.data.isSuccess ? 'worked' : 'failed'}: ${event.data.result.content}`
              : event.type + (reason ? ` ${reason}` : ''),
        );
      }
      expect(page.nextCursor).toBe(cursor);
      more = page.hasMore;
    }
    return told;
  };
};
const start = ['agent_runtime_init', 'step_start', 'stream_start'];

beforeEach(async () => {
  await seed(db, { toolRow: false });
  await message(ids.assistant, { content: '...', tools: null });
  go = fakeTurn(db);
});
afterAll(() => clean(db));

/** A row of a call, a little behind the one before it, as Go adds them for all calls at once. */
const toolRow = async (id: string, callId: string, position = 0, intervention?: object) => {
  await db.insert(messages).values({
    content: '',
    createdAt: sql`now() + interval '1 second' + ${position} * interval '1 microsecond'`,
    id,
    metadata: { operationId: ids.turn } as never,
    parentId: ids.assistant,
    role: 'tool',
    topicId: ids.topic,
    userId: ids.user,
  });
  await db.insert(messagePlugins).values({
    apiName: call.apiName,
    arguments: call.arguments,
    id,
    identifier: call.identifier,
    intervention: intervention as never,
    toolCallId: callId,
    userId: ids.user,
  });
};
/** What a call came back with, stored as Go does it. */
const returns = (id: string, content: string) =>
  message(id, {
    content,
    metadata: { operationId: ids.turn, toolExecutionTimeMs: 5 } as never,
  });

/** The model called a tool that has to be approved. */
const calls = async () => {
  await message(ids.assistant, { content: '', tools: [call as never] });
  await toolRow(ids.tool, call.id, 0, { status: 'pending' });
};
const second = 'journal-tool-2';
/** The model called two tools that the server runs at the same time. */
const callsTwo = async () => {
  await message(ids.assistant, {
    content: '',
    tools: [call as never, { ...call, id: 'call_2' } as never],
  });
  await toolRow(ids.tool, call.id, 0);
  await toolRow(second, 'call_2', 1);
};
const answers = (content: string) =>
  db.insert(messages).values({
    content,
    createdAt: new Date(Date.now() + 2000),
    id: answerId,
    metadata: { operationId: ids.turn } as never,
    role: 'assistant',
    topicId: ids.topic,
    userId: ids.user,
  });

describe('a client that reads the events of a run from the server', () => {
  it('gets an answer as it grows, and its end once', async () => {
    const read = reader();
    holds({ reasoning: 'Hm', text: '' });
    expect(await read()).toEqual([...start, '(Hm)']);
    holds({ reasoning: 'Hmm.', text: 'One ' });
    expect(await read()).toEqual(['(m.)', 'One ']);
    expect(await read()).toEqual([]);
    holds({ reasoning: 'Hmm.', text: 'One two 😀' });
    expect(await read()).toEqual(['two 😀']);

    await message(ids.assistant, {
      content: 'One two 😀 three',
      reasoning: { content: 'Hmm.' },
    });
    await operation({ status: 'done', stepCount: 1 });
    holds({ status: 'running', text: 'One two 😀' });
    expect(await read()).toEqual([' three', 'stream_end', 'agent_runtime_end done']);
  });

  it('gets the same from the start, page by page', async () => {
    await message(ids.assistant, { content: 'All of it' });
    await operation({ status: 'done' });
    for (const limit of [1, 2, 200])
      expect(await reader()(limit)).toEqual([
        ...start,
        'All of it',
        'stream_end',
        'agent_runtime_end done',
      ]);
  });

  it('gets the new text when the model was asked again', async () => {
    const read = reader();
    holds({ text: 'A first try' });
    expect(await read()).toEqual([...start, 'A first try']);
    holds({ text: 'Another' });
    expect(await read()).toEqual(['stream_end', 'Another']);
    holds({ text: 'Another one' });
    expect(await read()).toEqual([' one']);
  });

  it('is told that a run waits only while it does', async () => {
    await calls();
    await operation({ status: 'waiting_for_human' });
    const waiting = reader();
    expect(await waiting()).toEqual([
      ...start,
      'calls createTodos',
      'stream_end',
      'agent_runtime_end waiting_for_human',
    ]);

    // Approved, and it goes on as the same run.
    await operation({ status: 'running' });
    await db
      .update(messagePlugins)
      .set({ intervention: { status: 'approved' } as never })
      .where(eq(messagePlugins.id, ids.tool));
    holds({ openCalls: [{ toolMessageId: ids.tool } as never], status: 'running' });
    const read = reader();
    expect(await read()).toEqual([...start, 'calls createTodos', 'stream_end']);
    await returns(ids.tool, 'Created');
    await answers('...');
    holds({ messageId: answerId, text: 'Do' });
    expect(await read()).toEqual(['call_1 worked: Created', 'step_start', 'stream_start', 'Do']);
    await message(answerId, { content: 'Done.' });
    await operation({ status: 'done' });
    expect(await read()).toEqual(['ne.', 'stream_end', 'agent_runtime_end done']);
  });

  it('gets the result of each tool when that tool is done, not before', async () => {
    await callsTwo();
    const read = reader();
    expect(await read()).toEqual([...start, 'calls createTodos', 'stream_end']);
    // The other one is done first.
    await returns(second, 'Second');
    expect(await read()).toEqual([]);
    await returns(ids.tool, 'First');
    expect(await read()).toEqual(['call_1 worked: First', 'call_2 worked: Second']);
  });

  it('gets the results of tools that return nothing or fail', async () => {
    await callsTwo();
    const read = reader();
    await read();
    await returns(ids.tool, '');
    expect(await read()).toEqual(['call_1 worked: ']);
    await db
      .update(messagePlugins)
      .set({ error: { message: 'Refused' } as never })
      .where(eq(messagePlugins.id, second));
    expect(await read()).toEqual(['call_2 failed: ']);
  });

  it('is told of a call that never got a result once the run is over', async () => {
    await callsTwo();
    const read = reader();
    await read();
    await operation({ status: 'interrupted' });
    expect(await read()).toEqual([
      'call_1 failed: ',
      'call_2 failed: ',
      'agent_runtime_end interrupted',
    ]);
  });

  describe.each([
    ['moved to the trash', (id: string) => message(id, { isDeleted: true })],
    ['deleted for good', (id: string) => db.delete(messages).where(eq(messages.id, id))],
  ])('when a message is %s while it reads', (_, remove) => {
    it('gets the rest and the end', async () => {
      await callsTwo();
      await returns(ids.tool, 'First');
      await returns(second, 'Second');
      await answers('...');
      holds({ messageId: answerId, text: 'Do' });
      const read = reader();
      expect((await read()).at(-1)).toBe('Do');

      await remove(second);
      holds({ messageId: answerId, text: 'Done' });
      expect(await read()).toEqual(['ne']);
      await remove(ids.tool);
      await message(answerId, { content: 'Done.' });
      await operation({ status: 'done' });
      expect(await read()).toEqual(['.', 'stream_end', 'agent_runtime_end done']);
      expect(await read()).toEqual([]);
    });

    it('gets the end without the message it read last', async () => {
      holds({ text: 'Half' });
      const read = reader();
      await read();
      await remove(ids.assistant);
      await operation({ status: 'done' });
      expect(await read()).toEqual(['agent_runtime_end done']);
    });
  });

  it('is told why a run failed', async () => {
    await operation({ error: { message: 'No quota' } as never, status: 'error' });
    const { events } = await turnEvents(go, caller, ids.turn);
    expect(events.at(-1)).toMatchObject({
      data: { finalState: { error: { message: 'No quota' } }, reason: 'error' },
      type: 'agent_runtime_end',
    });
  });

  it('is only somebody who may see the run', async () => {
    await expect(turnEvents(go, { userId: 'somebody' }, ids.turn)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
