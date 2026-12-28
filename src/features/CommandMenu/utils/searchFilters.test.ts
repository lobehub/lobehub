import { describe, expect, it } from 'vitest';

import {
  cycleTypeFilter,
  hasActiveCommandQuery,
  resolveTimeRange,
  resolveTypeFilterForScope,
  scoreCommandItem,
  selectCommandSearchView,
} from './searchFilters';

describe('cycleTypeFilter', () => {
  it('cycles global primary types forward and backward', () => {
    expect(cycleTypeFilter(undefined, false, 1)).toBe('message');
    expect(cycleTypeFilter('message', false, 1)).toBe('topic');
    expect(cycleTypeFilter('task', false, 1)).toBeUndefined();
    expect(cycleTypeFilter(undefined, false, -1)).toBe('task');
  });

  it('uses agent-scoped primary types when inside an agent', () => {
    expect(cycleTypeFilter(undefined, true, 1)).toBe('topic');
    expect(cycleTypeFilter('topic', true, 1)).toBe('task');
    expect(cycleTypeFilter('task', true, 1)).toBe('goal');
    expect(cycleTypeFilter('goal', true, 1)).toBeUndefined();
  });

  it('jumps back to the boundary when starting from a secondary filter', () => {
    expect(cycleTypeFilter('memory', false, 1)).toBeUndefined();
    expect(cycleTypeFilter('memory', false, -1)).toBe('task');
  });
});

describe('resolveTypeFilterForScope', () => {
  it('resets global-only types when switching into an agent scope', () => {
    expect(resolveTypeFilterForScope('file', true)).toBeUndefined();
    expect(resolveTypeFilterForScope('page', true)).toBeUndefined();
    expect(resolveTypeFilterForScope('memory', true)).toBeUndefined();
  });

  it('maps message to topic when switching into an agent scope', () => {
    expect(resolveTypeFilterForScope('message', true)).toBe('topic');
  });

  it('keeps agent-compatible types and global scope filters intact', () => {
    expect(resolveTypeFilterForScope('topic', true)).toBe('topic');
    expect(resolveTypeFilterForScope('task', true)).toBe('task');
    expect(resolveTypeFilterForScope('goal', true)).toBe('goal');
    expect(resolveTypeFilterForScope(undefined, true)).toBeUndefined();
    expect(resolveTypeFilterForScope('file', false)).toBe('file');
    expect(resolveTypeFilterForScope('message', false)).toBe('message');
  });
});

describe('resolveTimeRange', () => {
  const now = new Date('2026-12-24T15:30:00.000Z');

  it('returns undefined for all time', () => {
    expect(resolveTimeRange('all', now)).toBeUndefined();
  });

  it('resolves today from local midnight', () => {
    const expected = new Date(now);
    expected.setHours(0, 0, 0, 0);
    expect(resolveTimeRange('today', now)).toEqual({ field: 'updatedAt', start: expected });
  });

  it('resolves rolling day windows', () => {
    expect(resolveTimeRange('7d', now)?.start?.getTime()).toBe(
      now.getTime() - 7 * 24 * 60 * 60 * 1000,
    );
    expect(resolveTimeRange('30d', now)?.start?.getTime()).toBe(
      now.getTime() - 30 * 24 * 60 * 60 * 1000,
    );
    expect(resolveTimeRange('90d', now)?.start?.getTime()).toBe(
      now.getTime() - 90 * 24 * 60 * 60 * 1000,
    );
  });
});

describe('selectCommandSearchView', () => {
  it('stays idle when search is empty', () => {
    expect(
      selectCommandSearchView({
        data: { key: 'old', results: ['a'] },
        error: new Error('boom'),
        hasSearch: false,
        requestKey: 'new',
      }),
    ).toEqual({
      hasCurrentResponse: false,
      isInitialLoading: false,
      isRefreshing: false,
      results: [],
      searchError: undefined,
    });
  });

  it('keeps previous results while refreshing a new query', () => {
    expect(
      selectCommandSearchView({
        data: { key: 'old', results: ['hit-1'] },
        error: undefined,
        hasSearch: true,
        requestKey: 'new',
      }),
    ).toEqual({
      hasCurrentResponse: false,
      isInitialLoading: false,
      isRefreshing: true,
      results: ['hit-1'],
      searchError: undefined,
    });
  });

  it('shows initial loading when no previous results exist', () => {
    expect(
      selectCommandSearchView({
        data: undefined,
        error: undefined,
        hasSearch: true,
        requestKey: 'first',
      }),
    ).toEqual({
      hasCurrentResponse: false,
      isInitialLoading: true,
      isRefreshing: false,
      results: [],
      searchError: undefined,
    });
  });

  it('drops stale results when the current query errors', () => {
    const err = new Error('search failed');
    expect(
      selectCommandSearchView({
        data: { key: 'old', results: ['hit-1'] },
        error: err,
        hasSearch: true,
        requestKey: 'new',
      }),
    ).toEqual({
      hasCurrentResponse: false,
      isInitialLoading: false,
      isRefreshing: false,
      results: [],
      searchError: err,
    });
  });
});

describe('hasActiveCommandQuery', () => {
  it('ignores whitespace and bare > command prefix while recognizing real queries', () => {
    expect(hasActiveCommandQuery('')).toBe(false);
    expect(hasActiveCommandQuery('   ')).toBe(false);
    expect(hasActiveCommandQuery('>')).toBe(false);
    expect(hasActiveCommandQuery('>   ')).toBe(false);
    expect(hasActiveCommandQuery('> 账号')).toBe(true);
    expect(hasActiveCommandQuery('>account')).toBe(true);
    expect(hasActiveCommandQuery('hello')).toBe(true);
  });
});

describe('scoreCommandItem', () => {
  const exactFilter = (value: string, search: string) => {
    if (value === search) return 1;
    if (value.startsWith(search)) return 0.85;
    if (value.includes(search)) return 0.5;
    return 0;
  };

  it('keeps server search results ranked above strong built-in commands', () => {
    const resultScore = scoreCommandItem(
      'search-result message 1',
      'settings',
      undefined,
      exactFilter,
      { isCommandPrefix: false },
    );
    const strongCmdScore = scoreCommandItem('settings', 'settings', undefined, exactFilter, {
      isCommandPrefix: false,
    });
    const weakCmdScore = scoreCommandItem('my settings panel', 'settings', undefined, exactFilter, {
      isCommandPrefix: false,
    });

    expect(resultScore).toBeGreaterThan(strongCmdScore);
    expect(strongCmdScore).toBeGreaterThan(0);
    expect(weakCmdScore).toBe(0);
  });

  it('suppresses search results and strips > in explicit command mode', () => {
    expect(
      scoreCommandItem('search-result message 1', '> theme', undefined, exactFilter, {
        isCommandPrefix: true,
      }),
    ).toBe(0);
    expect(
      scoreCommandItem('theme', '> theme', undefined, exactFilter, { isCommandPrefix: true }),
    ).toBe(1);
    expect(scoreCommandItem('theme', '>', undefined, exactFilter, { isCommandPrefix: true })).toBe(
      1,
    );
  });
});
