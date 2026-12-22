import { type UIChatMessage } from '@lobechat/types';
import { useCallback, useEffect, useMemo } from 'react';

import { flattenExportMessages } from '../flattenExportMessages';
import { useShareData } from '../ShareDataProvider';
import { generateMarkdown } from '../ShareText/template';
import { type FieldType } from '../ShareText/type';
import { useExportToolMessages } from '../useExportMessages';
import { usePdfGeneration } from './usePdfGeneration';

const REGENERATE_DELAY = 500;

export const useSharePdfExport = (fieldValue: FieldType, message?: UIChatMessage) => {
  const { context, dbMessages, displayMessages, systemRole, title } = useShareData();
  const pdf = usePdfGeneration();
  const { generatePdf } = pdf;

  const messages = message ? [message] : displayMessages;
  const rows = flattenExportMessages(messages, dbMessages);
  const {
    isHydrating,
    isIncomplete,
    messages: exportMessages,
    retry,
  } = useExportToolMessages(
    fieldValue.includeTool ? rows : rows.filter((row) => row.role !== 'tool'),
  );
  const content = generateMarkdown({
    ...fieldValue,
    messages: exportMessages,
    systemRole: systemRole ?? '',
    title,
  }).replaceAll('\n\n\n', '\n');

  const isEmpty = messages.length === 0 || !content.trim();
  const blocked = isEmpty || isHydrating || isIncomplete;
  const request = useMemo(
    () => ({ content, sessionId: context.agentId, title, topicId: context.topicId || undefined }),
    [content, context.agentId, context.topicId, title],
  );

  useEffect(() => {
    if (blocked) return;
    const timer = setTimeout(() => void generatePdf(request), REGENERATE_DELAY);
    return () => clearTimeout(timer);
  }, [blocked, generatePdf, request]);

  const regenerate = useCallback(() => {
    if (isIncomplete) {
      void retry();
    } else if (!blocked) {
      void generatePdf(request);
    }
  }, [blocked, generatePdf, isIncomplete, request, retry]);

  // Invalidate on render, before the debounce fires or an older request settles.
  const current = !blocked && pdf.settledFor === request;
  const error = current && !pdf.loading ? pdf.error : null;
  const isDownloadReady = current && !!pdf.pdfData && !pdf.loading && !error;
  const downloadPdf = useCallback(
    () => (isDownloadReady ? pdf.downloadPdf() : Promise.resolve()),
    [isDownloadReady, pdf.downloadPdf],
  );

  // Keep the last preview under the updating overlay only within its own conversation.
  const sameConversation =
    pdf.settledFor?.sessionId === request.sessionId && pdf.settledFor?.topicId === request.topicId;

  return {
    downloadPdf,
    error,
    isDownloadReady,
    isEmpty,
    isIncomplete,
    messageCount: messages.length,
    pdfData: sameConversation && !isEmpty ? pdf.pdfData : null,
    regenerate,
  };
};
