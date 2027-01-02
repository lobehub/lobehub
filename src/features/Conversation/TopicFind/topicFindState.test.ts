import { describe, expect, it } from 'vitest';

import { resolveTopicFindBarState } from './topicFindState';

const base = {
  activeIndex: 1,
  count: 5,
  failed: false,
  isSearching: false,
  settledKeyword: 'needle',
  value: 'needle',
};

describe('resolveTopicFindBarState', () => {
  it('stays idle and disables stepping while typing has not settled', () => {
    expect(resolveTopicFindBarState({ ...base, value: 'needles' })).toEqual({
      canStep: false,
      status: { kind: 'idle' },
    });
  });

  it('shows searching and disables stepping even when stale matches exist', () => {
    expect(resolveTopicFindBarState({ ...base, isSearching: true })).toEqual({
      canStep: false,
      status: { kind: 'searching' },
    });
  });

  it('shows error and disables stepping when the settled search fails', () => {
    expect(resolveTopicFindBarState({ ...base, count: 0, failed: true })).toEqual({
      canStep: false,
      status: { kind: 'error' },
    });
  });

  it('shows empty and disables stepping when the settled search has no matches', () => {
    expect(resolveTopicFindBarState({ ...base, activeIndex: -1, count: 0 })).toEqual({
      canStep: false,
      status: { kind: 'empty' },
    });
  });

  it('formats current/total when an active match is selected', () => {
    expect(resolveTopicFindBarState(base)).toEqual({
      canStep: true,
      status: { kind: 'matches', label: '2/5' },
    });
  });

  it('shows total count without 0/N when matches exist but none is active', () => {
    expect(resolveTopicFindBarState({ ...base, activeIndex: -1 })).toEqual({
      canStep: true,
      status: { kind: 'matches', label: '5' },
    });
  });
});
