import { BRANDING_NAME } from '@lobechat/business-const';
import { type TabsItem } from '@lobehub/ui';
import { snapdom, type SnapdomPlugin } from '@zumer/snapdom';
import dayjs from 'dayjs';
import { useCallback, useState } from 'react';

export enum ImageType {
  JPG = 'jpg',
  PNG = 'png',
  SVG = 'svg',
  WEBP = 'webp',
}

export const imageTypeOptions: TabsItem[] = [
  { key: ImageType.JPG, label: 'JPG' },
  { key: ImageType.PNG, label: 'PNG' },
  { key: ImageType.SVG, label: 'SVG' },
  { key: ImageType.WEBP, label: 'WEBP' },
];

const textBlocks = 'p, li, blockquote, h1, h2, h3, h4, h5, h6, th, td';

const onOneLine = (rects: DOMRect[]) => {
  const first = rects[0];
  if (!first) return false;
  const middle = (first.top + first.bottom) / 2;
  return rects.every(({ top, bottom }) => top < middle && bottom > middle);
};

// The reader can use a different font even after download. Size each text run
// to its preview advance, so a wider font cannot push punctuation past the clip.
const createTextRun = (
  value: string | DocumentFragment,
  width: number,
  style: CSSStyleDeclaration,
  direction?: string,
) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  // Reset SnapDOM's generic svg rules to inherit the surrounding font and
  // color. Keep the inline box inside the line rather than adding leading.
  // CSSOM expands 'all' into hundreds of declarations when serializing SVG.
  svg.setAttribute(
    'style',
    `all: unset; width: ${width}px; height: 1em; vertical-align: middle; overflow: visible;`,
  );

  const text = document.createElementNS(ns, 'text');
  text.setAttribute('y', '50%');
  // A leading isolate can have the opposite direction to the paragraph.
  const shared = typeof value !== 'string';
  if (shared) text.setAttribute('x', '50%');
  else if ((direction ?? style.direction) === 'rtl') text.setAttribute('x', '100%');
  text.setAttribute('textLength', String(width));
  text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  // The measured width includes tracking. Applying it again also breaks RTL in WebKit.
  const align = shared
    ? `text-anchor: middle; direction: ${style.direction}; unicode-bidi: ${style.unicodeBidi};`
    : direction
      ? `direction: ${direction}; unicode-bidi: bidi-override;`
      : '';
  text.setAttribute(
    'style',
    `all: unset; fill: currentColor; letter-spacing: normal; white-space: pre; dominant-baseline: middle; text-decoration: ${style.textDecoration}; ${align}`,
  );
  text.append(value);
  svg.append(text);
  return svg;
};

const textChildren = (element: HTMLElement) =>
  [...element.childNodes].filter((node) => node instanceof Text);

const preserveSpaces = (style: CSSStyleDeclaration) =>
  ['pre', 'pre-wrap', 'break-spaces'].includes(style.whiteSpace);

// Find the first character on the next line using the browser's own layout.
// Korean and other scripts can wrap without spaces.
const nextLineStart = (node: Text, start: number, end: number, middle: number, range: Range) => {
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    range.setStart(node, mid);
    range.setEnd(node, mid + 1);
    if (range.getBoundingClientRect().top < middle) start = mid + 1;
    else end = mid;
  }
  return start;
};

interface LineBox {
  bottom: number;
  direction?: string;
  left: number;
  middle: number;
  right: number;
  top: number;
}

const splitHardLines = (node: Text, style: CSSStyleDeclaration) =>
  preserveSpaces(style) || style.whiteSpace === 'pre-line' ? node.data.split('\n') : [node.data];

const measureLines = (node: Text, start: number, end: number, range: Range) => {
  range.setStart(node, start);
  range.setEnd(node, end);
  // Disconnected rectangles can be on the same visual line.
  const lines: LineBox[] = [];
  for (const rect of range.getClientRects()) {
    if (!rect.width || !rect.height) continue;
    const prev = lines.at(-1);
    if (prev && rect.top < prev.middle && rect.bottom > prev.middle) {
      prev.left = Math.min(prev.left, rect.left);
      prev.right = Math.max(prev.right, rect.right);
    } else {
      lines.push({
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        middle: (rect.top + rect.bottom) / 2,
        right: rect.right,
      });
    }
  }

  return lines.map((line, i) => {
    const stop = i + 1 === lines.length ? end : nextLineStart(node, start, end, line.middle, range);
    const value = node.data.slice(start, stop);
    start = stop;
    return { ...line, value };
  });
};

const fitLine = (
  node: Text,
  start: number,
  end: number,
  range: Range,
  style: CSSStyleDeclaration,
) => {
  const lines = measureLines(node, start, end, range);
  if (!lines.length) return node.data.slice(start, end);
  const fragment = document.createDocumentFragment();
  for (const [j, line] of lines.entries()) {
    if (j) fragment.append(document.createElement('br'));
    fragment.append(
      createTextRun(
        preserveSpaces(style) ? line.value : line.value.replaceAll(/[\t\n\r ]+/g, ' '),
        line.right - line.left,
        style,
      ),
    );
  }
  return fragment;
};

// Independent inline SVGs are neutral objects. Keep styled fragments in one
// text element so the browser orders them together before fitting the line.
const bidiText =
  /[\p{Bidi_Control}\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

const hasBidiInlines = (block: HTMLElement) =>
  block.childElementCount > 0 &&
  (bidiText.test(block.textContent ?? '') ||
    Boolean(block.querySelector('bdo, bdi, [dir="rtl"], [dir="auto"]')) ||
    [block, ...block.querySelectorAll('*')].some((element) => {
      const { direction, unicodeBidi } = getComputedStyle(element);
      return (
        direction === 'rtl' ||
        ['bidi-override', 'isolate-override', 'embed', 'plaintext'].includes(unicodeBidi)
      );
    }));

// The rectangles for an RTL text node may be reported in visual order.
// Locate each boundary in the original string before measuring the run.
const measureBoxRuns = (node: Text, start: number, end: number, range: Range) => {
  const visible = () => [...range.getClientRects()].filter(({ width, height }) => width && height);
  const runs = [];
  range.setStart(node, start);
  range.setEnd(node, end);
  const count = visible().length;
  let offset = start;
  for (let i = 0; i < count; i++) {
    let stop = end;
    if (i + 1 < count) {
      range.setStart(node, start);
      let low = offset;
      while (low < stop) {
        const mid = Math.floor((low + stop) / 2);
        range.setEnd(node, mid + 1);
        if (visible().length > i + 1) stop = mid;
        else low = mid + 1;
      }
    }
    range.setStart(node, offset);
    range.setEnd(node, stop);
    const [rect] = visible();
    if (!rect) return;
    const { top, bottom, left, right } = rect;
    const value = node.data.slice(offset, stop);
    // A collapsed space at a soft break can be on the preceding line.
    const first = offset + Math.max(0, value.search(/[^\s\p{Bidi_Control}]/u));
    range.setStart(node, first);
    range.setEnd(node, first + 1);
    const initial = range.getBoundingClientRect();
    const direction = initial.left - left > right - initial.right ? 'rtl' : 'ltr';
    runs.push({ top, bottom, left, right, middle: (top + bottom) / 2, direction, value });
    offset = stop;
  }
  return runs;
};

// A tspan has no HTML background, border or padding. Only take this path
// when a paragraph needs to keep a styled box from the SnapDOM clone.
const needsInlineBox = (element: Element) => {
  const style = getComputedStyle(element);
  return (
    element.matches('code, a') ||
    style.display === 'inline-block' ||
    (style.backgroundColor &&
      !['transparent', 'rgba(0, 0, 0, 0)'].includes(style.backgroundColor)) ||
    (style.backgroundImage && style.backgroundImage !== 'none') ||
    [
      style.marginLeft,
      style.marginRight,
      style.paddingLeft,
      style.paddingRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].some((size) => Number.parseFloat(size))
  );
};

// A decorated inline can form two disjoint boxes even on the same line,
// e.g. when a following bold Hebrew word sits between its English and Hebrew.
const boxFragment = (element: Element, piece: LineBox) => {
  const rects = [...element.getClientRects()]
    .filter((r) => r.top < piece.middle && piece.middle < r.bottom && r.left <= piece.right)
    .sort((a, b) => a.left - b.left);
  let fragment = 0;
  for (let i = 1; i < rects.length; i++) {
    if (rects[i].left > rects[i - 1].right + 0.5) fragment = i;
  }
  return fragment;
};

// Split inline boxes have edges only at the start and end of the original.
const joinBoxEdges = (before: HTMLElement, after: HTMLElement) => {
  for (const [edge, part] of [
    ['start', after],
    ['end', before],
  ] as const) {
    part.style.setProperty(`padding-inline-${edge}`, '0', 'important');
    part.style.setProperty(`margin-inline-${edge}`, '0', 'important');
    part.style.setProperty(`border-inline-${edge}-width`, '0', 'important');
    for (const side of ['start', 'end'])
      part.style.setProperty(`border-${side}-${edge}-radius`, '0', 'important');
  }
};

interface InlineCopy {
  clone: HTMLElement;
  previous?: HTMLElement;
}

// Flex order preserves the browser's visual positions while the DOM keeps
// its logical reading order. Keep the inline itself inside a flex item so
// that it retains its baseline, padding and margins.
const createBoxLine = (block: HTMLElement, copies: Map<Element, InlineCopy>) => {
  const row = (element: Element) => {
    const wrapper = document.createElement('span');
    const direction = getComputedStyle(element).direction;
    wrapper.setAttribute(
      'style',
      `all: unset; direction: ${direction}; display: inline-flex; align-items: baseline; flex-direction: ${direction === 'rtl' ? 'row-reverse' : 'row'};`,
    );
    return wrapper;
  };
  const root = row(block);
  const parents = new Map<Element, { container: HTMLElement; fragment: number }>();
  const place = (container: HTMLElement, item: Element, left: number) => {
    const wrapper = document.createElement('span');
    // CSS order is an integer. Keep subpixel positions distinct.
    wrapper.setAttribute(
      'style',
      `all: unset; direction: inherit; order: ${Math.round(left * 64)};`,
    );
    wrapper.append(item);
    container.append(wrapper);
  };
  const parentFor = (element: Element, piece: LineBox): HTMLElement => {
    if (element === block) return root;
    const ancestor = parentFor(element.parentElement!, piece);
    const cached = parents.get(element);
    const fragment = boxFragment(element, piece);
    if (cached && cached.fragment === fragment && ancestor.contains(cached.container))
      return cached.container;
    const copy = copies.get(element)!;
    const clone = copy.clone.cloneNode(false) as HTMLElement;
    let container: HTMLElement;
    if (needsInlineBox(element)) {
      container = row(element);
      clone.append(container);
      place(ancestor, clone, piece.left);
      if (copy.previous && getComputedStyle(element).boxDecorationBreak !== 'clone')
        joinBoxEdges(copy.previous, clone);
      copy.previous = clone;
    } else {
      // A plain emphasis can have fragments on both sides of the box.
      container = clone;
      container.style.display = 'contents';
      ancestor.append(container);
    }
    parents.set(element, { container, fragment });
    return container;
  };
  return {
    root,
    append(element: Element, child: Element, piece: LineBox) {
      place(parentFor(element, piece), child, piece.left);
    },
  };
};

const renderBidiLines = (
  block: HTMLElement,
  nodes: ChildNode[],
  group: ChildNode[],
  range: Range,
) => {
  const boxes = nodes.some(
    (node) =>
      node instanceof HTMLElement &&
      (needsInlineBox(node) || [...node.querySelectorAll('*')].some(needsInlineBox)),
  );
  const copies = new Map<Element, InlineCopy>();
  let boxed = boxes ? createBoxLine(block, copies) : undefined;
  const rootStyle = getComputedStyle(block);
  const out = document.createDocumentFragment();
  const content = document.createDocumentFragment();
  let line: LineBox | undefined;
  const spans = new Map<Element, SVGTSpanElement>();
  const finish = () => {
    if (boxed && line) {
      out.append(boxed.root);
      boxed = createBoxLine(block, copies);
    } else if (line) out.append(createTextRun(content, line.right - line.left, rootStyle));
    else out.append(content);
    spans.clear();
    line = undefined;
  };
  // Rebuild only the inline ancestors used on this line. Nested isolates
  // and overrides must keep their own direction and boundaries.
  const parentFor = (element: Element): DocumentFragment | SVGTSpanElement => {
    if (element === block) return content;
    let span = spans.get(element);
    if (!span) {
      span = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
      const style = getComputedStyle(element);
      for (const key of [
        'color',
        'fontWeight',
        'fontFamily',
        'fontStyle',
        'fontSize',
        'textDecoration',
        'direction',
        'unicodeBidi',
      ] as const)
        span.style[key] = style[key];
      if (style.verticalAlign === 'super' || style.verticalAlign === 'sub')
        span.setAttribute('baseline-shift', style.verticalAlign);
      parentFor(element.parentElement!).append(span);
      spans.set(element, span);
    }
    return span;
  };

  const advance = (piece: LineBox) => {
    // Raised and lowered inlines can overlap a line without covering its center.
    if (line && piece.top >= line.middle && piece.middle > line.bottom) {
      finish();
      out.append(document.createElement('br'));
    }
    line ??= { ...piece };
    line.left = Math.min(line.left, piece.left);
    line.right = Math.max(line.right, piece.right);
  };
  const visit = (node: ChildNode, copy: ChildNode): boolean => {
    if (node instanceof HTMLBRElement) {
      finish();
      out.append(document.createElement('br'));
      return true;
    }
    // Leave non-text content and widgets intact in their original context.
    if (node instanceof HTMLElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none') return true;
      // Link icons and empty spacers occupy a measured inline box of their own.
      if (
        boxed &&
        node.matches('span') &&
        !node.textContent?.trim() &&
        (style.display === 'inline-block' || style.display === 'inline-flex') &&
        copy instanceof HTMLElement
      ) {
        const { left, right, top, bottom } = node.getBoundingClientRect();
        const piece = { left, right, top, bottom, middle: (top + bottom) / 2 };
        advance(piece);
        boxed.append(node.parentElement!, copy.cloneNode(true) as HTMLElement, piece);
        return true;
      }
      if (
        !node.matches('a,b,bdi,bdo,code,del,em,i,s,small,span,strong,sub,sup,u') ||
        !['inline', 'inline-block'].includes(style.display) ||
        style.visibility === 'hidden'
      )
        return false;
      if (!(copy instanceof HTMLElement) || copy.childNodes.length !== node.childNodes.length)
        return false;
      if (boxed) copies.set(node, { clone: copy });
      return [...node.childNodes].every((child, i) => visit(child, copy.childNodes[i]));
    }
    if (!(node instanceof Text)) return false;
    const parent = node.parentElement!;
    const style = getComputedStyle(parent);
    const pre = preserveSpaces(style);
    const parts = splitHardLines(node, style);
    let start = 0;
    for (const part of parts) {
      if (start) {
        finish();
        out.append('\n');
      }
      const measure = boxes ? measureBoxRuns : measureLines;
      const pieces = measure(node, start, start + part.length, range);
      if (!pieces || (!pieces.length && /[^\s\p{Bidi_Control}]/u.test(part))) return false;
      // Isolates and directional marks need not have any advance of their own.
      if (!pieces.length) {
        if (boxed) boxed.root.append(part);
        else parentFor(parent).append(part);
      }
      for (const piece of pieces) {
        advance(piece);
        const value = pre ? piece.value : piece.value.replaceAll(/[\t\n\r ]+/g, ' ');
        if (boxed)
          boxed.append(
            parent,
            createTextRun(value, piece.right - piece.left, style, piece.direction),
            piece,
          );
        else parentFor(parent).append(value);
      }

      start += part.length + 1;
    }
    return true;
  };
  if (!nodes.every((node, i) => visit(node, group[i]))) return;
  finish();
  if (out.querySelector('text')) return out;
};

// Work on each paragraph independently. A list item can contain its own
// inline text followed by a nested list, plus a marker inserted by SnapDOM.
const fitBidiParagraphs = (block: HTMLElement, clone: HTMLElement, range: Range) => {
  if (getComputedStyle(block).writingMode !== 'horizontal-tb') return;
  const original = [...block.childNodes];
  const copies = [...clone.childNodes].filter(
    (node) => !(node instanceof Element && node.hasAttribute('data-snapdom-pseudo')),
  );
  if (copies.length !== original.length) return;
  let start = 0;
  let fitted = false;
  for (let i = 0; i <= original.length; i++) {
    const child = original[i];
    if (
      child &&
      !(child instanceof HTMLElement && child.matches('ul, ol, p, blockquote, table, div'))
    )
      continue;
    const group = copies.slice(start, i);
    if (
      group.length &&
      group.every(
        (copy, j) =>
          copy.textContent === original[start + j].textContent &&
          !(copy instanceof Element && copy.querySelector('[data-snapdom-pseudo]')),
      )
    ) {
      const output = renderBidiLines(block, original.slice(start, i), group, range);
      if (output) {
        group[0].before(output);
        for (const copy of group) copy.remove();
        fitted = true;
      }
    }
    start = i + 1;
  }
  return fitted;
};

// SnapDOM maps elements but not text nodes, and can add pseudo-element spans.
const fitTextRuns = (
  source: HTMLElement,
  clone: HTMLElement,
  range: Range,
  style: CSSStyleDeclaration,
) => {
  if (
    style.writingMode !== 'horizontal-tb' ||
    !['inline', 'block', 'list-item', 'table-cell', 'inline-block'].includes(style.display)
  )
    return;
  const originals = textChildren(source);
  if (!originals.length) return;
  const copies = textChildren(clone);
  if (originals.length !== copies.length) return;

  let fitted = false;
  for (const [i, original] of originals.entries()) {
    const copy = copies[i];
    if (copy.data !== original.data || !original.data.trim()) continue;

    // Hard breaks may produce zero-width rectangles, even between two nonempty lines.
    const lines = splitHardLines(original, style);
    const fragment = document.createDocumentFragment();
    let start = 0;
    for (const line of lines) {
      if (start) fragment.append('\n');
      if (line) {
        const run = fitLine(original, start, start + line.length, range, style);
        fitted ||= typeof run !== 'string';
        fragment.append(run);
      }
      start += line.length + 1;
    }
    copy.replaceWith(fragment);
  }
  return fitted;
};

// Leave room for italic ink and hanging spaces, but keep collapsed
// content clipped vertically.
const allowHorizontalOverhang = (clone: HTMLElement) => {
  clone
    .closest<HTMLElement>('.lobe-markdown')
    ?.style.setProperty('overflow', 'visible clip', 'important');
};

const preserveTextLayout: SnapdomPlugin = {
  name: 'share-single-lines',
  beforeRender({ nodeMap }) {
    const range = document.createRange();
    nodeMap?.forEach((source, clone) => {
      if (!(clone instanceof HTMLElement && source instanceof HTMLElement)) return;
      // A wider fallback can add a scrollbar over the last row of a fixed-height table.
      if (source.matches('table, .lobe-editor-table-scroll-wrapper')) {
        if (source.scrollWidth <= source.clientWidth) {
          clone.style.setProperty('scrollbar-width', 'none', 'important');
        }
        return;
      }

      // Fixed line breaks change the intrinsic width of a wrapping cell.
      // Retain its measured column, including cells without any text.
      if (source.matches('th, td')) clone.style.width = getComputedStyle(source).width;

      const block = source.matches(textBlocks);
      if (!block && source.childElementCount) return;
      if (!source.textContent?.trim() || getComputedStyle(source).display === 'inline') return;

      range.selectNodeContents(source);
      const rects = [...range.getClientRects()].filter(({ height }) => height > 0);
      if (!rects.length) return;
      const single = onOneLine(rects);
      if (!block && !single) return;
      const fit = block || source.matches('div.lobe-text');
      if (fit && hasBidiInlines(source)) {
        if (fitBidiParagraphs(source, clone, range)) allowHorizontalOverhang(clone);
        return;
      }
      let allowOverhang = single;
      // SnapDOM copies explicit wrap modes onto inline children as well.
      for (const copy of [clone, ...clone.querySelectorAll('*')]) {
        const live = nodeMap.get(copy);
        if (!(copy instanceof HTMLElement && live instanceof HTMLElement)) continue;
        const style = getComputedStyle(live);
        const inlineText = live === source || style.display === 'inline';
        if (fit && inlineText && fitTextRuns(live, copy, range, style)) allowOverhang = true;
        if (!single) continue;
        copy.style.setProperty(
          'white-space',
          preserveSpaces(style) ? 'pre' : 'nowrap',
          'important',
        );
      }

      if (allowOverhang) allowHorizontalOverhang(clone);
    });
  },
};

export const getImageUrl = async ({
  imageType,
  id = '#preview',
  width,
}: {
  id?: string;
  imageType: ImageType;
  width?: number;
}) => {
  const dom: HTMLDivElement = document.querySelector(id) as HTMLDivElement;
  let copy: HTMLDivElement = dom;

  if (width) {
    copy = dom.cloneNode(true) as HTMLDivElement;
    copy.style.width = `${width}px`;
    document.body.append(copy);
  }

  const baseOptions = {
    placeholders: false,
    plugins: [preserveTextLayout],
    scale: 2,
    width,
  };

  let blob: Blob;

  if (imageType === ImageType.SVG) {
    // For SVG, we need to use the full snapdom API to get the raw SVG string
    const result = await snapdom(width ? copy : dom, baseOptions);
    const svgString = result.toRaw();
    blob = new Blob([svgString], { type: 'image/svg+xml' });
  } else {
    // For raster formats, use toBlob directly with type option
    const blobType = (imageType === ImageType.JPG ? 'jpg' : imageType) as 'png' | 'jpg' | 'webp';
    const blobResult = await snapdom.toBlob(width ? copy : dom, {
      ...baseOptions,
      type: blobType,
    });

    if (!blobResult) {
      throw new Error('Failed to generate blob from snapdom');
    }

    blob = blobResult;
  }

  if (width && copy) copy?.remove();

  if (!blob) {
    throw new Error('Blob is undefined');
  }

  // Convert blob to data URL using FileReader
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('FileReader result is not a string'));
      }
    });
    reader.addEventListener('error', () =>
      reject(reader.error || new Error('Failed to read blob as data URL')),
    );
    reader.readAsDataURL(blob);
  });
};

export const useScreenshot = ({
  imageType,
  title = 'share',
  id = '#preview',
  width,
}: {
  id?: string;
  imageType: ImageType;
  title?: string;
  width?: number;
}) => {
  const [loading, setLoading] = useState(false);

  const handleDownload = useCallback(async () => {
    setLoading(true);
    try {
      const dataUrl = await getImageUrl({ id, imageType, width });
      const link = document.createElement('a');
      link.download = `${BRANDING_NAME}_${title}_${dayjs().format('YYYY-MM-DD')}.${imageType}`;
      link.href = dataUrl;
      link.click();
      setLoading(false);
    } catch (error) {
      console.error('Failed to download image', error);
      setLoading(false);
    }
  }, [imageType, title]);

  return {
    loading,
    onDownload: handleDownload,
    title,
  };
};
