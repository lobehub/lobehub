import { describe, expect, it } from 'vitest';

import type { TopicPreviewTarget } from '../types';
import {
  computeMatchedPreviewScrollTop,
  getMergedTopicItemValue,
  lookupPreviewTarget,
  reconcilePreviewTarget,
  resolvePreviewSelectionValue,
} from './topicPreviewTarget';

const targetA: TopicPreviewTarget = {
  aroundMessageId: 'msg_1',
  highlightQuery: 'alpha',
  title: 'Alpha topic',
  topicId: 'tpc_a',
};

const targetB: TopicPreviewTarget = {
  highlightQuery: 'alpha',
  title: 'Beta topic',
  topicId: 'tpc_b',
};

describe('getMergedTopicItemValue', () => {
  it('formats and trims the cmdk item value', () => {
    expect(getMergedTopicItemValue({ id: 'tpc_1', title: 'Hello' })).toBe(
      'search-result topic tpc_1 Hello',
    );
    expect(getMergedTopicItemValue({ id: 'tpc_1', title: '' })).toBe('search-result topic tpc_1');
  });
});

describe('reconcilePreviewTarget', () => {
  it('picks firstTarget when nothing is currently selected', () => {
    const map = new Map([
      ['a', targetA],
      ['b', targetB],
    ]);
    expect(reconcilePreviewTarget(undefined, map, targetA)).toBe(targetA);
  });

  it('preserves the current object reference when topicId, aroundMessageId, query, and title are unchanged', () => {
    const clone: TopicPreviewTarget = { ...targetA };
    const map = new Map([['a', clone]]);
    expect(reconcilePreviewTarget(targetA, map, clone)).toBe(targetA);
  });

  it('updates the target when highlightQuery or title changes for the same topic entry', () => {
    const refined: TopicPreviewTarget = { ...targetA, highlightQuery: 'alpha beta' };
    const map = new Map([['a', refined]]);
    expect(reconcilePreviewTarget(targetA, map, refined)).toBe(refined);

    const renamed: TopicPreviewTarget = { ...targetA, title: 'Renamed topic' };
    const renamedMap = new Map([['a', renamed]]);
    expect(reconcilePreviewTarget(targetA, renamedMap, renamed)).toBe(renamed);
  });

  it('falls back to firstTarget when the current entry disappears', () => {
    const map = new Map([['b', targetB]]);
    expect(reconcilePreviewTarget(targetA, map, targetB)).toBe(targetB);
  });

  it('clears to undefined when the map is empty', () => {
    expect(reconcilePreviewTarget(targetA, new Map(), undefined)).toBeUndefined();
  });
});

describe('resolvePreviewSelectionValue', () => {
  const keyQ4 = getMergedTopicItemValue({ id: 'tpc_q4', title: '2026 Q4 Review' });
  const keyQ3 = getMergedTopicItemValue({ id: 'tpc_q3', title: 'Q3 Review' });
  const map = new Map([
    [keyQ4, targetA],
    [keyQ3, targetB],
  ]);

  it('selects firstKey when currentValue is empty or stale', () => {
    expect(resolvePreviewSelectionValue('', map, keyQ4)).toBe(keyQ4);
    expect(resolvePreviewSelectionValue('search-result topic stale', map, keyQ4)).toBe(keyQ4);
  });

  it('preserves the current selection when it exists in map', () => {
    expect(resolvePreviewSelectionValue(keyQ3, map, keyQ4)).toBe(keyQ3);
  });
});

describe('lookupPreviewTarget', () => {
  const keyQ4 = getMergedTopicItemValue({ id: 'tpc_q4', title: '2026 Q4 Review' });
  const keyQ3 = getMergedTopicItemValue({ id: 'tpc_q3', title: 'Q3 Review' });
  const map = new Map([
    [keyQ4, targetA],
    [keyQ3, targetB],
  ]);

  it('matches trimmed values with uppercase ASCII and falls back case-insensitively', () => {
    expect(lookupPreviewTarget(map, `  ${keyQ4}  `)).toBe(targetA);
    expect(lookupPreviewTarget(map, keyQ3.toLowerCase())).toBe(targetB);
    expect(lookupPreviewTarget(null, keyQ4)).toBeUndefined();
    expect(lookupPreviewTarget(map, 'missing')).toBeUndefined();
  });
});

describe('computeMatchedPreviewScrollTop', () => {
  it('centers short matched messages inside the preview container', () => {
    expect(
      computeMatchedPreviewScrollTop({
        containerClientHeight: 400,
        containerScrollTop: 100,
        containerTop: 200,
        matchedHeight: 100,
        matchedTop: 550,
      }),
    ).toBe(300);
  });

  it('top-aligns oversized matched messages with an 8px offset', () => {
    expect(
      computeMatchedPreviewScrollTop({
        containerClientHeight: 400,
        containerScrollTop: 50,
        containerTop: 200,
        matchedHeight: 620,
        matchedTop: 500,
      }),
    ).toBe(342);
  });

  it('clamps negative scroll positions to 0', () => {
    expect(
      computeMatchedPreviewScrollTop({
        containerClientHeight: 400,
        containerScrollTop: 0,
        containerTop: 200,
        matchedHeight: 80,
        matchedTop: 210,
      }),
    ).toBe(0);
  });
});
