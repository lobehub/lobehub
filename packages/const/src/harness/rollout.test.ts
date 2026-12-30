import { describe, expect, it } from 'vitest';

import {
  type AgentHarnessSetting,
  isUndecidedTopic,
  NO_ROLLOUT,
  parseHarnessRollout,
  rolloutDraw,
  roundDrawName,
} from './index';

describe('rolloutDraw', () => {
  it('is the same for every version of the server, which may take the same request', () => {
    expect(
      ['', 'tpc_a', 'tpc_b', 'tpc_0123456789AB', 'tpc_zzzzzzzzzzzz'].map((id) =>
        Number(rolloutDraw(id).toFixed(6)),
      ),
    ).toEqual([66.892219, 54.173592, 88.187664, 71.535014, 18.249861]);
  });

  it('spreads draws evenly, also over half a percent', () => {
    const positions = Array.from({ length: 200_000 }, (_, index) => rolloutDraw(`tpc_${index}`));
    for (const share of [0.5, 10, 50]) {
      const selected = positions.filter((position) => position < share).length / positions.length;
      expect(Math.abs(selected * 100 - share)).toBeLessThan(share * 0.1);
    }
    expect(positions.every((position) => position >= 0 && position < 100)).toBe(true);
  });

  it('brings half of the topics after 7 rounds at 10 percent, and nine tenths after 22', () => {
    const topics = Array.from({ length: 20_000 }, (_, index) => `tpc_${index}`);
    const broughtAfter = (rounds: number) =>
      topics.filter((id) =>
        Array.from({ length: rounds }, (_, round) =>
          rolloutDraw(roundDrawName(id, `msg_${round}`)),
        ).some((draw) => draw < 10),
      ).length / topics.length;
    expect(broughtAfter(1)).toBeCloseTo(0.1, 1);
    expect(broughtAfter(7)).toBeCloseTo(1 - 0.9 ** 7, 1);
    expect(broughtAfter(22)).toBeCloseTo(1 - 0.9 ** 22, 1);
  });
});

describe('parseHarnessRollout', () => {
  it('takes numbers from 0 to 100, also with decimals', () => {
    expect(parseHarnessRollout({ existingTopicsPercent: 100, newTopicsPercent: 0.5 })).toEqual({
      'existing-topics': 100,
      'new-topics': 0.5,
    });
  });

  it.each([undefined, null, 'all', 5, [], {}])('brings nobody for %j', (value) => {
    expect(parseHarnessRollout(value)).toEqual(NO_ROLLOUT);
  });

  it.each([-1, 100.1, Number.NaN, '50', true, null])('takes %j for 0', (share) => {
    expect(parseHarnessRollout({ existingTopicsPercent: share, newTopicsPercent: share })).toEqual(
      NO_ROLLOUT,
    );
  });
});

describe('isUndecidedTopic', () => {
  const change = { at: '2026-12-29T05:00:00.000Z', by: 'user_1', source: 'user' as const };

  it('is one that nobody chose an engine for', () => {
    expect(isUndecidedTopic(undefined, {})).toBe(true);
    expect(isUndecidedTopic({}, { metadata: { harness: 'legacy' } })).toBe(true);
  });

  it.each<AgentHarnessSetting>([
    { newTopicHarness: 'legacy', newTopicHarnessChange: change },
    { newTopicHarness: 'go-v1' },
    { harnessForAllTopics: true, newTopicHarness: 'go-v1' },
  ])('is none of an agent with the setting %j', (setting) => {
    expect(isUndecidedTopic(setting, {})).toBe(false);
  });

  it('is none that was switched, is on the new engine or belongs to a group', () => {
    for (const to of ['go-v1', 'legacy'] as const)
      expect(isUndecidedTopic({}, { metadata: { harnessUpgrade: { ...change, to } } })).toBe(false);
    expect(isUndecidedTopic({}, { metadata: { harness: 'go-v1' } })).toBe(false);
    expect(isUndecidedTopic({}, { groupId: 'cg_1' })).toBe(false);
  });
});
