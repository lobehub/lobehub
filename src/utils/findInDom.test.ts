import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  findFoldedMatches,
  findKeywordRanges,
  isElementInertOrObscured,
  requestReveal,
  REVEAL_IN_PAGE_EVENT,
  scrollRangeIntoView,
} from './findInDom';

afterEach(() => {
  document.body.innerHTML = '';
});

const render = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  return root;
};

describe('findKeywordRanges', () => {
  it('skips editable text unless asked to include it', () => {
    const root = render(
      '<textarea>deploy</textarea><div contenteditable="true"><p>Deploy here</p></div><span>deploy</span>',
    );

    expect(findKeywordRanges(root, 'deploy')).toHaveLength(1);
    expect(
      findKeywordRanges(root, 'deploy', { includeEditable: true }).map((range) => range.toString()),
    ).toEqual(['Deploy', 'deploy']);
  });

  it('keeps form fields out even when editable text is included', () => {
    const root = render('<input value="deploy" /><textarea>deploy</textarea>');

    expect(findKeywordRanges(root, 'deploy', { includeEditable: true })).toEqual([]);
  });

  it('matches CJK text and repeated occurrences in one node', () => {
    const root = render('<p>资源库 Drive 页的资源库</p>');

    expect(findKeywordRanges(root, '资源库')).toHaveLength(2);
  });

  it('matches phrases spanning inline formatting elements inside a block', () => {
    const root = render('<p>隐藏 <code>embeddingVectors</code> <strong>卡片</strong>展示</p>');

    const matches = findKeywordRanges(root, '隐藏 embeddingVectors 卡片');
    expect(matches.map((range) => range.toString())).toEqual(['隐藏 embeddingVectors 卡片']);
  });

  it('flushes runs at block, table cell, and br boundaries', () => {
    const root = render(
      '<p>foo</p><p>bar</p><table><tr><td>alpha</td><td>beta</td></tr></table><div>up<br>down</div>',
    );

    expect(findKeywordRanges(root, 'foobar')).toEqual([]);
    expect(findKeywordRanges(root, 'alphabeta')).toEqual([]);
    expect(findKeywordRanges(root, 'updown')).toEqual([]);
  });

  it('skips hidden and display:none subtrees to avoid counting hidden editors', () => {
    const root = render(
      '<div style="display: none"><p>target</p></div><div hidden><p>target</p></div><p>target</p>',
    );

    expect(findKeywordRanges(root, 'target')).toHaveLength(1);
  });

  it('does not concatenate adjacent button or summary controls', () => {
    const root = render(
      '<button>Copy</button><button>Link</button><summary>More</summary><span>Info</span>',
    );

    expect(findKeywordRanges(root, 'CopyLink')).toEqual([]);
    expect(findKeywordRanges(root, 'MoreInfo')).toEqual([]);
    expect(findKeywordRanges(root, 'Copy')).toHaveLength(1);
  });

  it('ignores Lexical U+FEFF sentinels inside and around inline code', () => {
    const root = render('<p>配置 <code>\uFEFFAPI_KEY\uFEFF</code> 参数</p>');
    const ranges = findKeywordRanges(root, '配置 API_KEY 参数');

    expect(ranges).toHaveLength(1);
    expect(ranges[0].toString()).toBe('配置 \uFEFFAPI_KEY\uFEFF 参数');

    const codeOnly = findKeywordRanges(root, 'API_KEY');
    expect(codeOnly).toHaveLength(1);
    expect(codeOnly[0].toString()).toBe('API_KEY');

    const singleNode = render('<p>前\uFEFF中\uFEFF后</p>');
    expect(findKeywordRanges(singleNode, '前中后')).toHaveLength(1);
    const middle = findKeywordRanges(singleNode, '中');
    expect(middle).toHaveLength(1);
    expect(middle[0].toString()).toBe('中');
  });
});

describe('isElementInertOrObscured', () => {
  it('detects inert, data-base-ui-inert, and aria-hidden ancestors', () => {
    const inertHost = render('<div inert><span id="a"></span></div>');
    expect(isElementInertOrObscured(inertHost.querySelector('#a'))).toBe(true);

    const baseUiHost = render('<div data-base-ui-inert><span id="b"></span></div>');
    expect(isElementInertOrObscured(baseUiHost.querySelector('#b'))).toBe(true);

    const hiddenHost = render('<div aria-hidden="true"><span id="c"></span></div>');
    expect(isElementInertOrObscured(hiddenHost.querySelector('#c'))).toBe(true);

    const visibleHost = render('<div><span id="d"></span></div>');
    expect(isElementInertOrObscured(visibleHost.querySelector('#d'))).toBe(false);
    expect(isElementInertOrObscured(null)).toBe(false);
  });

  it('treats a separate modal dialog as obscuring while allowing elements inside it', () => {
    const background = render('<div id="bg"></div>');
    const modal = render('<div role="dialog" aria-modal="true"><div id="inside"></div></div>');

    expect(isElementInertOrObscured(background.querySelector('#bg'))).toBe(true);
    expect(isElementInertOrObscured(null)).toBe(true);
    expect(isElementInertOrObscured(modal.querySelector('#inside'))).toBe(false);
  });
});

describe('scrollRangeIntoView', () => {
  const box = (top: number, height: number) =>
    ({ bottom: top + height, height, top, width: 100 }) as DOMRect;

  const setup = (rangeTop: number) => {
    const container = document.createElement('div');
    Object.defineProperty(container, 'scrollTop', { value: 200, writable: true });
    container.getBoundingClientRect = () => box(0, 600);
    container.scrollTo = vi.fn() as typeof container.scrollTo;
    const range = { getBoundingClientRect: () => box(rangeTop, 20) } as unknown as Range;
    return { container, range };
  };

  it('leaves a match that is already well on screen alone', () => {
    const { container, range } = setup(300);
    scrollRangeIntoView(range, container);
    expect(container.scrollTo).not.toHaveBeenCalled();
  });

  it('centers a match below the fold', () => {
    const { container, range } = setup(1000);
    scrollRangeIntoView(range, container);
    // 200 + 1000 - 0 - 300 + 10
    expect(container.scrollTo).toHaveBeenCalledWith({ behavior: 'smooth', top: 910 });
  });

  it('forwards an explicit scroll behavior', () => {
    const { container, range } = setup(1000);
    scrollRangeIntoView(range, container, { behavior: 'instant' });
    expect(container.scrollTo).toHaveBeenCalledWith({ behavior: 'instant', top: 910 });
  });
});

describe('requestReveal', () => {
  it('bubbles the match box up to whatever clamps it', () => {
    const root = render('<div class="clamp"><p>deploy</p></div>');
    const listener = vi.fn();
    root.querySelector('.clamp')!.addEventListener(REVEAL_IN_PAGE_EVENT, listener);
    const [range] = findKeywordRanges(root, 'deploy');
    range.getBoundingClientRect = () => ({ bottom: 420, top: 400 }) as DOMRect;

    requestReveal(range);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0].detail).toEqual({ bottom: 420, top: 400 });
  });
});

describe('findFoldedMatches', () => {
  it('keeps matching a node whose lower-casing changes length', () => {
    // `İ`.toLowerCase() is two code units, which used to drop the whole node.
    const text = 'İstanbul deployment failed';
    const [[start, end]] = findFoldedMatches(text, 'deployment');

    expect(text.slice(start, end)).toBe('deployment');
  });

  it('maps a match on the expanded character back to original offsets', () => {
    const text = 'Gİt İstanbul';
    expect(findFoldedMatches(text, 'i̇stanbul').map(([s, e]) => text.slice(s, e))).toEqual([
      'İstanbul',
    ]);
  });

  it('drops a match that would split one folded character', () => {
    // 'i' alone is only half of the folded `İ` (i + combining dot).
    expect(findFoldedMatches('İ', 'i')).toEqual([]);
  });

  it('matches astral characters by code point', () => {
    const text = 'ship 🚀 now 🚀';
    expect(findFoldedMatches(text, '🚀')).toHaveLength(2);
  });
});
