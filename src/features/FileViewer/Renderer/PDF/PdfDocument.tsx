import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

// oxlint-disable-next-line stylex-migration/no-emotion-styles -- react-pdf text layer spans have no className slot
import { createStaticStyles } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { VList, type VListHandle } from 'virtua';

import PdfPageSkeleton, {
  PDF_PAGE_MAX_WIDTH,
  PdfSheetSkeleton,
} from '@/components/Skeleton/PdfPage';
import { Document, type DocumentProps, Page, pdfjs } from '@/libs/pdfjs';
import { sx } from '@/styles/sx';

import { styles } from './style';

const fallback = createStaticStyles(({ css }) => ({
  container: css`
    /* Only the canvas should paint glyphs, even when text is selected. */
    .textLayer ::selection {
      color: transparent;
    }
  `,
}));

const options = {
  cMapUrl: `https://registry.npmmirror.com/pdfjs-dist/${pdfjs.version}/files/cmaps/`,
  standardFontDataUrl: `https://registry.npmmirror.com/pdfjs-dist/${pdfjs.version}/files/standard_fonts/`,
};

interface PdfDocumentProps {
  file: DocumentProps['file'];
  renderOverlay?: (pageNumber: number, width: number) => ReactNode;
}

const PdfDocument = memo<PdfDocumentProps>(({ file, renderOverlay }) => {
  const container = useRef<HTMLDivElement>(null);
  const list = useRef<VListHandle>(null);
  const anchor = useRef<{ index: number; offset: number } | null>(null);
  const [pages, setPages] = useState<number[]>([]);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let previous = 0;
    let applied = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = Math.min(PDF_PAGE_MAX_WIDTH, Math.floor(entry.contentRect.width) - 32);
      if (next <= 0 || next === previous) return;

      // Paint immediately on open, then wait for a panel drag to settle.
      clearTimeout(timer);
      const resize = () => {
        if (next === applied) return;
        const current = list.current;
        if (current && applied) {
          const index = current.findItemIndex(current.scrollOffset);
          const offset = current.scrollOffset - current.getItemOffset(index);
          anchor.current = { index, offset: Math.round((offset * next) / applied) };
        }
        applied = next;
        setWidth(next);
      };
      if (previous) timer = setTimeout(resize, 150);
      else resize();
      previous = next;
    });
    observer.observe(container.current!);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  // A new list discards stale heights for pages measured at the old width.
  useLayoutEffect(() => {
    if (!anchor.current) return;
    const { index, offset } = anchor.current;
    list.current?.scrollToIndex(index, { offset });
    anchor.current = null;
  }, [width]);

  const onLoadSuccess = useCallback<NonNullable<DocumentProps['onLoadSuccess']>>(({ numPages }) => {
    setPages(Array.from({ length: numPages }, (_, index) => index + 1));
  }, []);

  // Internal links can target a page which has no DOM element yet.
  const onItemClick = useCallback<NonNullable<DocumentProps['onItemClick']>>(({ pageIndex }) => {
    list.current?.scrollToIndex(pageIndex);
  }, []);

  // Reserve space during page loading. VList measures the actual rotated page once mounted.
  const estimatedHeight = Math.round(width * Math.SQRT2);

  return (
    <div {...sx(styles.container, fallback.container)} ref={container}>
      <Document
        className={stylex.props(styles.document).className}
        file={file}
        loading={<PdfPageSkeleton />}
        options={options}
        onItemClick={onItemClick}
        onLoadSuccess={onLoadSuccess}
      >
        {/* The page count arrives an effect after the document: hold the sheet until then. */}
        {width > 0 && pages.length > 0 ? (
          <VList
            bufferSize={estimatedHeight}
            data={pages}
            itemSize={estimatedHeight + 12}
            key={width}
            ref={list}
            style={{ height: '100%' }}
          >
            {(pageNumber) => (
              <div
                className={stylex.props(styles.row).className}
                key={pageNumber}
                style={{ width }}
              >
                <Page
                  className={stylex.props(styles.page).className}
                  loading={<PdfSheetSkeleton blank={pageNumber > 1} />}
                  pageNumber={pageNumber}
                  width={width}
                >
                  {renderOverlay?.(pageNumber, width)}
                </Page>
              </div>
            )}
          </VList>
        ) : (
          <PdfPageSkeleton />
        )}
      </Document>
    </div>
  );
});

export default PdfDocument;
