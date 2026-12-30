import { PdfLoader as PdfPageLoader } from '@lobechat/file-loaders/src/loaders/pdf';

import { splitPdf } from '../../splitter';
import { type DocumentChunk } from '../../types';
import { loaderConfig } from '../config';

export const PdfLoader = async (fileBlob: Blob): Promise<DocumentChunk[]> => {
  const pages = await new PdfPageLoader().loadPagesFromBytes(
    new Uint8Array(await fileBlob.arrayBuffer()),
  );

  // Keep physical page boundaries for the chunker's page-number metadata.
  return splitPdf(pages.map((page) => page.pageContent).join('\f'), loaderConfig);
};
