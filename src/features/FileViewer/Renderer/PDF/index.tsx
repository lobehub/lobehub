'use client';

import { Spin } from '@lobehub/ui';
import { type ComponentProps, memo } from 'react';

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

// A disabled tRPC query still reads its provider. Only library previews mount this component.
const HighlightedDocument = ({
  fileId,
  ...props
}: ComponentProps<typeof PdfDocument> & { fileId: string }) => {
  const dataSource = useChunkHighlights(fileId);

  return (
    <PdfDocument
      {...props}
      renderOverlay={(pageNumber, width) => (
        <HighlightLayer dataSource={dataSource} pageNumber={pageNumber} width={width} />
      )}
    />
  );
};

const PDFViewer = memo<PDFViewerProps>(({ url, fileId, showChunkHighlights = true }) => {
  const file = url && toSameOriginFileProxyUrl(url);
  const loading = <Spin size="large" />;

  return showChunkHighlights ? (
    <HighlightedDocument file={file} fileId={fileId} loading={loading} />
  ) : (
    <PdfDocument file={file} loading={loading} />
  );
});

export default PDFViewer;
