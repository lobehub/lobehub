// Entry of the PDF export worker thread, bundled by scripts/buildFileParseWorker.mts next to the
// file-parse worker. One thread per export: the markdown and the font arrive in `workerData`, the
// outcome goes back as one message. Laying out a long conversation holds the CPU for seconds,
// which is why it is not on the request thread. Keep the imports to the layout code.
import { parentPort, workerData } from 'node:worker_threads';

import type { MarkdownToPdfInput } from './markdownToPdf';
import { markdownToPdf } from './markdownToPdf';
import type { PdfExportWorkerMessage } from './protocol';

const toErrorMessage = (error: unknown): PdfExportWorkerMessage => ({
  error: {
    message: error instanceof Error ? error.message : String(error),
    name: error instanceof Error ? error.name : 'Error',
  },
  type: 'error',
});

markdownToPdf(workerData as MarkdownToPdfInput).then(
  (pdf) => {
    const value = new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength);
    parentPort!.postMessage({ type: 'result', value } satisfies PdfExportWorkerMessage);
  },
  (error: unknown) => parentPort!.postMessage(toErrorMessage(error)),
);
