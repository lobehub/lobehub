import { Chat } from 'chat';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LobeTelegramAdapter } from './guestAdapter';
import {
  getTelegramGuestSession,
  resetTelegramGuestSessionsForTest,
  saveTelegramGuestSession,
} from './guestSession';
import { isGuestTelegramThreadId } from './threadId';

vi.mock('@/server/modules/AgentRuntime/redis', () => ({
  getAgentRuntimeRedisClient: () => null,
}));

const GET_ME_RESPONSE = () =>
  new Response(
    JSON.stringify({
      ok: true,
      result: { first_name: 'Bot', id: 999, is_bot: true, username: 'mybot' },
    }),
    { headers: { 'Content-Type': 'application/json' }, status: 200 },
  );

const mockGetMe = () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(GET_ME_RESPONSE());
};

const processUpdate = (adapter: LobeTelegramAdapter, update: unknown) => {
  (adapter as unknown as { processUpdate: (value: unknown) => void }).processUpdate(update);
};

const createGuestAdapter = (
  sessionScope: string,
  extra?: Partial<ConstructorParameters<typeof LobeTelegramAdapter>[0]>,
) =>
  new LobeTelegramAdapter(
    {
      botToken: '1:token',
      secretToken: 'test-secret',
      userName: 'mybot',
      ...extra,
    },
    sessionScope,
  );

const createMemoryState = () => {
  const values = new Map<string, unknown>();
  return {
    acquireLock: async (threadId: string) => ({
      expiresAt: Number.MAX_SAFE_INTEGER,
      threadId,
      token: 'token',
    }),
    appendToList: async () => {},
    connect: async () => {},
    delete: async (key: string) => {
      values.delete(key);
    },
    dequeue: async () => null,
    disconnect: async () => {},
    enqueue: async () => 1,
    extendLock: async () => true,
    forceReleaseLock: async () => {},
    get: async (key: string) => values.get(key) ?? null,
    getList: async () => [],
    isSubscribed: async () => false,
    queueDepth: async () => 0,
    releaseLock: async () => {},
    set: async (key: string, value: unknown) => {
      values.set(key, value);
    },
    setIfNotExists: async (key: string, value: unknown) => {
      if (values.has(key)) return false;
      values.set(key, value);
      return true;
    },
    subscribe: async () => {},
    unsubscribe: async () => {},
  };
};

afterEach(() => {
  resetTelegramGuestSessionsForTest();
  vi.restoreAllMocks();
});

describe('LobeTelegramAdapter Guest Mode', () => {
  it('exposes processUpdate so Guest Mode can subclass the Chat SDK adapter', () => {
    expect('processUpdate' in LobeTelegramAdapter.prototype).toBe(true);
  });

  it('treats guest thread ids as non-DM', () => {
    const adapter = createGuestAdapter('bot-1');
    expect(adapter.isDM('telegram:guest:-100123')).toBe(false);
    expect(isGuestTelegramThreadId('telegram:guest:-100123')).toBe(true);
  });

  it('keeps guest and member channels in separate namespaces', () => {
    const adapter = createGuestAdapter('bot-1');

    const firstGuest = adapter.channelIdFromThreadId('telegram:guest:-100123:bot:bot-1:message:11');
    const secondGuest = adapter.channelIdFromThreadId(
      'telegram:guest:-100123:bot:bot-1:message:12',
    );
    expect(firstGuest).toBe('telegram:guest:-100123:bot:bot-1:message:11');
    expect(secondGuest).toBe('telegram:guest:-100123:bot:bot-1:message:12');
    expect(firstGuest).not.toBe(secondGuest);
    expect(adapter.channelIdFromThreadId('telegram:-100123')).toBe('telegram:-100123');
  });

  it('routes guest_message updates as mentions on a guest thread', async () => {
    mockGetMe();
    const adapter = createGuestAdapter('bot-1');

    const mentions: Array<{ id: string; isMention?: boolean; raw?: unknown; threadId: string }> =
      [];
    const bot = new Chat({
      adapters: { telegram: adapter },
      state: createMemoryState() as never,
      userName: 'mybot',
    });
    bot.onNewMention(async (thread, message) => {
      mentions.push({
        id: message.id,
        isMention: message.isMention,
        raw: message.raw,
        threadId: thread.id,
      });
    });
    await bot.initialize();

    processUpdate(adapter, {
      guest_message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        from: { first_name: 'Ada', id: 7, is_bot: false, username: 'ada' },
        guest_bot_caller_user: { first_name: 'Ada', id: 7, is_bot: false, username: 'ada' },
        guest_query_id: 'gq-42',
        message_id: 11,
        text: '@mybot hello',
      },
      update_id: 1,
    });

    await vi.waitFor(() => {
      expect(mentions.length).toBeGreaterThan(0);
    });

    expect(mentions[0]?.threadId).toBe('telegram:guest:-100123:bot:bot-1:message:11');
    expect(mentions[0]?.id).toBe('guest:bot-1:-100123:11');
    expect(mentions[0]?.isMention).toBe(true);
    expect((mentions[0]?.raw as { guest_query_id?: string } | undefined)?.guest_query_id).toBe(
      'gq-42',
    );
  });

  it('does not dedupe the same Telegram message across guest bots', async () => {
    mockGetMe();

    const state = createMemoryState() as never;
    const mentions: Array<{ id: string; threadId: string }> = [];
    const createBot = async (sessionScope: string) => {
      const adapter = createGuestAdapter(sessionScope);
      const bot = new Chat({
        adapters: { telegram: adapter },
        state,
        userName: 'mybot',
      });
      bot.onNewMention(async (thread, message) => {
        mentions.push({ id: message.id, threadId: thread.id });
      });
      await bot.initialize();
      return adapter;
    };

    const firstAdapter = await createBot('bot-1');
    const secondAdapter = await createBot('bot-2');
    const update = {
      guest_message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        guest_bot_caller_user: { first_name: 'Ada', id: 7, is_bot: false },
        guest_query_id: 'gq-42',
        message_id: 11,
        text: 'hello',
      },
      update_id: 1,
    };

    processUpdate(firstAdapter, update);
    processUpdate(secondAdapter, update);

    await vi.waitFor(() => {
      expect(mentions).toHaveLength(2);
    });
    expect(mentions).toEqual(
      expect.arrayContaining([
        {
          id: 'guest:bot-1:-100123:11',
          threadId: 'telegram:guest:-100123:bot:bot-1:message:11',
        },
        {
          id: 'guest:bot-2:-100123:11',
          threadId: 'telegram:guest:-100123:bot:bot-2:message:11',
        },
      ]),
    );
  });

  it('captures the summoning user locale into the guest session', async () => {
    mockGetMe();
    const adapter = createGuestAdapter('bot-1');

    const bot = new Chat({
      adapters: { telegram: adapter },
      state: createMemoryState() as never,
      userName: 'mybot',
    });
    bot.onNewMention(async () => {});
    await bot.initialize();

    processUpdate(adapter, {
      guest_message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        guest_bot_caller_user: {
          first_name: 'Ada',
          id: 7,
          is_bot: false,
          language_code: 'zh-hans',
        },
        guest_query_id: 'gq-locale',
        message_id: 13,
        text: '@mybot 你好',
      },
      update_id: 3,
    });

    await vi.waitFor(async () => {
      const session = await getTelegramGuestSession(
        'bot-1',
        'telegram:guest:-100123:bot:bot-1:message:13',
      );
      expect(session).toMatchObject({ guestQueryId: 'gq-locale', locale: 'zh-CN' });
    });
  });

  it('preserves outbound session state when Telegram redelivers a guest update', async () => {
    mockGetMe();
    const adapter = createGuestAdapter('bot-1');
    const mentions: string[] = [];
    const bot = new Chat({
      adapters: { telegram: adapter },
      state: createMemoryState() as never,
      userName: 'mybot',
    });
    bot.onNewMention(async (_thread, message) => {
      mentions.push(message.id);
    });
    await bot.initialize();

    const update = {
      guest_message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        guest_bot_caller_user: { first_name: 'Ada', id: 7, is_bot: false },
        guest_query_id: 'gq-duplicate',
        message_id: 14,
        text: '@mybot hello',
      },
      update_id: 4,
    };
    const threadId = 'telegram:guest:-100123:bot:bot-1:message:14';

    processUpdate(adapter, update);
    await vi.waitFor(() => {
      expect(mentions).toHaveLength(1);
    });
    await saveTelegramGuestSession('bot-1', threadId, {
      guestQueryId: 'gq-duplicate',
      inlineMessageId: 'inline-14',
      lastText: 'photo reply',
      mediaType: 'photo',
    });

    processUpdate(adapter, update);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mentions).toHaveLength(1);
    await expect(getTelegramGuestSession('bot-1', threadId)).resolves.toMatchObject({
      inlineMessageId: 'inline-14',
      lastText: 'photo reply',
      mediaType: 'photo',
    });
  });

  it('rejects guest updates from users outside the adapter allowlist', async () => {
    mockGetMe();
    const adapter = createGuestAdapter('bot-1', { allowedUserIds: ['42'] });
    const mentions: string[] = [];
    const bot = new Chat({
      adapters: { telegram: adapter },
      state: createMemoryState() as never,
      userName: 'mybot',
    });
    bot.onNewMention(async (_thread, message) => {
      mentions.push(message.id);
    });
    await bot.initialize();

    processUpdate(adapter, {
      guest_message: {
        chat: { id: -100123, type: 'supergroup' },
        guest_bot_caller_user: { first_name: 'Blocked', id: 7, is_bot: false },
        guest_query_id: 'gq-blocked',
        message_id: 12,
        text: 'hello',
      },
      update_id: 2,
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mentions).toEqual([]);
  });
});

describe('LobeTelegramAdapter direct reply to bot', () => {
  it('routes a direct group reply to the bot message as an explicit mention without @username', async () => {
    mockGetMe();
    const adapter = createGuestAdapter('999');
    const mentions: Array<{ id: string; isMention?: boolean; text: string; threadId: string }> = [];
    const bot = new Chat({
      adapters: { telegram: adapter },
      state: createMemoryState() as never,
      userName: 'mybot',
    });
    bot.onNewMention(async (thread, message) => {
      mentions.push({
        id: message.id,
        isMention: message.isMention,
        text: message.text,
        threadId: thread.id,
      });
    });
    await bot.initialize();

    processUpdate(adapter, {
      message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        from: { first_name: 'Cat', id: 7, is_bot: false, username: 'cat' },
        message_id: 21,
        reply_to_message: {
          chat: { id: -100123, title: 'Room', type: 'supergroup' },
          date: 1,
          from: { first_name: 'Bot', id: 999, is_bot: true, username: 'mybot' },
          message_id: 20,
          text: 'Report is up as a canvas card above',
        },
        text: '用中文',
      },
      update_id: 21,
    });

    await vi.waitFor(() => {
      expect(mentions).toHaveLength(1);
    });

    expect(mentions[0]).toMatchObject({
      id: '-100123:21',
      isMention: true,
      text: '用中文',
      threadId: 'telegram:-100123',
    });
  });

  it('wakes on media-only direct replies to the bot message with no text', async () => {
    mockGetMe();
    const adapter = createGuestAdapter('999');
    const mentions: Array<{ attachments: number; isMention?: boolean }> = [];
    const bot = new Chat({
      adapters: { telegram: adapter },
      state: createMemoryState() as never,
      userName: 'mybot',
    });
    bot.onNewMention(async (_thread, message) => {
      mentions.push({
        attachments: message.attachments.length,
        isMention: message.isMention,
      });
    });
    await bot.initialize();

    processUpdate(adapter, {
      message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        from: { first_name: 'Cat', id: 7, is_bot: false },
        message_id: 22,
        photo: [{ file_id: 'photo-1', file_unique_id: 'u-1', height: 100, width: 100 }],
        reply_to_message: {
          chat: { id: -100123, title: 'Room', type: 'supergroup' },
          date: 1,
          from: { first_name: 'Bot', id: 999, is_bot: true, username: 'mybot' },
          message_id: 20,
          text: 'Send me the screenshot',
        },
      },
      update_id: 22,
    });

    await vi.waitFor(() => {
      expect(mentions).toHaveLength(1);
    });
    expect(mentions[0]).toEqual({ attachments: 1, isMention: true });
  });

  it('does not treat a forum topic root anchor or reply to another user as a bot mention', async () => {
    mockGetMe();
    const adapter = createGuestAdapter('999');
    const mentions: string[] = [];
    const bot = new Chat({
      adapters: { telegram: adapter },
      state: createMemoryState() as never,
      userName: 'mybot',
    });
    bot.onNewMention(async (_thread, message) => {
      mentions.push(message.id);
    });
    await bot.initialize();

    processUpdate(adapter, {
      message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        from: { first_name: 'Cat', id: 7, is_bot: false },
        is_topic_message: true,
        message_id: 43,
        message_thread_id: 42,
        reply_to_message: {
          chat: { id: -100123, title: 'Room', type: 'supergroup' },
          date: 1,
          forum_topic_created: { name: 'Topic' },
          from: { first_name: 'Bot', id: 999, is_bot: true, username: 'mybot' },
          message_id: 42,
        },
        text: 'regular chatter inside bot-created topic',
      },
      update_id: 23,
    });

    processUpdate(adapter, {
      message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        from: { first_name: 'Cat', id: 7, is_bot: false },
        message_id: 44,
        reply_to_message: {
          chat: { id: -100123, title: 'Room', type: 'supergroup' },
          date: 1,
          from: { first_name: 'Bob', id: 8, is_bot: false, username: 'bob' },
          message_id: 41,
          text: 'hello',
        },
        text: 'replying to bob',
      },
      update_id: 24,
    });

    processUpdate(adapter, {
      message: {
        chat: { id: -100123, title: 'Room', type: 'supergroup' },
        date: 1,
        entities: [{ length: 16, offset: 0, type: 'bot_command' }],
        from: { first_name: 'Cat', id: 7, is_bot: false },
        message_id: 45,
        reply_to_message: {
          chat: { id: -100123, title: 'Room', type: 'supergroup' },
          date: 1,
          from: { first_name: 'Bot', id: 999, is_bot: true, username: 'mybot' },
          message_id: 20,
          text: 'bot message',
        },
        text: '/status@otherbot',
      },
      update_id: 25,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mentions).toEqual([]);
  });
});
