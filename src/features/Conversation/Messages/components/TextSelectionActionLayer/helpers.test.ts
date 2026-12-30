import { describe, expect, it } from 'vitest';

import { getRangeFirstLineRect, getSelectionToolbarPosition, getSurroundingText } from './helpers';

describe('TextSelectionActionLayer helpers', () => {
  it('keeps toolbar position inside viewport margins', () => {
    const rect = DOMRect.fromRect({ height: 18, width: 30, x: -20, y: 4 });

    expect(getSelectionToolbarPosition(rect, 320)).toEqual({
      left: 12,
      top: 12,
    });
  });

  it('uses the first visual line of a multi-line selection for toolbar anchoring', () => {
    const firstLineStart = DOMRect.fromRect({ height: 18, width: 40, x: 120, y: 20 });
    const secondLine = DOMRect.fromRect({ height: 18, width: 280, x: 40, y: 44 });
    const firstLineEnd = DOMRect.fromRect({ height: 17, width: 60, x: 170, y: 21 });
    const range = {
      getBoundingClientRect: () => secondLine,
      getClientRects: () => [firstLineStart, secondLine, firstLineEnd],
    } as unknown as Range;

    expect(getRangeFirstLineRect(range)).toEqual(
      DOMRect.fromRect({ height: 18, width: 110, x: 120, y: 20 }),
    );
  });
});

describe('getSurroundingText', () => {
  const mount = (html: string) => {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.append(root);
    return root;
  };

  const selectText = (node: Node, start: number, end: number) => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return range;
  };

  it('returns the paragraph the selection sits in, not the whole message', () => {
    const root = mount(
      '<p>第一段无关。</p><p>公钥藏在 <strong>witness</strong> script 里，花费时才出现。</p>',
    );
    const text = root.querySelectorAll('p')[1].firstChild!;

    expect(getSurroundingText(selectText(text, 0, 4), root)).toBe(
      '公钥藏在 witness script 里，花费时才出现。',
    );
    root.remove();
  });

  it('keeps a window around the selection inside a long block', () => {
    const before = 'a'.repeat(1000);
    const after = 'b'.repeat(1000);
    const root = mount(`<p>${before}TARGET${after}</p>`);
    const text = root.querySelector('p')!.firstChild!;

    const surrounding = getSurroundingText(selectText(text, 1000, 1006), root, 100);
    expect(surrounding).toHaveLength(100);
    expect(surrounding).toContain('TARGET');
    root.remove();
  });
});
