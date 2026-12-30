import { describe, expect, it } from 'vitest';

import type {
  FtsSearchMessageResult,
  FtsSearchTopicResult,
} from '@/database/repositories/ftsSearch';

import { mergeTopicSearchResults } from './mergeTopicSearchResults';

const makeTopic = (
  overrides: Partial<FtsSearchTopicResult> & { id: string },
): FtsSearchTopicResult => ({
  agent: { avatar: null, backgroundColor: null, title: 'Search Bot' },
  agentId: 'agt_1',
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  description: null,
  favorite: false,
  groupId: null,
  relevance: 1,
  sessionId: null,
  title: 'Untitled',
  type: 'topic',
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  ...overrides,
});

const makeMessage = (
  overrides: Partial<FtsSearchMessageResult> & { id: string },
): FtsSearchMessageResult => ({
  agentId: 'agt_1',
  content: 'body hit',
  createdAt: new Date('2026-12-10T00:00:00.000Z'),
  description: 'Search Bot',
  groupId: null,
  model: null,
  relevance: 1,
  role: 'assistant',
  title: 'body hit',
  topicId: 'tpc_1',
  topicTitle: 'Topic 1',
  type: 'message',
  updatedAt: new Date('2026-12-10T00:00:00.000Z'),
  ...overrides,
});

describe('mergeTopicSearchResults', () => {
  it('synthesizes body-only topic rows, skips orphan messages, and falls back to untitledTopic', () => {
    const merged = mergeTopicSearchResults({
      messages: [
        makeMessage({ id: 'msg_orphan', topicId: null, topicTitle: null }),
        makeMessage({ id: 'msg_body', topicId: 'tpc_body', topicTitle: 'Deploy Runbook Review' }),
        makeMessage({ id: 'msg_untitled', topicId: 'tpc_untitled', topicTitle: null }),
      ],
      sortMode: 'relevance',
      topics: [makeTopic({ id: 'tpc_title', title: 'CVE OpenSSL Audit' })],
      untitledTopic: 'Untitled topic',
    });

    expect(merged.map((item) => ({ id: item.id, title: item.title }))).toEqual([
      { id: 'tpc_title', title: 'CVE OpenSSL Audit' },
      { id: 'tpc_body', title: 'Deploy Runbook Review' },
      { id: 'tpc_untitled', title: 'Untitled topic' },
    ]);
    expect(merged[0].matchedMessage).toBeUndefined();
    expect(merged[1].matchedMessage?.id).toBe('msg_body');
    expect(merged[2].agent).toBeNull();
  });

  it('deduplicates topics matched by title and multiple messages (newest in recent, first in relevance)', () => {
    const messages = [
      makeMessage({
        createdAt: new Date('2026-12-12T00:00:00.000Z'),
        id: 'msg_best',
        topicId: 'tpc_both',
        topicTitle: 'CVE OpenSSL Audit',
      }),
      makeMessage({
        createdAt: new Date('2026-12-20T00:00:00.000Z'),
        id: 'msg_second',
        topicId: 'tpc_both',
        topicTitle: 'CVE OpenSSL Audit',
      }),
    ];
    const topics = [
      makeTopic({
        id: 'tpc_both',
        title: 'CVE OpenSSL Audit',
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      }),
    ];

    const byRecent = mergeTopicSearchResults({
      messages,
      sortMode: 'recent',
      topics,
      untitledTopic: 'Untitled topic',
    });
    const byRelevance = mergeTopicSearchResults({
      messages,
      sortMode: 'relevance',
      topics,
      untitledTopic: 'Untitled topic',
    });

    expect(byRecent).toHaveLength(1);
    expect(byRecent[0].matchedMessage?.id).toBe('msg_second');
    expect(byRelevance).toHaveLength(1);
    expect(byRelevance[0].matchedMessage?.id).toBe('msg_best');
  });

  it('orders newer body-only topics first in recent mode and older title matches first in relevance mode', () => {
    const topics = [
      makeTopic({
        id: 'tpc_old_title',
        title: 'CVE OpenSSL Audit',
        updatedAt: new Date('2026-12-01T00:00:00.000Z'),
      }),
    ];
    const messages = [
      makeMessage({
        createdAt: new Date('2026-12-24T02:00:00.000Z'),
        id: 'msg_new_body',
        topicId: 'tpc_new_body',
        topicTitle: 'Deploy Runbook Review',
      }),
    ];

    const byRecent = mergeTopicSearchResults({
      messages,
      sortMode: 'recent',
      topics,
      untitledTopic: 'Untitled topic',
    });
    const byRelevance = mergeTopicSearchResults({
      messages,
      sortMode: 'relevance',
      topics,
      untitledTopic: 'Untitled topic',
    });

    expect(byRecent.map((item) => item.id)).toEqual(['tpc_new_body', 'tpc_old_title']);
    expect(byRelevance.map((item) => item.id)).toEqual(['tpc_old_title', 'tpc_new_body']);
  });

  it('inherits message.agent for body-only topics and backfills missing topic agent metadata', () => {
    const hydratedAgent = {
      avatar: '🦊',
      backgroundColor: '#ffe4b5',
      name: 'Sienna',
      title: 'LobeHub Concierge',
    };
    const merged = mergeTopicSearchResults({
      messages: [
        makeMessage({
          agent: hydratedAgent,
          id: 'msg_body_with_agent',
          topicId: 'tpc_body_with_agent',
          topicTitle: 'Body Topic',
        }),
        makeMessage({
          agent: hydratedAgent,
          id: 'msg_backfill_topic',
          topicId: 'tpc_agentless_topic',
          topicTitle: 'Agentless Topic',
        }),
      ],
      sortMode: 'relevance',
      topics: [makeTopic({ agent: null, id: 'tpc_agentless_topic', title: 'Agentless Topic' })],
      untitledTopic: 'Untitled topic',
    });

    expect(merged.find((item) => item.id === 'tpc_body_with_agent')?.agent).toEqual(hydratedAgent);
    expect(merged.find((item) => item.id === 'tpc_agentless_topic')?.agent).toEqual(hydratedAgent);
  });
});
