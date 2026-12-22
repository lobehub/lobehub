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
