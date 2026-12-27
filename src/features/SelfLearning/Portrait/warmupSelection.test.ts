import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TRIAL_COUNT,
  getInitialWarmupMode,
  getVisiblePresetCounts,
  LARGE_HISTORY_THRESHOLD,
  mergeHistoryTopicPages,
  resolveWarmupRequest,
  shouldUseTrialPrimaryAction,
  toggleSelectedTopicId,
} from './warmupSelection';

describe('warmupSelection', () => {
  it('switches the card primary CTA to trial mode only above the threshold', () => {
    expect(shouldUseTrialPrimaryAction(undefined)).toBe(false);
    expect(shouldUseTrialPrimaryAction(LARGE_HISTORY_THRESHOLD)).toBe(false);
    expect(shouldUseTrialPrimaryAction(LARGE_HISTORY_THRESHOLD + 1)).toBe(true);
    expect(shouldUseTrialPrimaryAction(1512)).toBe(true);
  });

  it('defaults large or unknown histories to recent 20 and small histories to all', () => {
    expect(getInitialWarmupMode(1512)).toEqual({ limit: DEFAULT_TRIAL_COUNT, type: 'recent' });
    expect(getInitialWarmupMode(undefined)).toEqual({ limit: DEFAULT_TRIAL_COUNT, type: 'recent' });
    expect(getInitialWarmupMode(12)).toEqual({ type: 'all' });
    expect(getInitialWarmupMode(LARGE_HISTORY_THRESHOLD)).toEqual({ type: 'all' });
  });

  it('hides preset buttons that are not strictly smaller than the total count', () => {
    expect(getVisiblePresetCounts(1512)).toEqual([10, 20, 50]);
    expect(getVisiblePresetCounts(50)).toEqual([10, 20]);
    expect(getVisiblePresetCounts(15)).toEqual([10]);
    expect(getVisiblePresetCounts(8)).toEqual([]);
    expect(getVisiblePresetCounts(undefined)).toEqual([10, 20, 50]);
  });

  it('builds the matching ingestHistory request for each selection mode', () => {
    expect(resolveWarmupRequest({ type: 'all' }, new Set())).toEqual({});
    expect(resolveWarmupRequest({ limit: 20, type: 'recent' }, new Set())).toEqual({ limit: 20 });
    expect(resolveWarmupRequest({ type: 'manual' }, new Set())).toBeNull();
    expect(resolveWarmupRequest({ type: 'manual' }, new Set(['t-1', 't-2']))).toEqual({
      topicIds: ['t-1', 't-2'],
    });
  });

  it('toggles manual topic selections and enforces the selection cap', () => {
    const added = toggleSelectedTopicId(new Set(), 't-1', 2);
    expect(added.capped).toBe(false);
    expect([...added.next]).toEqual(['t-1']);

    const second = toggleSelectedTopicId(added.next, 't-2', 2);
    expect(second.capped).toBe(false);
    expect([...second.next]).toEqual(['t-1', 't-2']);

    const capped = toggleSelectedTopicId(second.next, 't-3', 2);
    expect(capped.capped).toBe(true);
    expect([...capped.next]).toEqual(['t-1', 't-2']);

    const removed = toggleSelectedTopicId(capped.next, 't-1', 2);
    expect(removed.capped).toBe(false);
    expect([...removed.next]).toEqual(['t-2']);
  });

  it('preserves first-page cursor for empty search until extra pages are loaded and guards missing items', () => {
    const t1 = {
      lastActivityAt: new Date('2026-01-02T00:00:00Z'),
      messageCount: 3,
      reviewed: false,
      title: 'First',
      topicId: 't-1',
    };
    const t2 = {
      lastActivityAt: new Date('2026-01-01T00:00:00Z'),
      messageCount: 2,
      reviewed: true,
      title: 'Second',
      topicId: 't-2',
    };
    const cursor1 = { lastActivityAt: '2026-01-02T00:00:00.000Z', topicId: 't-1' };
    const cursor2 = { lastActivityAt: '2026-01-01T00:00:00.000Z', topicId: 't-2' };

    // Initial unfiltered load (query === '') must keep firstPage.nextCursor when extraPages is null.
    expect(mergeHistoryTopicPages({ items: [t1], nextCursor: cursor1 }, null, '')).toEqual({
      items: [t1],
      nextCursor: cursor1,
    });

    // Once extra pages load for the same query, append them and advance the cursor.
    expect(
      mergeHistoryTopicPages(
        { items: [t1], nextCursor: cursor1 },
        { items: [t2], nextCursor: cursor2, query: '' },
        '',
      ),
    ).toEqual({
      items: [t1, t2],
      nextCursor: cursor2,
    });

    // When the search query changes, ignore stale extraPages and fall back to the new first page.
    expect(
      mergeHistoryTopicPages(
        { items: [t1], nextCursor: cursor1 },
        { items: [t2], nextCursor: undefined, query: '' },
        'design',
      ),
    ).toEqual({
      items: [t1],
      nextCursor: cursor1,
    });

    // Guard against a server payload omitting `items`.
    expect(mergeHistoryTopicPages({}, null, '')).toEqual({
      items: [],
      nextCursor: undefined,
    });
  });
});
