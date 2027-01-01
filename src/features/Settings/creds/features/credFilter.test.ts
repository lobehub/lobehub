import { describe, expect, it } from 'vitest';

import {
  countCredsByType,
  credItemSubtitle,
  filterCreds,
  groupCredsByType,
  isCredFilterActive,
  sortCredsByUpdatedDesc,
} from './credFilter';

const creds = [
  { description: 'Used by the coder agent', key: 'openai', name: 'OpenAI API Key', type: 'kv-env' },
  {
    description: undefined,
    key: 'github',
    name: 'GitHub (me)',
    oauthUsername: '@octocat',
    type: 'oauth',
  },
  {
    description: 'GCP service account',
    fileName: 'sa.json',
    key: 'gcp-sa',
    name: 'GCP',
    type: 'file',
  },
] as const;

describe('filterCreds', () => {
  it('returns every row without a filter', () => {
    expect(filterCreds([...creds], {})).toHaveLength(3);
    expect(filterCreds([...creds], { keyword: '  ', type: 'all' })).toHaveLength(3);
  });

  it('matches the keyword against visible row text (name, account, fileName, description), ignoring case', () => {
    expect(filterCreds([...creds], { keyword: 'OPENAI' }).map((c) => c.key)).toEqual(['openai']);
    expect(filterCreds([...creds], { keyword: 'coder' }).map((c) => c.key)).toEqual(['openai']);
    expect(filterCreds([...creds], { keyword: 'octocat' }).map((c) => c.key)).toEqual(['github']);
    expect(filterCreds([...creds], { keyword: 'sa.json' }).map((c) => c.key)).toEqual(['gcp-sa']);
  });

  it('does not match the hidden key', () => {
    expect(filterCreds([...creds], { keyword: 'gcp-sa' })).toEqual([]);
  });

  it('narrows by type and combines with the keyword', () => {
    expect(filterCreds([...creds], { type: 'oauth' }).map((c) => c.key)).toEqual(['github']);
    expect(filterCreds([...creds], { keyword: 'openai', type: 'file' })).toEqual([]);
  });
});

describe('isCredFilterActive', () => {
  it('is active only when a keyword or a specific type is set', () => {
    expect(isCredFilterActive({})).toBe(false);
    expect(isCredFilterActive({ keyword: ' ', type: 'all' })).toBe(false);
    expect(isCredFilterActive({ keyword: 'a' })).toBe(true);
    expect(isCredFilterActive({ type: 'file' })).toBe(true);
  });
});

describe('countCredsByType', () => {
  it('counts every type, including empty ones, after the keyword', () => {
    expect(countCredsByType([...creds])).toEqual({
      'all': 3,
      'file': 1,
      'kv-env': 1,
      'kv-header': 0,
      'oauth': 1,
    });
    expect(countCredsByType([...creds], 'gcp')).toEqual({
      'all': 1,
      'file': 1,
      'kv-env': 0,
      'kv-header': 0,
      'oauth': 0,
    });
  });
});

describe('credItemSubtitle', () => {
  it('joins account, file name and description without repeating the type', () => {
    expect(credItemSubtitle({ description: 'Used by coder' })).toBe('Used by coder');
    expect(credItemSubtitle({ description: undefined })).toBe('');
    expect(credItemSubtitle({ description: 'Repo access', oauthUsername: '@octocat' })).toBe(
      '@octocat · Repo access',
    );
    expect(credItemSubtitle({ description: 'Service account', fileName: 'sa.json' })).toBe(
      'sa.json · Service account',
    );
  });
});

describe('groupCredsByType', () => {
  it('returns non-empty groups in filter-bar order', () => {
    expect(groupCredsByType([...creds]).map((g) => [g.type, g.items.length])).toEqual([
      ['kv-env', 1],
      ['oauth', 1],
      ['file', 1],
    ]);
  });

  it('returns a single group when all rows share a type', () => {
    const envOnly = [
      { key: 'a', name: 'A', type: 'kv-env' as const },
      { key: 'b', name: 'B', type: 'kv-env' as const },
    ];
    expect(groupCredsByType(envOnly)).toHaveLength(1);
    expect(groupCredsByType(envOnly)[0].items).toHaveLength(2);
  });
});

describe('sortCredsByUpdatedDesc', () => {
  it('orders by updatedAt descending, falling back to createdAt and breaking ties by id descending', () => {
    const input = [
      { createdAt: '2026-01-01T00:00:00.000Z', id: 1, updatedAt: '2026-01-01T00:00:00.000Z' },
      { createdAt: '2026-01-01T00:00:00.000Z', id: 2, updatedAt: '2026-01-03T00:00:00.000Z' },
      { createdAt: '2026-01-02T00:00:00.000Z', id: 5, updatedAt: '' },
      { createdAt: '2026-01-02T00:00:00.000Z', id: 3, updatedAt: '2026-01-02T00:00:00.000Z' },
    ];

    expect(sortCredsByUpdatedDesc(input).map((c) => c.id)).toEqual([2, 5, 3, 1]);
    // Does not mutate input
    expect(input.map((c) => c.id)).toEqual([1, 2, 5, 3]);
  });
});
