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
const createTextRun = (value: string, width: number, style: CSSStyleDeclaration) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  // Reset SnapDOM's generic svg rules to inherit the surrounding font and
  // color. Keep the inline box inside the line rather than adding leading.
  svg.style.cssText = `all: unset; width: ${width}px; height: 1em; vertical-align: middle; overflow: visible;`;

  const text = document.createElementNS(ns, 'text');
  text.setAttribute('y', '50%');
  if (style.direction === 'rtl') text.setAttribute('x', '100%');
  text.setAttribute('textLength', String(width));
  text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  // The measured width includes tracking. Applying it again also breaks RTL in WebKit.
  text.style.cssText =
    'all: unset; fill: currentColor; letter-spacing: normal; white-space: pre; dominant-baseline: middle;';
  text.style.textDecoration = style.textDecoration;
  text.textContent = value;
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

const fitLine = (
  node: Text,
  start: number,
  end: number,
  range: Range,
  style: CSSStyleDeclaration,
) => {
  range.setStart(node, start);
  range.setEnd(node, end);
  // Bidi text and preserved spaces can produce multiple rectangles on one
  // visual line. Ignore collapsed spaces and keep the full advance of each line.
  const lines: { left: number; middle: number; right: number }[] = [];
  for (const rect of range.getClientRects()) {
    if (!rect.width || !rect.height) continue;
    const prev = lines.at(-1);
    if (prev && rect.top < prev.middle && rect.bottom > prev.middle) {
      prev.left = Math.min(prev.left, rect.left);
      prev.right = Math.max(prev.right, rect.right);
    } else {
      lines.push({ left: rect.left, middle: (rect.top + rect.bottom) / 2, right: rect.right });
    }
  }
  if (!lines.length) return node.data.slice(start, end);

  const fragment = document.createDocumentFragment();
  for (const [j, line] of lines.entries()) {
    const stop = j + 1 === lines.length ? end : nextLineStart(node, start, end, line.middle, range);
    if (j) fragment.append(document.createElement('br'));
    const value = node.data.slice(start, stop);
    fragment.append(
      createTextRun(
        preserveSpaces(style) ? value : value.replaceAll(/[\t\n\r ]+/g, ' '),
        line.right - line.left,
        style,
      ),
    );
    start = stop;
  }
  return fragment;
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
    const lines =
      preserveSpaces(style) || style.whiteSpace === 'pre-line'
        ? original.data.split('\n')
        : [original.data];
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

      // Leave room for italic ink and hanging spaces. Keep deliberately
      // collapsed content clipped vertically.
      if (allowOverhang) {
        clone
          .closest<HTMLElement>('.lobe-markdown')
          ?.style.setProperty('overflow', 'visible clip', 'important');
      }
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
