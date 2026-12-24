import { describe, expect, it } from 'vitest';

import { scoreTool, tokenizeQuery } from './search';

const tool = (api: string, description = '', identifier = 'github', title = 'GitHub') => ({
  api,
  description,
  identifier,
  title,
});

const rank = (query: string, tools: ReturnType<typeof tool>[]) => {
  const tokens = tokenizeQuery(query);
  return tools
    .map((t) => ({ score: scoreTool(t, query, tokens), t }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ t }) => t.api);
};

describe('tokenizeQuery', () => {
  it('splits camelCase, snake_case and punctuation into unique lowercase words', () => {
    expect(tokenizeQuery('listIssues create_pull-request issues')).toEqual([
      'list',
      'issues',
      'create',
      'pull',
      'request',
    ]);
  });
});

describe('scoreTool', () => {
  const tools = [
    tool('list_issues', 'List issues in a repository'),
    tool('create_pull_request', 'Open a pull request'),
    tool(
      'searchKnowledgeBase',
      'Search documents in a knowledge base',
      'lobe-kb',
      'Knowledge Base',
    ),
  ];

  it('ranks an API-name hit above a description-only hit', () => {
    expect(rank('pull request', tools)[0]).toBe('create_pull_request');
  });

  it('matches the category name', () => {
    expect(rank('knowledge', tools)).toEqual(['searchKnowledgeBase']);
  });

  it('matches an exact API name, with or without its identifier', () => {
    expect(rank('list_issues', tools)[0]).toBe('list_issues');
    expect(rank('github.list_issues', tools)[0]).toBe('list_issues');
  });

  it('matches a query written without spaces as a substring', () => {
    const zh = [tool('send', '在频道里发送消息', 'lobe-message', '消息')];
    expect(rank('发送消息', zh)).toEqual(['send']);
  });

  it('returns nothing for an unrelated query', () => {
    expect(rank('weather forecast', tools)).toEqual([]);
  });
});
