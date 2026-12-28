import { describe, expect, it } from 'vitest';

import type { TopicPreviewTarget } from '../types';
import {
  computeMatchedPreviewScrollTop,
  getLocalGenerationTopicItemValue,
  getMergedTopicItemValue,
  lookupPreviewTarget,
  reconcilePreviewSelection,
  resolveMatchedPreviewFocusElement,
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

describe('getLocalGenerationTopicItemValue', () => {
  it('formats and trims image and video local topic item values', () => {
    expect(getLocalGenerationTopicItemValue('image', { id: 'img_1', title: 'Poster' })).toBe(
      'local-image-topic img_1 Poster',
    );
    expect(getLocalGenerationTopicItemValue('video', { id: 'vid_1', title: '' })).toBe(
      'local-video-topic vid_1',
    );
    expect(getLocalGenerationTopicItemValue('video', { id: 'vid_2', title: 'Draft   ' })).toBe(
      'local-video-topic vid_2 Draft',
    );
  });
});

describe('reconcilePreviewSelection', () => {
  const map = new Map([
    ['a', targetA],
    ['b', targetB],
  ]);

  it('picks firstKey and firstTarget when initial selection is empty', () => {
    expect(
      reconcilePreviewSelection({ previewTarget: undefined, value: '' }, map, 'a', targetA),
    ).toEqual({
      previewTarget: targetA,
      value: 'a',
    });
  });

  it('preserves the state reference when value and preview target fields are unchanged', () => {
    const clone: TopicPreviewTarget = { ...targetA };
    const current = { previewTarget: targetA, value: 'a' };
    expect(reconcilePreviewSelection(current, new Map([['a', clone]]), 'a', clone)).toBe(current);
  });

  it('keeps value and previewTarget locked together after query refinement resets to the first result', () => {
    const refinedA: TopicPreviewTarget = { ...targetA, highlightQuery: 'revi' };
    const refinedB: TopicPreviewTarget = { ...targetB, highlightQuery: 'revi' };
    const refinedMap = new Map([
      ['a', refinedA],
      ['b', refinedB],
    ]);
    expect(
      reconcilePreviewSelection({ previewTarget: targetB, value: 'a' }, refinedMap, 'a', refinedA),
    ).toEqual({
      previewTarget: refinedA,
      value: 'a',
    });
  });

  it('falls back both value and previewTarget atomically when the selected item disappears', () => {
    const nextMap = new Map([['b', targetB]]);
    expect(
      reconcilePreviewSelection({ previewTarget: targetA, value: 'a' }, nextMap, 'b', targetB),
    ).toEqual({
      previewTarget: targetB,
      value: 'b',
    });
  });

  it('clears previewTarget to undefined when the map is empty', () => {
    expect(
      reconcilePreviewSelection(
        { previewTarget: targetA, value: 'a' },
        new Map(),
        undefined,
        undefined,
      ),
    ).toEqual({
      previewTarget: undefined,
      value: 'a',
    });
  });

  it('keeps selection on a topic-less message entry with undefined previewTarget', () => {
    const withTopiclessFirst = new Map<string, TopicPreviewTarget | undefined>([
      ['msg_no_topic', undefined],
      ['a', targetA],
    ]);
    expect(
      reconcilePreviewSelection(
        { previewTarget: targetA, value: '' },
        withTopiclessFirst,
        'msg_no_topic',
        undefined,
      ),
    ).toEqual({
      previewTarget: undefined,
      value: 'msg_no_topic',
    });

    const withTopiclessSecond = new Map<string, TopicPreviewTarget | undefined>([
      ['a', targetA],
      ['msg_no_topic', undefined],
    ]);
    expect(
      reconcilePreviewSelection(
        { previewTarget: targetA, value: 'msg_no_topic' },
        withTopiclessSecond,
        'a',
        targetA,
      ),
    ).toEqual({
      previewTarget: undefined,
      value: 'msg_no_topic',
    });
  });

  it('preserves local generation-topic selection when server conversation results arrive', () => {
    const localImageKey = getLocalGenerationTopicItemValue('image', {
      id: 'img_1',
      title: 'Poster Draft',
    });
    const localVideoKey = getLocalGenerationTopicItemValue('video', {
      id: 'vid_1',
      title: 'Launch Clip',
    });
    const withServerTopics = new Map<string, TopicPreviewTarget | undefined>([
      [localImageKey, undefined],
      [localVideoKey, undefined],
      ['a', targetA],
    ]);

    expect(
      reconcilePreviewSelection(
        { previewTarget: undefined, value: localImageKey },
        withServerTopics,
        localImageKey,
        undefined,
      ),
    ).toEqual({
      previewTarget: undefined,
      value: localImageKey,
    });

    expect(
      reconcilePreviewSelection(
        { previewTarget: targetA, value: localVideoKey.toLowerCase() },
        withServerTopics,
        localImageKey,
        undefined,
      ),
    ).toEqual({
      previewTarget: undefined,
      value: localVideoKey.toLowerCase(),
    });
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

  it('returns undefined for an explicit undefined entry without falling through', () => {
    const mixed = new Map<string, TopicPreviewTarget | undefined>([
      ['search-result message m1', undefined],
      ['SEARCH-RESULT MESSAGE M1', targetA],
    ]);
    expect(lookupPreviewTarget(mixed, '  search-result message m1  ')).toBeUndefined();
    expect(lookupPreviewTarget(mixed, 'SEARCH-RESULT MESSAGE M1')).toBe(targetA);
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

describe('resolveMatchedPreviewFocusElement', () => {
  it('prefers the first highlighted mark inside a long matched message', () => {
    const container = document.createElement('div');
    const card = document.createElement('div');
    card.setAttribute('data-preview-matched', 'true');
    const mark = document.createElement('mark');
    mark.textContent = 'homebrew';
    card.append(document.createTextNode('a'.repeat(500)), mark);
    container.append(card);

    expect(resolveMatchedPreviewFocusElement(container)).toBe(mark);
  });

  it('falls back to the matched message card when no mark exists and returns null without a match', () => {
    const container = document.createElement('div');
    expect(resolveMatchedPreviewFocusElement(container)).toBeNull();

    const card = document.createElement('div');
    card.setAttribute('data-preview-matched', 'true');
    card.textContent = 'No highlight here';
    container.append(card);

    expect(resolveMatchedPreviewFocusElement(container)).toBe(card);
  });
});
