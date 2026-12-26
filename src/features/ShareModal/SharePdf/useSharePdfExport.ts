import { type UIChatMessage } from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import { useEffect, useMemo } from 'react';

import { messageService } from '@/services/message';
import {
  hydrateProjectedToolMessages,
  isOmittedReasoning,
} from '@/services/message/hydrateProjectedTools';

import { flattenExportMessages } from '../flattenExportMessages';
import { useShareData } from '../ShareDataProvider';
import { generateMarkdown } from '../ShareText/template';
import { type FieldType } from '../ShareText/type';
import { useExportMessages } from '../useExportMessages';
import { type PdfGenerationParams, usePdfGeneration } from './usePdfGeneration';

const REGENERATE_DELAY = 500;

export const useSharePdfExport = (fieldValue: FieldType, message?: UIChatMessage) => {
  const { context, dbMessages, displayMessages, systemRole, title } = useShareData();
  const pdf = usePdfGeneration();
  const { cancelPdf, generatePdf } = pdf;

  const messages = message ? [message] : displayMessages;
  // Same source as the Markdown tab: unfold assistant groups and restore any projected tool body.
  // A local edit keeps the omission mark, but already holds the newest text. The PDF prints no
  // reasoning, so omitted reasoning is not read.
  const included = flattenExportMessages(messages, dbMessages)
    .filter((row) => fieldValue.includeTool || row.role !== 'tool')
    .map((row) => ({
      ...row,
      payloadOmitted: row.content ? undefined : row.payloadOmitted,
      reasoning: isOmittedReasoning(row.reasoning) ? undefined : row.reasoning,
    }));
  const {
    isHydrating,
    isIncomplete,
    messages: exportMessages,
    reloadTools,
  } = useExportMessages(included);

  const serialize = (rows: UIChatMessage[]) =>
    generateMarkdown({
      ...fieldValue,
      messages: rows,
      systemRole: systemRole ?? '',
      title,
    }).replaceAll('\n\n\n', '\n');

  const content = serialize(exportMessages);
  const sessionId = context.agentId;
  const topicId = context.topicId || undefined;
  const request = useMemo<PdfGenerationParams>(
    () => ({ content, sessionId, title, topicId }),
    [content, sessionId, title, topicId],
  );

  const isEmpty = messages.length === 0 || !content.trim();
  const isBlocked = isEmpty || isHydrating || isIncomplete;
  // Compared on render, so an old PDF is invalid before the debounce fires.
  const isSettled = !isBlocked && isEqual(pdf.settledFor, request);
  const isDownloadReady = isSettled && pdf.pdfData !== null;
  const error = isSettled ? pdf.error : null;

  // A queued render, or the result of the one in flight, is of no use for another request.
  useEffect(() => cancelPdf, [cancelPdf, request]);

  useEffect(() => {
    if (isBlocked || isDownloadReady || error !== null) return;

    const timer = setTimeout(() => void generatePdf(request), REGENERATE_DELAY);
    return () => clearTimeout(timer);
  }, [error, generatePdf, isBlocked, isDownloadReady, request]);

  /**
   * Saves the options and messages of this render with the stored text of omitted tool results, or
   * resolves to `false` if that text cannot be read.
   */
  const downloadPdf = async () => {
    // An edit may not have reached this client yet, so read the omitted text once more.
    const { messages: latest, missing } = await hydrateProjectedToolMessages(
      included,
      messageService.getToolResultPayloads,
    );
    if (missing.length > 0) return false;

    const latestContent = latest === included ? content : serialize(latest);
    if (latestContent !== content) reloadTools();
    await pdf.downloadPdf({ ...request, content: latestContent });
    return true;
  };

  return {
    downloadPdf,
    error,
    isDownloadReady,
    isEmpty,
    isIncomplete,
    messageCount: messages.length,
    pdfData: isEmpty ? null : pdf.pdfData,
    regenerate: () => (isIncomplete ? reloadTools() : void generatePdf(request)),
  };
};
