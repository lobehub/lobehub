import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TRIAL_COUNT,
  getInitialWarmupMode,
  getVisiblePresetCounts,
  LARGE_HISTORY_THRESHOLD,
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
});
