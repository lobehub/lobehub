import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  findKeywordRanges,
  paintTopicSearchHighlights,
  TOPIC_SEARCH_HIGHLIGHT,
} from './conversationHighlights';

const render = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  return root;
};

describe('findKeywordRanges', () => {
  it('finds every case-insensitive occurrence across text nodes', () => {
    const root = render('<p>Deploy now</p><p>then <b>deploy</b> again</p>');

    expect(findKeywordRanges(root, 'deploy').map((range) => range.toString())).toEqual([
      'Deploy',
      'deploy',
    ]);
  });

  it('skips editable and form text', () => {
    const root = render(
      '<textarea>deploy</textarea><div contenteditable="true">deploy</div><span>deploy</span>',
    );

    expect(findKeywordRanges(root, 'deploy')).toHaveLength(1);
  });

  it('finds nothing for a blank keyword', () => {
    expect(findKeywordRanges(render('<p>deploy</p>'), '  ')).toEqual([]);
  });
});

describe('paintTopicSearchHighlights', () => {
  const highlightsMap = new Map<string, { priority?: number; ranges: Range[] }>();

  beforeEach(() => {
    highlightsMap.clear();
    class FakeHighlight {
      priority = 0;
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', {
      highlights: {
        delete: (name: string) => highlightsMap.delete(name),
        get: (name: string) => highlightsMap.get(name),
        set: (name: string, value: { priority?: number; ranges: Range[] }) =>
          highlightsMap.set(name, value),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers flash highlight at higher priority than active and all, and clears when empty', () => {
    const root = render('<p>alpha beta</p>');
    const range = findKeywordRanges(root, 'alpha')[0];

    paintTopicSearchHighlights([range], [range], [range]);
    expect(highlightsMap.get(TOPIC_SEARCH_HIGHLIGHT.all)?.priority).toBe(1);
    expect(highlightsMap.get(TOPIC_SEARCH_HIGHLIGHT.active)?.priority).toBe(2);
    expect(highlightsMap.get(TOPIC_SEARCH_HIGHLIGHT.flash)?.priority).toBe(3);

    paintTopicSearchHighlights([range], [range]);
    expect(highlightsMap.has(TOPIC_SEARCH_HIGHLIGHT.flash)).toBe(false);
  });
});
