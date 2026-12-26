/** The one message a PDF export worker sends back before it is terminated. */
export type PdfExportWorkerMessage =
  | { type: 'result'; value: Uint8Array }
  | { error: { message: string; name: string }; type: 'error' };

export class PdfExportError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PdfExportError';
  }
}

/** The export ran past its time limit, or waited that long for a free thread. */
export class PdfExportTimeoutError extends PdfExportError {
  constructor(message: string) {
    super(message);
    this.name = 'PdfExportTimeoutError';
  }
}
