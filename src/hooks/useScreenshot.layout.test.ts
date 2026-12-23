// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getImageUrl, ImageType } from './useScreenshot';

const { toBlob } = vi.hoisted(() => ({ toBlob: vi.fn() }));
vi.mock('@zumer/snapdom', () => ({ snapdom: { toBlob } }));
vi.mock('@lobechat/business-const', () => ({ BRANDING_NAME: 'LobeHub' }));

describe('image export text wrapping', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    toBlob.mockReset();
    document.body.replaceChildren();
  });

  const exportParagraph = async (html: string, rects: (range: Range) => DOMRect[]) => {
    document.body.innerHTML =
      '<div id="preview"><article class="lobe-markdown">' + html + '</article></div>';
    const preview = document.querySelector('#preview')!;
    // happy-dom has no layout engine.
    for (const element of preview.querySelectorAll<HTMLElement>(
      'p, strong, bdi, bdo, br, span, em, a, code',
    )) {
      element.style.writingMode = 'horizontal-tb';
      if (!element.style.display) element.style.display = element.matches('p') ? 'block' : 'inline';
    }
    const initial = preview.outerHTML;
    const clone = preview.cloneNode(true) as HTMLElement;
    const live = [...preview.querySelectorAll('*')];
    const copies = [...clone.querySelectorAll('*')];
    const nodeMap = new Map(copies.map((node, i) => [node, live[i]]));
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      return rects(this) as unknown as DOMRectList;
    });
    toBlob.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
    await getImageUrl({ imageType: ImageType.PNG });
    const { plugins } = toBlob.mock.calls[0][1];
    plugins[0].beforeRender({ nodeMap });
    expect(preview.outerHTML).toBe(initial);
    return clone.querySelector('p')!;
  };

  it('fits the whole run including its final punctuation to the preview width', async () => {
    const value = 'Export acceptance sample: one short line and one readable paragraph.';
    const copy = await exportParagraph(`<p>${value}</p>`, () => [
      new DOMRect(386.65625, 88, 460.34375, 16),
    ]);
    const text = copy.querySelector('svg text')!;
    expect(text.textContent).toBe(value);
    expect(text.getAttribute('textLength')).toBe('460.34375');
    expect(text.getAttribute('lengthAdjust')).toBe('spacingAndGlyphs');
    expect(copy.querySelector('svg')!.style.width).toBe('460.34375px');
  });

  it('measures inline runs separately and preserves spaces and markup', async () => {
    const copy = await exportParagraph('<p>A <strong>short</strong> line!</p>', (range) => {
      const node = range.commonAncestorContainer;
      const widths: Record<string, number> = { 'A ': 12, 'short': 35, ' line!': 28 };
      return [new DOMRect(0, 0, widths[node.textContent!] ?? 75, 16)];
    });
    expect(copy.textContent).toBe('A short line!');
    expect([...copy.querySelectorAll('text')].map((t) => t.getAttribute('textLength'))).toEqual([
      '12',
      '35',
      '28',
    ]);
    expect(copy.querySelector('strong text')?.textContent).toBe('short');
  });

  it('keeps explicit and blank lines in pre-wrapped text', async () => {
    const value = 'First  line.\n\nLast line!';
    const copy = await exportParagraph(`<p style="white-space:pre-wrap">${value}</p>`, (range) => {
      if (range.commonAncestorContainer instanceof Text)
        return [new DOMRect(0, 0, range.startOffset ? 53 : 62, 16)];
      return [new DOMRect(0, 0, 62, 16), new DOMRect(0, 40, 53, 16)];
    });
    expect(copy.textContent).toBe(value);
    expect([...copy.querySelectorAll('text')].map((node) => node.textContent)).toEqual([
      'First  line.',
      'Last line!',
    ]);
  });

  it('keeps a soft break inside an unspaced sentence without guessing at words', async () => {
    const first = new DOMRect(0, 0, 28, 16);
    const last = new DOMRect(0, 20, 18, 16);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      return this.startOffset < 2 ? first : last;
    });
    const copy = await exportParagraph('<p>가나다!</p>', () => [first, last]);
    expect(
      [...copy.querySelectorAll('text')].map((node) => [
        node.textContent,
        node.getAttribute('textLength'),
      ]),
    ).toEqual([
      ['가나', '28'],
      ['다!', '18'],
    ]);
    expect(copy.querySelectorAll('br')).toHaveLength(1);
    expect(copy.style.whiteSpace).not.toBe('nowrap');
  });

  it('uses the union of bidi fragments that share a line', async () => {
    const copy = await exportParagraph('<p>First שלום!</p>', () => [
      new DOMRect(20, 0, 39, 16),
      new DOMRect(58, 0, 36.25, 16),
    ]);
    expect(copy.querySelectorAll('text')).toHaveLength(1);
    expect(copy.querySelector('text')?.getAttribute('textLength')).toBe('74.25');
    expect(copy.querySelector('br')).toBeNull();
  });

  it('fits styled bidi text once, without counting the intervening bold run twice', async () => {
    const p = await exportParagraph(
      '<p>Hi שלום <strong style="font-weight:700">עולם</strong></p>',
      (range) =>
        range.commonAncestorContainer.textContent === 'עולם'
          ? [new DOMRect(24, 0, 38, 16)]
          : [new DOMRect(2, 0, 22, 16), new DOMRect(62, 0, 44.5, 16)],
    );
    const lines = p.querySelectorAll('text');
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toBe('Hi שלום עולם');
    expect(lines[0].getAttribute('textLength')).toBe('104.5');
    const span = lines[0].querySelector('tspan')!;
    expect(span.textContent).toBe('עולם');
    expect(span.style.fontWeight).toBe('700');
    // WebKit can return a blank first raster when a webfont is embedded.
    expect(toBlob.mock.calls[0][1].embedFonts).not.toBe(true);
  });

  it.each(['code', 'a', 'span'])(
    'preserves a boxed %s in mixed text, including the space on each side',
    async (tag) => {
      const css =
        'background-color:rgb(240,240,240);border:1px solid gray;padding:1.4px 5.6px;margin:0 3.5px';
      const p = await exportParagraph(
        '<p>Use <' + tag + ' style="' + css + '">foo</' + tag + '> today. שלום</p>',
        (range) => {
          const node = range.commonAncestorContainer;
          if (node instanceof Text && node.data === 'foo') return [new DOMRect(47, 0, 26, 16)];
          return [new DOMRect(0, 0, 34, 16)];
        },
      );
      const inline = p.querySelector<HTMLElement>(tag + '[style*="padding"]')!;
      expect(inline.style.backgroundColor).toBe('rgb(240, 240, 240)');
      expect(inline.style.borderLeftWidth).toBe('1px');
      expect(inline.style.paddingRight).toBe('5.6px');
      expect(inline.style.marginLeft).toBe('3.5px');
      expect(inline.querySelector('text')?.getAttribute('textLength')).toBe('26');
      expect(p.textContent).toBe('Use foo today. שלום');
    },
  );

  it('keeps the inline link icon and fitted text on the same line', async () => {
    const p = await exportParagraph(
      '<p>שלום <a><span style="display:inline-flex"><svg width="14"></svg></span>docs</a>!</p>',
      () => [new DOMRect(0, 0, 30, 16)],
    );
    expect(p.querySelector('a svg[width="14"]')).not.toBeNull();
    expect(p.querySelector('a text')?.textContent).toBe('docs');
    expect(p.querySelector('br')).toBeNull();
  });

  it('does not repeat the side padding when code crosses a soft wrap', async () => {
    const p = await exportParagraph(
      '<p>שלום <code style="padding-inline: 6px">abcdef</code></p>',
      (range) => {
        const node = range.commonAncestorContainer;
        if (!(node instanceof Text) || node.data !== 'abcdef') return [new DOMRect(0, 0, 34, 16)];
        const first = new DOMRect(40, 0, 21, 16);
        const last = new DOMRect(0, 24, 23, 16);
        if (range.endOffset <= 3) return [first];
        return range.startOffset >= 3 ? [last] : [first, last];
      },
    );
    const parts = p.querySelectorAll('code');
    expect([...parts].map((el) => el.textContent)).toEqual(['abc', 'def']);
    expect(parts[0].style.getPropertyValue('padding-inline-end')).toMatch(/^0(px)?$/);
    expect(parts[1].style.getPropertyValue('padding-inline-start')).toMatch(/^0(px)?$/);
    expect(p.querySelectorAll('br')).toHaveLength(1);
  });

  it('keeps a leading RTL isolate inside an LTR line, including nested emphasis', async () => {
    const p = await exportParagraph(
      '<p><bdi dir="auto" style="direction:rtl;unicode-bidi:isolate">שלום <strong>עולם</strong></bdi> 123!</p>',
      () => [new DOMRect(14, 0, 118, 16)],
    );
    const text = p.querySelector('text')!;
    expect(text.getAttribute('x')).toBe('50%');
    expect(text.style.textAnchor).toBe('middle');
    expect(text.textContent).toBe('שלום עולם 123!');
    expect(text.querySelector('tspan')?.style.direction).toBe('rtl');
    expect(text.querySelector('tspan tspan')?.textContent).toBe('עולם');
  });

  it('retains soft wraps, hard breaks and inline styling on both lines', async () => {
    const first = new DOMRect(0, 0, 62, 16);
    const second = new DOMRect(0, 22, 42, 16);
    const last = new DOMRect(0, 44, 28, 16);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      return this.startOffset < 6 ? first : second;
    });
    const p = await exportParagraph('<p>Hi <strong>مرحبا بالعالم</strong><br>42!</p>', (range) => {
      const node = range.commonAncestorContainer;
      if (!(node instanceof Text)) return [first, second, last];
      if (node.data === 'Hi ') return [new DOMRect(0, 0, 18, 16)];
      return node.data === '42!' ? [last] : [new DOMRect(18, 0, 44, 16), second];
    });
    expect(
      [...p.querySelectorAll('text')].map((t) => [t.textContent, t.getAttribute('textLength')]),
    ).toEqual([
      ['Hi مرحبا ', '62'],
      ['بالعالم', '42'],
      ['42!', '28'],
    ]);
    expect(p.querySelectorAll('tspan')).toHaveLength(2);
    expect(p.querySelectorAll('br')).toHaveLength(2);
  });

  it.each(['ltr', 'auto'])(
    'keeps the last word fitted for a tight dir=%s paragraph',
    async (dir) => {
      const p = await exportParagraph(
        '<p dir="' + dir + '">Please share the final version with the whole team!</p>',
        () => [new DOMRect(0, 0, 312.5, 16)],
      );
      expect(p.querySelector('text')?.getAttribute('textLength')).toBe('312.5');
      expect(p.textContent).toMatch(/team!$/);
      expect(toBlob.mock.calls[0][1].embedFonts).not.toBe(true);
    },
  );

  it('does not drop a non-text attachment from a mixed paragraph', async () => {
    const p = await exportParagraph('<p>Hi שלום <img alt="icon"><strong>עולם</strong></p>', () => [
      new DOMRect(0, 0, 128, 16),
    ]);
    expect(p.querySelector('img')?.alt).toBe('icon');
    expect(p.querySelector('strong')?.textContent).toBe('עולם');
    expect(p.querySelector('text')).toBeNull();
  });

  it('keeps a direction control with zero advance on each side of styled text', async () => {
    const value = '\u2067ABC 123\u2069';
    const p = await exportParagraph('<p>\u2067<strong>ABC 123</strong>\u2069</p>', (range) => {
      const el = range.commonAncestorContainer;
      if (el instanceof Text && el.data.length === 1) return [new DOMRect(0, 0, 0, 18)];
      return [new DOMRect(0, 0, 54, 18)];
    });
    expect(p.querySelector('text')?.textContent).toBe(value);
    expect(p.querySelector('text')?.getAttribute('textLength')).toBe('54');
  });

  it('preserves list markers and fits the two levels independently', async () => {
    document.body.innerHTML =
      '<div id="preview"><ul><li>Hi שלום <strong>עולם</strong><ol><li>Hi مرحبا <strong>بالعالم</strong></li></ol></li></ul></div>';
    const preview = document.querySelector<HTMLElement>('#preview')!;
    const original = [...preview.querySelectorAll<HTMLElement>('*')];
    for (const node of original) {
      node.style.display = node.matches('strong') ? 'inline' : 'block';
      node.style.writingMode = 'horizontal-tb';
    }
    const clone = preview.cloneNode(true) as HTMLElement;
    const nodeMap = new Map([...clone.querySelectorAll('*')].map((el, i) => [el, original[i]]));
    clone
      .querySelector('li')!
      .insertAdjacentHTML('afterbegin', '<span data-snapdom-pseudo="::before">-</span>');
    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
      new DOMRect(0, 0, 90, 17),
    ] as unknown as DOMRectList);
    toBlob.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
    await getImageUrl({ imageType: ImageType.PNG });
    toBlob.mock.calls[0][1].plugins[0].beforeRender({ nodeMap });
    expect(clone.querySelector('li')!.firstElementChild?.textContent).toBe('-');
    expect([...clone.querySelectorAll('text')].map((t) => t.textContent)).toEqual([
      'Hi שלום עולם',
      'Hi مرحبا بالعالم',
    ]);
    expect(preview.querySelector('svg')).toBeNull();
  });
  it('ignores a collapsed space after inline code on the preceding line', async () => {
    const copy = await exportParagraph('<p><code>api()</code> End of the sentence.</p>', (range) =>
      range.commonAncestorContainer instanceof Text
        ? [new DOMRect(278, 0, 0, 16), new DOMRect(0, 20, 131, 16)]
        : [new DOMRect(223, 0, 55, 16), new DOMRect(0, 20, 131, 16)],
    );
    expect(copy.querySelector('text')?.getAttribute('textLength')).toBe('131');
    expect(copy.textContent).toBe('api() End of the sentence.');
    expect(copy.querySelector('br')).toBeNull();
  });

  it('groups same-line fragments even when the next line has overlapping ink', async () => {
    const first = new DOMRect(4, 0, 12, 19);
    const last = new DOMRect(4, 15, 32, 19);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function (this: Range) {
      return this.startOffset < 3 ? first : last;
    });
    const copy = await exportParagraph('<p>가나 다라!</p>', () => [
      first,
      new DOMRect(16, 0, 18, 19),
      last,
    ]);
    expect(
      [...copy.querySelectorAll('text')].map((t) => [t.textContent, t.getAttribute('textLength')]),
    ).toEqual([
      ['가나 ', '30'],
      ['다라!', '32'],
    ]);
    expect(copy.closest('article')?.style.overflow).toBe('visible clip');
  });

  it('starts right-to-left text at the right edge of the measured run', async () => {
    const copy = await exportParagraph('<p style="direction:rtl;">שלום!</p>', () => [
      new DOMRect(0, 0, 42, 16),
    ]);
    expect(copy.querySelector('text')?.getAttribute('x')).toBe('100%');
    expect(copy.textContent).toBe('שלום!');
  });

  it('retains column widths when breaking the text into fixed lines', async () => {
    document.body.innerHTML =
      '<table id="preview"><thead><tr><th>Name</th><th>Status</th></tr></thead><tbody><tr><td>First name</td><td></td></tr></tbody></table>';
    const preview = document.querySelector('#preview')!;
    const clone = preview.cloneNode(true) as HTMLElement;
    const cells = [...preview.querySelectorAll<HTMLElement>('th, td')];
    const copies = [...clone.querySelectorAll<HTMLElement>('th, td')];
    // Simulate widths computed from table layout, absent on the clone.
    const widths = ['126.859px', '221.141px', '126.859px', '221.141px'];
    for (const [i, cell] of cells.entries()) cell.style.width = widths[i];
    toBlob.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
    await getImageUrl({ imageType: ImageType.PNG });
    const { plugins } = toBlob.mock.calls[0][1];
    plugins[0].beforeRender({ nodeMap: new Map(copies.map((node, i) => [node, cells[i]])) });
    expect(copies.map((n) => n.style.width)).toEqual(widths);
  });

  it('hides only new table scrollbars on the clone', async () => {
    document.body.innerHTML =
      '<div id="preview"><div class="lobe-editor-table-scroll-wrapper"><table></table></div><table></table></div>';
    const preview = document.querySelector('#preview')!;
    const live = [...preview.querySelectorAll<HTMLElement>('*')];
    const copies = live.map((node) => node.cloneNode(false) as HTMLElement);
    Object.defineProperty(live[2], 'scrollWidth', { value: 400 });
    toBlob.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));

    await getImageUrl({ imageType: ImageType.PNG });
    const { plugins } = toBlob.mock.calls[0][1];
    plugins[0].beforeRender({ nodeMap: new Map(copies.map((node, i) => [node, live[i]])) });

    const scrollbar = (node: HTMLElement) => node.style.getPropertyValue('scrollbar-width');
    expect(copies.map(scrollbar)).toEqual(['none', 'none', '']);
    expect(live.map(scrollbar)).toEqual(['', '', '']);
  });

  it.each([
    { html: '<div>Plain label</div>', lines: [0], wrap: 'nowrap' },
    { html: '<p>One <strong>line</strong></p>', lines: [0, 1, 0], wrap: 'nowrap' },
    { html: '<blockquote>Use <code>foo</code></blockquote>', lines: [0, 2, 2], wrap: 'nowrap' },
    { html: '<table><tr><th>A <code>b</code></th></tr></table>', lines: [0, 2, 2], wrap: 'nowrap' },
    { html: '<table><tr><td>A <code>b</code></td></tr></table>', lines: [0, 2, 2], wrap: 'nowrap' },
    { html: '<h2>Using <code>foo</code></h2>', lines: [0, 2, 2], wrap: 'nowrap' },
    { html: '<ul><li><strong>Status</strong>: ok</li></ul>', lines: [0, 0, 1], wrap: 'nowrap' },
    { html: '<p style="white-space:pre-wrap">Two  spaces</p>', lines: [0], wrap: 'pre' },
    { html: '<ol><li><strong>Status</strong>: pending</li></ol>', lines: [0, 0, 20], wrap: '' },
    { html: '<p>A <strong>longer</strong> paragraph</p>', lines: [0, 0, 20], wrap: '' },
    { html: '<p>Line<br>break</p>', lines: [0, 0, 20], wrap: '' },
    { html: '<p>First</p><p>Second</p>', lines: [0], wrap: 'nowrap' },
    { html: '<p>Empty <span></span> run</p>', lines: [0, null, 0], wrap: 'nowrap' },
    { html: '<p>Hidden</p>', lines: [], wrap: '' },
  ])('keeps the preview layout of $html on the clone only', async ({ html, lines, wrap }) => {
    // A message may include context above the Markdown body.
    document.body.innerHTML =
      '<div id="preview"><header>Context</header><div class="lobe-markdown">' +
      html +
      '</div></div>';
    const preview = document.querySelector<HTMLElement>('#preview')!;
    // happy-dom leaves the default display of inline elements empty.
    for (const child of preview.querySelectorAll<HTMLElement>('strong, code, span')) {
      child.style.display = 'inline';
    }
    const original = preview.outerHTML;
    const copy = preview.cloneNode(true) as HTMLElement;
    const source = preview.querySelector('.lobe-markdown :is(div, p, h2, li, blockquote, th, td)')!;
    const clones = [...copy.querySelectorAll<HTMLElement>('*')];
    const live = [...preview.querySelectorAll('*')];
    // SnapDOM maps clones back to live nodes, including each inline child.
    const nodeMap = new Map(clones.map((node, i) => [node, live[i]]));
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      const rows =
        this.commonAncestorContainer === source
          ? lines
          : source.contains(this.commonAncestorContainer)
            ? [0]
            : [0, 20];
      return rows.map(
        (y) => new DOMRect(0, y ?? 0, 60, y === null ? 0 : 16),
      ) as unknown as DOMRectList;
    });
    toBlob.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));

    await getImageUrl({ imageType: ImageType.PNG });
    const { plugins } = toBlob.mock.calls[0][1];
    plugins[0].beforeRender({ nodeMap });

    const markdown = copy.querySelector<HTMLElement>('.lobe-markdown')!;
    const block = clones[live.indexOf(source)];
    const inline = block.firstElementChild as HTMLElement | null;
    expect(block.style.whiteSpace).toBe(wrap);
    if (inline) expect(inline.style.whiteSpace).toBe(wrap);
    expect((block.nextElementSibling as HTMLElement | null)?.style.whiteSpace ?? '').toBe('');
    expect(markdown.style.overflow).toBe(wrap ? 'visible clip' : '');
    expect(preview.outerHTML).toBe(original);
  });
});
