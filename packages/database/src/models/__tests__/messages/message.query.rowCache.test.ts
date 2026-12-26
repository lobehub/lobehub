// The agent runtime reads the same topic again at every step. A read given a
// `MessageRowCache` must return exactly what a plain read returns, while the
// bodies of unchanged rows stay in the database.
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messagePlugins, messages, messageTranslates, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel, MessageRowCache } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'row-cache-test';
const topicId = 'row-cache-topic';
const model = new MessageModel(serverDB, userId);

/** What the database sent: every row of the base read, before bodies are filled in. */
const spyRows = (cache: MessageRowCache) => {
  const plan = cache.plan.bind(cache);
  const received: Record<string, any>[][] = [];
  vi.spyOn(cache, 'plan').mockImplementation(((shape: string, body: any) => {
    const planned = plan(shape, body);
    return {
      ...planned,
      resolve: (rows: any[]) => {
        received.push(structuredClone(rows));
        return planned.resolve(rows);
      },
    };
  }) as any);
  return {
    downloaded: () =>
      received
        .at(-1)!
        .filter((row) => !row.isHeld)
        .map((row) => row.id)
        .sort(),
    last: () => received.at(-1)!,
  };
};

const read = (rowCache?: MessageRowCache, params = {}) =>
  model.query({ topicId, ...params }, { allowShareVisitor: true, rowCache });

const at = (minute: number) => new Date(2024, 0, 1, 0, minute);

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ fullName: 'Reader', id: userId });
  await serverDB.insert(topics).values({ id: topicId, userId });
  await serverDB.insert(messages).values([
    { content: 'question', createdAt: at(1), id: 'm-user', role: 'user', topicId, userId },
    {
      content: 'thinking',
      createdAt: at(2),
      id: 'm-assistant',
      metadata: { collapsed: true },
      parentId: 'm-user',
      reasoning: { content: 'because', signature: 's' },
      role: 'assistant',
      tools: [{ apiName: 'run', arguments: '{}', id: 'call-1', identifier: 'sh', type: 'builtin' }],
      topicId,
      usage: { totalTokens: 5 },
      userId,
    },
    {
      content: 'output',
      createdAt: at(3),
      id: 'm-tool',
      parentId: 'm-assistant',
      role: 'tool',
      topicId,
      userId,
    },
  ]);
  await serverDB.insert(messagePlugins).values({
    apiName: 'run',
    arguments: '{"a":1}',
    id: 'm-tool',
    identifier: 'sh',
    intervention: { status: 'none' },
    state: { exitCode: 0, files: ['a'] },
    toolCallId: 'call-1',
    userId,
  });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('MessageModel.query with a MessageRowCache', () => {
  it('downloads every body once, then none while nothing changes', async () => {
    const cache = new MessageRowCache();
    const spy = spyRows(cache);
    const plain = await read();

    expect(await read(cache)).toEqual(plain);
    expect(spy.downloaded()).toEqual(['m-assistant', 'm-tool', 'm-user']);

    expect(await read(cache)).toEqual(plain);
    expect(spy.downloaded()).toEqual([]);
    expect(
      spy.last().map(({ content, plugin, tools }) => [content, plugin?.arguments, tools]),
    ).toEqual([
      [null, null, null],
      [null, undefined, null],
      [null, undefined, null],
    ]);
  });

  it.each([
    [
      'a message',
      'm-assistant',
      () =>
        serverDB.update(messages).set({ content: 'done' }).where(eq(messages.id, 'm-assistant')),
    ],
    [
      'a tool result stored beside the message',
      'm-tool',
      () =>
        serverDB
          .update(messagePlugins)
          .set({ state: { exitCode: 1 } })
          .where(eq(messagePlugins.id, 'm-tool')),
    ],
    [
      'a message that gains a plugin row',
      'm-user',
      () => serverDB.insert(messagePlugins).values({ id: 'm-user', identifier: 'late', userId }),
    ],
  ])('downloads only %s once it changed', async (_, id, change) => {
    const cache = new MessageRowCache();
    const spy = spyRows(cache);
    await read(cache);
    await change();

    const result = await read(cache);
    expect(result).toEqual(await read());
    expect(spy.downloaded()).toEqual([id]);

    await read(cache);
    expect(spy.downloaded()).toEqual([]);
  });

  it('sees two updates of one row made in a single transaction', async () => {
    const cache = new MessageRowCache();
    await serverDB.transaction(async (trx) => {
      const inner = new MessageModel(trx as unknown as LobeChatDatabase, userId);
      for (const content of ['first', 'second']) {
        await trx.update(messages).set({ content }).where(eq(messages.id, 'm-user'));
        const [row] = await inner.query({ topicId }, { allowShareVisitor: true, rowCache: cache });
        expect(row.content).toBe(content);
      }
    });
  });

  it('follows added, removed and translated messages', async () => {
    const cache = new MessageRowCache();
    await read(cache);

    await serverDB.delete(messages).where(eq(messages.id, 'm-tool'));
    await serverDB.insert(messages).values({
      content: 'next',
      createdAt: at(4),
      id: 'm-next',
      parentId: 'm-assistant',
      role: 'user',
      topicId,
      userId,
    });
    await serverDB.insert(messageTranslates).values({ content: 'frage', id: 'm-user', userId });

    const result = await read(cache);
    expect(result.map(({ id }) => id)).toEqual(['m-user', 'm-assistant', 'm-next']);
    expect(result).toEqual(await read());
  });

  it('reads everything again when the projection differs', async () => {
    const cache = new MessageRowCache();
    await read(cache);

    const projected = { omitReasoningContent: true, viewModelPluginState: true };
    expect(await read(cache, projected)).toEqual(await read(undefined, projected));
    expect(await read(cache)).toEqual(await read());
  });

  it('is not affected by a reader that edits the rows it got', async () => {
    const cache = new MessageRowCache();
    const plain = await read();

    for (let round = 0; round < 2; round += 1) {
      const [, assistant, tool] = (await read(cache)) as any[];
      assistant.tools[0].apiName = 'edited';
      assistant.metadata.collapsed = false;
      tool.pluginState.files.push('b');
      tool.plugin.arguments = 'edited';
    }

    expect(await read(cache)).toEqual(plain);
  });
});
