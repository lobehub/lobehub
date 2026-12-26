import isEqual from 'fast-deep-equal';
import { useCallback, useRef, useState } from 'react';

import { exportService } from '@/services/export';

export interface PdfGenerationParams {
  content: string;
  sessionId: string;
  title: string;
  topicId?: string;
}

interface PdfGenerationState {
  /** Drops the queued request and the result of a render in flight. */
  cancelPdf: () => void;
  /** Saves the PDF of `params`, and renders it first unless it is the current one. */
  downloadPdf: (params: PdfGenerationParams) => Promise<void>;
  error: string | null;
  generatePdf: (params: PdfGenerationParams) => Promise<void>;
  pdfData: string | null;
  settledFor?: PdfGenerationParams;
}

export const usePdfGeneration = (): PdfGenerationState => {
  const [pdfData, setPdfData] = useState<string | null>(null);
  const [filename, setFilename] = useState<string>('chat-export.pdf');
  const [error, setError] = useState<string | null>(null);
  const [settledFor, setSettledFor] = useState<PdfGenerationParams>();

  const runningRef = useRef(false);
  // Options can change while a render is in flight; only the newest request
  // matters, so it stays here until its own render has ended.
  const pendingRef = useRef<PdfGenerationParams | null>(null);

  const cancelPdf = useCallback(() => {
    pendingRef.current = null;
  }, []);

  const generatePdf = useCallback(async (params: PdfGenerationParams) => {
    pendingRef.current = params;
    if (runningRef.current) return;

    runningRef.current = true;

    while (pendingRef.current) {
      const next = pendingRef.current;

      try {
        setError(null);
        const result = await exportService.exportPdf(next);
        if (!isEqual(pendingRef.current, next)) continue;

        setPdfData(result.pdf);
        setFilename(result.filename);
      } catch (error) {
        if (!isEqual(pendingRef.current, next)) continue;

        setPdfData(null);
        console.error('Failed to generate PDF:', error);
        setError(error instanceof Error ? error.message : 'Failed to generate PDF');
      }

      pendingRef.current = null;
      setSettledFor(next);
    }

    runningRef.current = false;
  }, []);

  const downloadPdf = async (params: PdfGenerationParams) => {
    try {
      const isCurrent = !!pdfData && isEqual(settledFor, params);
      const file = isCurrent ? { filename, pdf: pdfData } : await exportService.exportPdf(params);

      const byteCharacters = atob(file.pdf);
      const byteNumbers = Array.from({ length: byteCharacters.length }, (_, i) =>
        byteCharacters.charCodeAt(i),
      );
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/pdf' });

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.filename;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Failed to download PDF:', error);
      throw error;
    }
  };

  return {
    cancelPdf,
    downloadPdf,
    error,
    generatePdf,
    pdfData,
    settledFor,
  };
};
