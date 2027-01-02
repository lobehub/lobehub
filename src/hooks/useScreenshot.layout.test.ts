// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getImageUrl, ImageType } from './useScreenshot';

const { toBlob } = vi.hoisted(() => ({ toBlob: vi.fn() }));
vi.mock('@zumer/snapdom', () => ({ snapdom: { toBlob } }));
vi.mock('@lobechat/business-const', () => ({ BRANDING_NAME: 'LobeHub' }));

interface Layout {
  display?: string;
  html: string;
  inner?: string;
  /** The top, or the top and height, of each rectangle */
  lines: (number | [number, number])[];
  next?: string;
  overflow?: string;
  wide?: boolean;
  wrap: string;
}

// happy-dom has no layout, so both widths are 0 unless they are set here.
const setWidth = (node: Element, scrollWidth: number) => {
  Object.defineProperties(node, {
    clientWidth: { value: 320 },
    scrollWidth: { value: scrollWidth },
  });
};

const getPlugin = async () => {
  toBlob.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
  await getImageUrl({ imageType: ImageType.PNG });
  return toBlob.mock.calls[0][1].plugins[0];
};

// SnapDOM maps clones back to live nodes, including each inline child.
const mapNodes = (copy: Element, preview: Element) => {
  const live = preview.querySelectorAll('*');
  return new Map([...copy.querySelectorAll('*')].map((node, i) => [node, live[i]]));
};

describe('image export text wrapping', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    toBlob.mockReset();
    document.body.replaceChildren();
  });

  it('adds no horizontal scrollbar to a box that fits in the preview', async () => {
    document.body.innerHTML =
      '<div id="preview">' + '<div style="overflow-x:auto"></div>'.repeat(2) + '<div></div></div>';
    const preview = document.querySelector('#preview')!;
    const live = [...preview.querySelectorAll<HTMLElement>('*')];
    const copy = preview.cloneNode(true) as HTMLElement;
    [320, 321, 320].forEach((width, i) => setWidth(live[i], width));

    const plugin = await getPlugin();
    plugin.beforeClone({ element: preview });
    plugin.afterClone({ nodeMap: mapNodes(copy, preview) });

    const copies = [...copy.querySelectorAll<HTMLElement>('*')];
    expect(copies.map((node) => node.style.overflowX)).toEqual(['hidden', 'auto', '']);
    expect(live.map((node) => node.style.overflowX)).toEqual(['auto', 'auto', '']);
  });

  it.each([
    { left: 68, overflow: 'hidden' },
    { left: 68, overflow: 'hidden', text: true },
    { left: 304, overflow: 'hidden', direction: 'rtl' },
    {
      left: 120,
      overflow: 'hidden',
      style: 'border-inline-start-width:40px;border-inline-start-style:solid',
    },
    { left: 120, overflow: 'hidden', style: 'border-radius:0px 12px' },
    { left: 99, overflow: 'visible clip' },
    { left: 304, overflow: 'visible clip' },
    { left: 68, overflow: 'visible clip', width: 0 },
    { left: 68, overflow: 'visible clip', direction: 'rtl' },
  ])(
    'sets overflow to "$overflow" for content at $left px, direction $direction',
    async ({ left, overflow, direction = 'ltr', style = '', text, width = 28 }) => {
      document.body.innerHTML = `<div id="preview"><div class="lobe-markdown" style="overflow:hidden;direction:${direction};${style}"><p>Name</p></div></div>`;
      const preview = document.querySelector('#preview')!;
      const body = preview.querySelector('.lobe-markdown')!;
      vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 200, 40));
      const copy = preview.cloneNode(true) as HTMLElement;
      const hidden = text ? Range.prototype : preview.querySelector('p')!;
      vi.spyOn(hidden, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 0, width, 16));

      const plugin = await getPlugin();
      plugin.beforeClone({ element: preview });
      plugin.afterClone({ nodeMap: mapNodes(copy, preview) });

      const markdown = copy.querySelector<HTMLElement>('.lobe-markdown')!;
      expect(markdown.style.overflow).toBe(overflow);
      expect(copy.querySelector('p')!.style.whiteSpace).toBe('nowrap');
    },
  );

  it.each([
    { grows: true },
    { grows: true, row: 'flex-direction:row-reverse' },
    { grows: true, label: 'display:flex' },
    { grows: true, label: 'min-width:0px' },
    { grows: true, next: '<b><i>Tag</i></b> <!-- note --> <svg><path></path></svg>' },
    { grows: true, inner: '<ul style="display:contents">$<b><i>Tag</i></b></ul>' },
    { grows: true, next: '<p style="position:absolute">Two lines</p>' },
    { grows: true, next: '<p style="position:fixed">Two lines</p>' },
    { grows: true, next: '<textarea style="display:none"></textarea>' },
    { label: 'min-width:120px' },
    { label: 'overflow-x:hidden;text-overflow:ellipsis' },
    { width: 321 },
    { row: 'flex-wrap:wrap' },
    { row: 'display:block' },
    { row: 'flex-direction:column', next: '<p>Two lines</p>' },
    { inner: '<div>$</div>', next: '<b><i>Tag</i></b>' },
    { inner: '<ul>$<p>Two lines</p></ul>' },
    { inner: '<div>$</div>', row: 'display:grid', next: '<b><i>Tag</i></b>' },
    { wrap: '', next: 'Bare text' },
    { wrap: '', next: '<textarea></textarea>' },
    { wrap: '', next: '<div><textarea></textarea></div>' },
    { wrap: '', next: '<p>Two lines</p>' },
    { wrap: '', next: '<p>Two lines</p>', row: 'flex-wrap:wrap' },
    { wrap: '', next: '<p>Two lines</p>', inner: '<ol><li><div>$</div></li></ol>' },
    { wrap: '', next: '<p>Two lines</p>', inner: '<div>$</div>', row: 'display:grid' },
    { wrap: '', inner: '<ul style="display:contents">$<p>Two lines</p></ul>' },
    { wrap: '', row: 'display:grid' },
    { wrap: '', row: 'display:grid', inner: '<ul style="display:contents">$</ul>' },
    { wrap: '', label: 'display:contents' },
    { wrap: '', label: 'display:inline-block', row: 'display:block' },
  ])(
    'handles the label "$label" in "$inner" of the row "$row" next to "$next"',
    async ({ grows, inner = '$', label, next, row, width = 320, wrap = 'nowrap' }) => {
      // happy-dom leaves these defaults empty.
      const name = `<div id="name" style="min-width:auto;overflow-x:visible;${label ?? ''}">Name</div>`;
      // Layout around the preview is not part of the image.
      document.body.innerHTML = `<div style="display:flex;flex-direction:row"><div id="preview"><div style="display:flex;flex-direction:row;flex-wrap:nowrap;${row ?? ''}">${inner.replace('$', name)}${next ?? ''}</div></div><p>Two lines</p></div>`;
      const preview = document.querySelector('#preview')!;
      const live = preview.querySelector<HTMLElement>('#name')!;
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
        const lines = /^(p|svg|ul)$/i.test(this.startContainer.nodeName) ? [0, 20] : [0];
        return lines.map((y) => new DOMRect(0, y, 60, 16)) as unknown as DOMRectList;
      });
      const clone = preview.cloneNode(true) as Element;
      const copy = clone.querySelector<HTMLElement>('#name')!;
      const original = preview.outerHTML;
      setWidth(live, width);

      const plugin = await getPlugin();
      plugin.beforeClone({ element: preview });
      plugin.afterClone({ nodeMap: mapNodes(clone, preview) });

      expect(copy.style.whiteSpace).toBe(wrap);
      expect(copy.style.minWidth).toBe(grows ? 'max-content' : live.style.minWidth);
      expect(copy.style.getPropertyPriority('min-width')).toBe(grows ? 'important' : '');
      expect(preview.outerHTML).toBe(original);
      expect(copy.innerHTML).toBe(live.innerHTML);
      copy.replaceWith(live.cloneNode(true));
      expect(clone.outerHTML).toBe(original);
    },
  );

  it.each<Layout>([
    { html: '<div>Plain label</div>', lines: [0], wrap: 'nowrap' },
    { html: '<p>One <strong>line</strong></p>', lines: [0, 1, 0], wrap: 'nowrap' },
    { html: '<blockquote>Use <code>foo</code></blockquote>', lines: [0, 2, 2], wrap: 'nowrap' },
    { html: '<table><tr><th>A <code>b</code></th></tr></table>', lines: [0, 2, 2], wrap: 'nowrap' },
    { html: '<table><tr><td>A <code>b</code></td></tr></table>', lines: [0, 2, 2], wrap: 'nowrap' },
    ...[1, 2, 3, 4, 5, 6].map((level) => ({
      html: `<h${level}>Using <code>foo</code></h${level}>`,
      lines: [0, 2, 2],
      wrap: 'nowrap',
    })),
    { html: '<ul><li><strong>Status</strong>: ok</li></ul>', lines: [0, 0, 1], wrap: 'nowrap' },
    { html: '<p style="white-space:pre-wrap">Two  spaces</p>', lines: [0], wrap: 'pre' },
    ...['pre', 'break-spaces', 'break-spaces nowrap'].map((mode) => ({
      html: `<p>Keep <code style="white-space:${mode}">a  b</code></p>`,
      lines: [0, 2],
      wrap: 'nowrap',
      inner: 'pre',
    })),
    {
      html: '<p>Keep <code style="white-space:normal">a b</code></p>',
      lines: [0, 2],
      wrap: 'nowrap',
    },
    { html: '<ol><li><strong>Status</strong>: pending</li></ol>', lines: [0, 0, 20], wrap: '' },
    { html: '<p>A <strong>longer</strong> paragraph</p>', lines: [0, 0, 20], wrap: '' },
    { html: '<p>Line<br>break</p>', lines: [0, 0, 20], wrap: '' },
    {
      html: '<p>Tall<br>low</p>',
      lines: [
        [0, 20],
        [20, 16],
      ],
      wrap: '',
    },
    { html: '<ul><li style="display:grid">One <b>cell</b></li></ul>', lines: [0, 0], wrap: '' },
    { html: '<blockquote><b style="display:grid">Cell</b></blockquote>', lines: [0], wrap: '' },
    { html: '<p>First</p><p>Second</p>', lines: [0], wrap: 'nowrap' },
    { html: '<p>First</p><p>Also one line</p>', lines: [0], wrap: 'nowrap', next: 'nowrap' },
    { html: '<p>Empty <span></span> run</p>', lines: [0, [0, 0], 0], wrap: 'nowrap' },
    { html: '<div>Generic <span>row</span></div>', lines: [0, 0], wrap: '' },
    { html: '<p>Hidden</p>', lines: [], wrap: 'nowrap', display: 'none' },
    { html: '<table><tr><th>Name</th><td></td></tr></table>', lines: [0], wrap: 'nowrap' },
    { html: '<table><tr><th>Name</th><td>Wrapped cell</td></tr></table>', lines: [0], wrap: '' },
    { html: '<table><tr><td><p>Name</p></td><th>Wrapped</th></tr></table>', lines: [0], wrap: '' },
    { html: '<table><tr><td>Name</td><td><img></td></tr></table>', lines: [0], wrap: '' },
    {
      html: '<blockquote><table><tr><td>Name</td><td><img></td></tr></table></blockquote>',
      lines: [0],
      wrap: '',
    },
    {
      html: '<ul><li><table><tr><td>Name</td><td><img></td></tr></table></li></ul>',
      lines: [0],
      wrap: '',
    },
    {
      html: '<blockquote><table><tr><td>Name</td></tr></table></blockquote>',
      lines: [0],
      wrap: 'nowrap',
    },
    { html: '<ul><li>Note <textarea>Long</textarea></li></ul>', lines: [0, 0], wrap: '' },
    { html: '<p style="writing-mode:vertical-rl">Two lines</p>', lines: [0, 0], wrap: '' },
    {
      html: '<blockquote><p style="writing-mode:sideways-lr">Two lines</p></blockquote>',
      lines: [0, 0],
      wrap: '',
    },
    { html: '<p>Near a wide formula</p>', lines: [0], wrap: 'nowrap', wide: true },
    { html: '<p>AAAA <b style="display:contents">BB</b></p>', lines: [0, 20], wrap: '' },
    { html: '<p style="display:inline">Part</p>', lines: [0], wrap: '' },
    { html: '<p style="display:contents">Part</p>', lines: [0], wrap: '' },
    { html: '<p>One line</p><table><tr><td>Wrapped</td></tr></table>', lines: [0], wrap: 'nowrap' },
    { html: '<p>Name</p>', lines: [0], wrap: 'nowrap', overflow: 'hidden auto' },
    // Small text at the bottom of a tall line is on the same line.
    {
      html: '<p>Tall <span>low</span></p>',
      lines: [
        [0, 40],
        [30, 8],
      ],
      wrap: 'nowrap',
    },
    // Each line overlaps the next one, but not the last.
    {
      html: '<p>Three <span>lines</span></p>',
      lines: [
        [0, 8],
        [3, 10],
        [6, 12],
      ],
      wrap: '',
    },
    // The lines overlap each other. The box of the inner element and a small icon are on both.
    {
      html: '<blockquote><span>Two lines</span></blockquote>',
      lines: [
        [0, 50],
        [24, 2],
        [-1, 27],
        [24, 27],
      ],
      wrap: '',
    },
  ])(
    'keeps the layout of $html',
    async ({ html, lines, wrap, inner = wrap, wide, display, overflow = 'hidden', next = '' }) => {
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
      const body = preview.querySelector<HTMLElement>('.lobe-markdown')!;
      body.style.overflow = overflow;
      if (display) body.style.display = display;
      setWidth(body, wide ? 321 : 320);
      const original = preview.outerHTML;
      const copy = preview.cloneNode(true) as HTMLElement;
      const source = preview.querySelector(
        '.lobe-markdown :is(div, p, h1, h2, h3, h4, h5, h6, li, blockquote, th, td)',
      )!;
      const clones = [...copy.querySelectorAll<HTMLElement>('*')];
      const live = [...preview.querySelectorAll('*')];
      let reading = false;
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
        const node = this.commonAncestorContainer;
        const other = node.textContent ? (next ? [0] : [0, 20]) : [];
        const rows = node === source ? lines : source.contains(node) ? [0] : other;
        // Everything wraps before and after the hook, so a measurement at another time fails.
        return (reading ? rows : [0, 20]).map((row) => {
          const [y, height] = Array.isArray(row) ? row : [row, 16];
          return new DOMRect(0, y, 60, height);
        }) as unknown as DOMRectList;
      });

      const plugin = await getPlugin();
      reading = true;
      plugin.beforeClone({ element: preview });
      reading = false;
      plugin.afterClone({ nodeMap: mapNodes(copy, preview) });

      const markdown = copy.querySelector<HTMLElement>('.lobe-markdown')!;
      const block = clones[live.indexOf(source)];
      const inline = [...block.querySelectorAll<HTMLElement>('*')];
      expect(block.style.whiteSpace).toBe(wrap);
      expect(inline.map((node) => node.style.whiteSpace)).toEqual(inline.map(() => inner));
      expect((block.nextElementSibling as HTMLElement | null)?.style.whiteSpace ?? '').toBe(next);
      expect(copy.querySelector('header')!.style.whiteSpace).toBe(next);
      const overhang = wrap && !wide && overflow === 'hidden';
      expect(markdown.style.overflow).toBe(overhang ? 'visible clip' : overflow);
      expect(markdown.style.display).toBe(display ?? (overhang ? 'flow-root' : ''));
      expect([...copy.querySelectorAll('*')].map((node) => node.tagName)).toEqual(
        live.map((node) => node.tagName),
      );
      expect(copy.textContent).toBe(preview.textContent);
      expect(preview.outerHTML).toBe(original);
    },
  );
});
