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

// Inline markup and bidi runs can have several rectangles on the same line. They are on one line if
// each rectangle covers the middle of every other one that is not taller.
const isOneLine = (element: Element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  const rects = Array.from(range.getClientRects())
    .filter(({ height }) => height > 0)
    .sort((a, b) => a.height - b.height);
  let first = Infinity;
  let last = -Infinity;
  const isLine = rects.every(({ top, bottom }) => {
    const covers = top < first && bottom > last;
    first = Math.min(first, (top + bottom) / 2);
    last = Math.max(last, (top + bottom) / 2);
    return covers;
  });
  // Lines of vertical text are next to each other, and the text of a text area cannot be measured.
  return (
    isLine &&
    ![element, ...element.querySelectorAll('*')].some(
      (node) =>
        node.matches('textarea') ||
        /^(?:vertical|sideways)/.test(getComputedStyle(node).writingMode),
    )
  );
};

const isGrid = (node: Element) => getComputedStyle(node).display.endsWith('grid');

const isRow = (node: Element) => {
  const { display, flexDirection } = getComputedStyle(node);
  return display.endsWith('flex') && flexDirection.startsWith('row');
};

const isContents = (node: Node) =>
  node instanceof Element && getComputedStyle(node).display === 'contents';

const isInFlow = (node: Element) => {
  const { display, position } = getComputedStyle(node);
  return display !== 'none' && !['absolute', 'fixed'].includes(position);
};

const layoutItems = (node: Node): Node[] =>
  [...node.childNodes].flatMap((item) => (isContents(item) ? layoutItems(item) : [item]));

// The SVG can use a slightly wider fallback font inside boxes sized for the
// preview. Keep single-line text together without disabling multiline wrapping.
const keepSingleLines = (): SnapdomPlugin => {
  const styles = new Map<Node, Record<string, string>>();
  const addStyle = (node: Node, style: Record<string, string>) =>
    styles.set(node, { ...styles.get(node), ...style });

  return {
    name: 'share-single-lines',
    // SnapDOM waits for local images after it copies the styles, and the preview can change meanwhile.
    beforeClone({ element }) {
      const nodes = [element, ...element.querySelectorAll('*')];
      // SnapDOM can leave cell widths to the table, so a no-wrap cell could take space from another
      // cell that wraps. A row with an image can already have room for another line.
      const wrappingTables = nodes.filter(
        (node) =>
          node.matches('table') &&
          (node.querySelector('img') ||
            [...node.querySelectorAll('th, td')].some((cell) => !isOneLine(cell))),
      );
      // The items of a row or grid that can have several lines. Bare text is an item without an
      // element, so its lines are not known. The shapes of an SVG icon are not lines.
      const tallItems = new Map<Element, Node[]>();
      const getTallItems = (box: Element) => {
        const known = tallItems.get(box);
        if (known) return known;
        const items = (isRow(box) || isGrid(box) ? layoutItems(box) : []).filter((item) =>
          item instanceof Text
            ? item.data.trim()
            : item instanceof HTMLElement && isInFlow(item) && !isOneLine(item),
        );
        tallItems.set(box, items);
        return items;
      };
      const markdowns = new Set<Element>();
      for (const source of nodes) {
        if (!(source instanceof HTMLElement)) continue;
        const { display, minWidth, overflowX } = getComputedStyle(source);
        // A wider fallback can add a scrollbar over the last line of a box that fits in the preview.
        if (overflowX === 'auto' && source.scrollWidth <= source.clientWidth) {
          addStyle(source, { 'overflow-x': 'hidden' });
        }
        const isText = source.matches('p, li, blockquote, h1, h2, h3, h4, h5, h6, th, td')
          ? !['inline', 'contents'].includes(display)
          : !source.childElementCount && ['block', 'flex'].includes(display);
        if (!isText || !source.textContent?.trim()) continue;
        // A one-line quote or list item can also hold such a table.
        const skip = wrappingTables.some(
          (table) => table.contains(source) || source.contains(table),
        );
        if (skip || !isOneLine(source)) continue;

        const inside = [source, ...source.querySelectorAll('*')];
        const around: Element[] = [];
        let node = source;
        while (node !== element && node.parentElement) {
          node = node.parentElement;
          if (!isContents(node)) around.push(node);
        }
        const [parent = source] = around;
        // The text could cover the next column of a grid or the text of several lines next to it, and
        // both can already have room for another line.
        if (
          [parent, ...inside].some(isGrid) ||
          around.some((box) => getTallItems(box).some((item) => !item.contains(source)))
        ) {
          continue;
        }

        // SnapDOM copies explicit wrap modes onto inline children as well.
        for (const node of inside) {
          if (!(node instanceof HTMLElement)) continue;
          // A computed value can have a second word, such as `break-spaces nowrap`.
          const [collapse] = getComputedStyle(node).whiteSpace.split(' ');
          const preserve = ['pre', 'pre-wrap', 'break-spaces'].includes(collapse);
          addStyle(node, { 'white-space': preserve ? 'pre' : 'nowrap' });
        }
        // Let text in a row move the item next to it instead of covering it. A box that hides its
        // overflow keeps its width, for an ellipsis, and a minimum width can align several rows.
        if (
          isRow(parent) &&
          getComputedStyle(parent).flexWrap === 'nowrap' &&
          overflowX === 'visible' &&
          ['auto', '0px'].includes(minWidth) &&
          source.scrollWidth <= source.clientWidth
        ) {
          addStyle(source, { 'min-width': 'max-content' });
        }

        const markdown = source.closest('.lobe-markdown');
        if (markdown) markdowns.add(markdown);
      }
      // Let the last glyph use the bubble's padding, unless the preview already hides content.
      for (const markdown of markdowns) {
        const { borderInlineStartWidth, borderRadius, direction, display, overflow } =
          getComputedStyle(markdown);
        if (overflow !== 'hidden' || markdown.scrollWidth > markdown.clientWidth) continue;
        // A border and round corners hide more than the edges of the box show.
        if (/[1-9]/.test(borderInlineStartWidth + borderRadius)) continue;
        // The scroll width does not include content before the start of the line.
        const range = document.createRange();
        range.selectNodeContents(markdown);
        const box = markdown.getBoundingClientRect();
        const hidesStart = [range, ...markdown.querySelectorAll('*')].some((node) => {
          const { left, right, width } = node.getBoundingClientRect();
          return width > 0 && (direction === 'rtl' ? right > box.right + 1 : left < box.left - 1);
        });
        if (hidesStart) continue;
        addStyle(markdown, { overflow: 'visible clip' });
        // Clip does not contain child margins, which would shift text away from its list markers.
        if (display === 'block') addStyle(markdown, { display: 'flow-root' });
      }
    },
    afterClone({ nodeMap }) {
      nodeMap?.forEach((source, clone) => {
        if (!(clone instanceof HTMLElement)) return;
        for (const [name, value] of Object.entries(styles.get(source) ?? {})) {
          clone.style.setProperty(name, value, 'important');
        }
      });
    },
  };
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
    plugins: [keepSingleLines()],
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
