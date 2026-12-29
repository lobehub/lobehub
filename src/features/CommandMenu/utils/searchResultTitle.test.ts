import { describe, expect, it } from 'vitest';

import type {
  FtsSearchAgentResult,
  FtsSearchMessageResult,
  FtsSearchTopicResult,
} from '@/database/repositories/ftsSearch';

import { getSearchResultDisplayTitle } from './searchResultTitle';

const timestamp = new Date('2026-12-28T00:00:00.000Z');
const fallbacks = {
  defaultAgent: 'Just Chat',
  untitledTopic: 'Untitled topic',
};

const makeAgent = (title: string): FtsSearchAgentResult => ({
  avatar: null,
  backgroundColor: null,
  createdAt: timestamp,
  description: 'Silent helper',
  id: 'agent-1',
  relevance: 1,
  slug: null,
  tags: [],
  title,
  type: 'agent',
  updatedAt: timestamp,
});

const makeMessage = (topicTitle?: string | null): FtsSearchMessageResult => ({
  agentId: 'agent-1',
  content: 'hello',
  createdAt: timestamp,
  description: null,
  groupId: null,
  id: 'msg-1',
  model: null,
  relevance: 1,
  role: 'user',
  title: 'hello',
  topicId: 'topic-1',
  topicTitle,
  type: 'message',
  updatedAt: timestamp,
});

const makeTopic = (title: string): FtsSearchTopicResult => ({
  agent: null,
  agentId: 'agent-1',
  createdAt: timestamp,
  description: null,
  favorite: null,
  groupId: null,
  id: 'topic-1',
  relevance: 1,
  sessionId: null,
  title,
  type: 'topic',
  updatedAt: timestamp,
});

describe('getSearchResultDisplayTitle', () => {
  it('returns the resolved display title for named agents', () => {
    expect(getSearchResultDisplayTitle(makeAgent('Garden Planner'), fallbacks)).toBe(
      'Garden Planner',
    );
  });

  it('falls back to the default agent label when an agent has no name or role title', () => {
    expect(getSearchResultDisplayTitle(makeAgent(''), fallbacks)).toBe(fallbacks.defaultAgent);
  });

  it('returns topicTitle for messages and falls back to untitledTopic when empty', () => {
    expect(getSearchResultDisplayTitle(makeMessage('Sprint notes'), fallbacks)).toBe(
      'Sprint notes',
    );
    expect(getSearchResultDisplayTitle(makeMessage(''), fallbacks)).toBe(fallbacks.untitledTopic);
    expect(getSearchResultDisplayTitle(makeMessage(null), fallbacks)).toBe(fallbacks.untitledTopic);
  });

  it('returns title directly for other result types', () => {
    expect(getSearchResultDisplayTitle(makeTopic('Architecture review'), fallbacks)).toBe(
      'Architecture review',
    );
  });
});
