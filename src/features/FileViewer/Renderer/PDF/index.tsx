'use client';

import { Spin } from '@lobehub/ui';
import { memo } from 'react';

import { toSameOriginFileProxyUrl } from '../../fileProxyUrl';
import HighlightLayer from './HighlightLayer';
import PdfDocument from './PdfDocument';
import { useChunkHighlights } from './useChunkHighlights';

export interface PDFViewerProps {
  fileId: string;
  /**
   * Overlay the file's retrieval chunks on the pages. Turn off for a file the
   * viewer does not own; see {@link useChunkHighlights}.
   * @default true
   */
  showChunkHighlights?: boolean;
  url: string | null;
}

const PDFViewer = memo<PDFViewerProps>(({ url, fileId, showChunkHighlights = true }) => {
  const dataSource = useChunkHighlights(fileId, showChunkHighlights);

  return (
    <PdfDocument
      file={url && toSameOriginFileProxyUrl(url)}
      loading={<Spin size="large" />}
      renderOverlay={(pageNumber, width) => (
        <HighlightLayer dataSource={dataSource} pageNumber={pageNumber} width={width} />
      )}
    />
  );
});

export default PDFViewer;
