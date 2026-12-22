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

// The SVG can use a slightly wider fallback font inside boxes sized for the
// preview. Keep single-line text together without disabling multiline wrapping.
const keepSingleLines: SnapdomPlugin = {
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
      if (
        source.childElementCount &&
        !source.matches('p, li, blockquote, h1, h2, h3, h4, h5, h6, th, td')
      )
        return;
      if (!source.textContent?.trim() || getComputedStyle(source).display === 'inline') return;

      // Inline markup and bidi runs can have several rectangles on the same line.
      range.selectNodeContents(source);
      const rects = Array.from(range.getClientRects()).filter(({ height }) => height > 0);
      const first = rects[0];
      if (!first) return;
      const middle = (first.top + first.bottom) / 2;
      if (!rects.every(({ top, bottom }) => top < middle && bottom > middle)) return;

      // SnapDOM copies explicit wrap modes onto inline children as well.
      for (const copy of [clone, ...clone.querySelectorAll('*')]) {
        const live = nodeMap.get(copy);
        if (!(copy instanceof HTMLElement && live instanceof HTMLElement)) continue;
        const { whiteSpace } = getComputedStyle(live);
        const preserve = ['pre', 'pre-wrap', 'break-spaces'].includes(whiteSpace);
        copy.style.setProperty('white-space', preserve ? 'pre' : 'nowrap', 'important');
      }

      // Let the last glyph use the bubble's padding without revealing collapsed rows.
      clone
        .closest<HTMLElement>('.lobe-markdown')
        ?.style.setProperty('overflow', 'visible clip', 'important');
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
    plugins: [keepSingleLines],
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
