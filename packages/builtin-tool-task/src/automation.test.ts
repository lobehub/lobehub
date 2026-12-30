import { describe, expect, it } from 'vitest';

import { buildScheduleConfigPatch, formatTaskRunSkipped } from './automation';

describe('buildScheduleConfigPatch', () => {
  it('returns undefined and records nothing when neither key is set', () => {
    const changes: string[] = [];
    expect(buildScheduleConfigPatch({}, changes)).toBeUndefined();
    expect(changes).toEqual([]);
  });

  it('writes both schedule keys in one patch', () => {
    const changes: string[] = [];
    expect(buildScheduleConfigPatch({ maxExecutions: 3, notifyOnSuccess: false }, changes)).toEqual(
      { maxExecutions: 3, notifyOnSuccess: false },
    );
    expect(changes).toEqual([
      'max executions → 3',
      'success notifications off (failed runs still notify)',
    ]);
  });

  it('keeps a null cap (unlimited) and turning notifications back on', () => {
    const changes: string[] = [];
    expect(
      buildScheduleConfigPatch({ maxExecutions: null, notifyOnSuccess: true }, changes),
    ).toEqual({ maxExecutions: null, notifyOnSuccess: true });
    expect(changes).toEqual(['max executions cleared (unlimited)', 'success notifications on']);
  });
});

describe('formatTaskRunSkipped', () => {
  it('tells the agent the schedule keeps running', () => {
    const text = formatTaskRunSkipped('T-7');
    expect(text).toContain('T-7');
    expect(text).toContain('skipped');
    expect(text).toContain('The schedule keeps running');
  });
});
