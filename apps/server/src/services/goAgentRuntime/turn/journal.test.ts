// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { GetViewResponseSchema } from '@lobechat/proto/agent-runtime/turn';
import { eq } from 'drizzle-orm';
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

/** The model called a tool, and its call has a row. */
const calls = async () => {
  await message(ids.assistant, { content: '', tools: [call as never] });
  await db.insert(messages).values({
    content: '',
    createdAt: new Date(Date.now() + 1000),
    id: ids.tool,
    metadata: { operationId: ids.turn } as never,
    parentId: ids.assistant,
    role: 'tool',
    topicId: ids.topic,
    userId: ids.user,
  });
  await db.insert(messagePlugins).values({
    apiName: call.apiName,
    arguments: call.arguments,
    id: ids.tool,
    identifier: call.identifier,
    intervention: { status: 'pending' } as never,
    toolCallId: call.id,
    userId: ids.user,
  });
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
    await message(ids.tool, { content: 'Created' });
    await answers('...');
    holds({ messageId: answerId, text: 'Do' });
    expect(await read()).toEqual(['call_1 worked: Created', 'step_start', 'stream_start', 'Do']);
    await message(answerId, { content: 'Done.' });
    await operation({ status: 'done' });
    expect(await read()).toEqual(['ne.', 'stream_end', 'agent_runtime_end done']);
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
