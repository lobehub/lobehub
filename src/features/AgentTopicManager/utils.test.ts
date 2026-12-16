import type { ChannelRunTopic, ShareVisitorConversation } from '@lobechat/types';

import type { ChatTopic } from '@/types/topic';

import {
  areAllTopicsArchived,
  buildBotChannelOptions,
  channelRunTopicTitle,
  getBotPlatformName,
  getProjectFilterLabel,
  getProjectInfo,
  getProjectLabel,
  groupChannelRunTopicsByTime,
  matchesBotChannel,
  matchesChannelRunTopicSearch,
  matchesChannelRunTopicStatus,
  matchesGroup,
  matchesShareVisitorSearch,
  matchesShareVisitorStatus,
  matchesTrigger,
  sortChannelRunTopicsBy,
  sortShareVisitorsBy,
} from './utils';

const createRunTopic = (overrides: Partial<ChannelRunTopic> = {}): ChannelRunTopic => ({
  channel: { id: 'chn_1', projectId: null, title: 'Pricing' },
  createdAt: new Date('2026-01-01T00:00:00Z'),
  id: 'tpc_1',
  preview: 'Fill in the fees',
  requester: { avatar: null, id: 'usr_mia', name: 'mia', type: 'user' },
  thread: null,
  title: 'Run',
  totalCost: 0,
  totalTokens: 0,
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...overrides,
});

const createTopic = (
  metadata: ChatTopic['metadata'],
  overrides: Partial<ChatTopic> = {},
): ChatTopic => ({
  createdAt: 1,
  id: 'topic-1',
  metadata,
  title: 'Topic',
  updatedAt: 1,
  ...overrides,
});

describe('AgentTopicManager utils', () => {
  it('offers unarchive only when every selected topic is archived', () => {
    const topics = [
      createTopic(undefined, { id: 'a', status: 'completed' }),
      createTopic(undefined, { id: 'b', status: 'archived' }),
      createTopic(undefined, { id: 'c', status: 'active' }),
    ];

    expect(areAllTopicsArchived(topics, ['a', 'b'])).toBe(true);
    expect(areAllTopicsArchived(topics, ['a', 'c'])).toBe(false);
    expect(areAllTopicsArchived(topics, ['missing'])).toBe(false);
    expect(areAllTopicsArchived(topics, [])).toBe(false);
  });

  it('keeps channel search results hidden after clearing the trigger filter', () => {
    expect(matchesTrigger(createTopic({}, { trigger: 'channel' }), [])).toBe(false);
    expect(matchesTrigger(createTopic({}, { trigger: 'channel' }), ['chat'])).toBe(false);
    expect(matchesTrigger(createTopic({}, { trigger: 'task' }), [])).toBe(true);
    expect(matchesTrigger(createTopic({}), [])).toBe(true);
  });

  it('matches project filters by source path while displaying active worktree context', () => {
    const topic = createTopic({
      workingDirectory: '/repo-fix',
      workingDirectoryConfig: {
        git: { activeWorktree: '/repo-fix', branch: 'fix', isWorktree: true },
        path: '/repo',
        repoType: 'git',
      },
    });

    expect(matchesGroup(topic, ['/repo'])).toBe(true);
    expect(matchesGroup(topic, ['/repo-fix'])).toBe(false);
    expect(getProjectFilterLabel(topic)).toBe('repo');
    expect(getProjectLabel(topic)).toBe('repo/repo-fix · fix');
    expect(getProjectInfo(topic)).toEqual({ branch: 'fix', path: 'repo/repo-fix' });
  });

  it('matches bot channel filters by metadata.bot.platform', () => {
    const topic = createTopic(
      {
        bot: {
          applicationId: 'app-1',
          isOwner: true,
          platform: 'discord',
          platformThreadId: 'discord:guild:channel:thread',
          senderExternalUserId: 'user-1',
        },
      },
      { trigger: 'bot' },
    );

    expect(matchesBotChannel(topic, [])).toBe(true);
    expect(matchesBotChannel(topic, ['discord'])).toBe(true);
    expect(matchesBotChannel(topic, ['telegram'])).toBe(false);
    expect(matchesTrigger(topic, ['bot'])).toBe(true);
  });

  it('never matches a bot channel filter when the topic has no bot metadata', () => {
    const topic = createTopic({});
    expect(matchesBotChannel(topic, ['discord'])).toBe(false);
  });

  it('builds flattened platform options from topics, deduped and labeled', () => {
    const discordA = createTopic({
      bot: {
        applicationId: 'app-1',
        isOwner: true,
        platform: 'discord',
        platformThreadId: 'discord:guild:channel-a',
        senderExternalUserId: 'user-1',
      },
    });
    const discordB = createTopic({
      bot: {
        applicationId: 'app-1',
        isOwner: false,
        platform: 'discord',
        platformThreadId: 'discord:guild:channel-b',
        senderExternalUserId: 'user-2',
      },
    });
    const telegram = createTopic({
      bot: {
        applicationId: 'tg-app',
        isOwner: true,
        platform: 'telegram',
        platformThreadId: 'telegram:chat-456',
        senderExternalUserId: 'user-3',
      },
    });
    const plainTopic = createTopic({});

    const options = buildBotChannelOptions([plainTopic, discordA, discordB, telegram]);

    // Flattened to the platform level only — two discord topics collapse to one entry.
    expect(options).toEqual([
      { key: 'discord', label: 'Discord' },
      { key: 'telegram', label: 'Telegram' },
    ]);
  });

  it('exposes human-readable platform names', () => {
    expect(getBotPlatformName('discord')).toBe('Discord');
    expect(getBotPlatformName('feishu')).toBe('Feishu');
    expect(getBotPlatformName('dingtalk')).toBe('DingTalk');
    expect(getBotPlatformName('unknown-platform')).toBe('unknown-platform');
  });

  it('finds Channel run topics by title, request, Channel, Thread or requester', () => {
    const topic = createRunTopic({
      thread: { id: 'thd_1', title: 'Image fees' },
      title: null,
    });

    expect(channelRunTopicTitle(topic)).toBe('Fill in the fees');
    expect(matchesChannelRunTopicSearch(topic, ' FEES ')).toBe(true);
    expect(matchesChannelRunTopicSearch(topic, 'pricing')).toBe(true);
    expect(matchesChannelRunTopicSearch(topic, 'image')).toBe(true);
    expect(matchesChannelRunTopicSearch(topic, 'mia')).toBe(true);
    expect(matchesChannelRunTopicSearch(topic, 'launch')).toBe(false);
    expect(matchesChannelRunTopicStatus('active')).toBe(true);
    expect(matchesChannelRunTopicStatus('completed')).toBe(false);
  });

  it('sorts Channel run topics and buckets them by latest activity', () => {
    vi.useFakeTimers({ now: new Date('2026-03-10T12:00:00Z') });
    const today = createRunTopic({
      id: 'today',
      title: 'B',
      updatedAt: new Date('2026-03-10T09:00:00Z'),
    });
    const older = createRunTopic({
      id: 'older',
      title: 'A',
      updatedAt: new Date('2025-12-01T09:00:00Z'),
    });

    const sorted = sortChannelRunTopicsBy([older, today], 'updatedAt');
    expect(sorted.map(({ id }) => id)).toEqual(['today', 'older']);
    expect(sortChannelRunTopicsBy(sorted, 'title').map(({ id }) => id)).toEqual(['older', 'today']);
    expect(
      groupChannelRunTopicsByTime(sorted).map(({ children, id }) => [
        id,
        children.map((t) => t.id),
      ]),
    ).toEqual([
      ['today', ['today']],
      ['2025', ['older']],
    ]);
    vi.useRealTimers();
  });

  it('counts share visitors as active, finds them by name or message, and sorts them', () => {
    const visit = (id: string, name: string | null, content: string, updatedAt: string) =>
      ({
        createdAt: new Date('2026-01-01T00:00:00Z'),
        id,
        lastMessage: { content },
        totalCost: 0,
        totalTokens: 0,
        updatedAt: new Date(updatedAt),
        visitor: { avatar: null, id: `u_${id}`, name },
      }) as ShareVisitorConversation;
    const ada = visit('a', 'Ada', 'Plan my trip', '2026-01-02T00:00:00Z');
    const bob = visit('b', null, 'Write a poem', '2026-01-03T00:00:00Z');

    expect(['all', 'active'].every((s) => matchesShareVisitorStatus(s as never))).toBe(true);
    expect(
      ['running', 'completed', 'archived'].some((s) => matchesShareVisitorStatus(s as never)),
    ).toBe(false);
    expect(matchesShareVisitorSearch(ada, ' ada ')).toBe(true);
    expect(matchesShareVisitorSearch(bob, 'poem')).toBe(true);
    expect(matchesShareVisitorSearch(bob, 'ada')).toBe(false);
    expect(sortShareVisitorsBy([ada, bob], 'updatedAt').map((c) => c.id)).toEqual(['b', 'a']);
    expect(sortShareVisitorsBy([bob, ada], 'title').map((c) => c.id)).toEqual(['b', 'a']);
  });
});
