import { type UIChatMessage } from '@lobechat/types';
import { useMemoizedFn } from 'ahooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { messageService } from '@/services/message';
import {
  mergeStoredToolPayloads,
  selectProjectedToolIds,
} from '@/services/message/hydrateProjectedTools';

import { flattenExportMessages } from '../flattenExportMessages';
import { useShareData } from '../ShareDataProvider';
import { generateMarkdown } from '../ShareText/template';
import { type FieldType } from '../ShareText/type';
import { type PdfGenerationParams, usePdfGeneration } from './usePdfGeneration';

const REGENERATE_DELAY = 500;

export const useSharePdfExport = (fieldValue: FieldType, message?: UIChatMessage) => {
  const { context, dbMessages, displayMessages, systemRole, title } = useShareData();
  const pdf = usePdfGeneration();
  const { generatePdf } = pdf;
  const { includeTool, includeUser, withRole, withSystemRole } = fieldValue;
  const messageCount = message ? 1 : displayMessages.length;

  const source = message ?? displayMessages;
  // Streaming elsewhere in the topic must not keep resetting a single reply's debounce.
  const toolIds = useMemo(() => {
    if (!message || !includeTool) return;
    const rows = flattenExportMessages([message]);
    return new Set(rows.filter((row) => row.role === 'tool').map((row) => row.id));
  }, [message, includeTool]);
  const selectTools = useShallow((rows: UIChatMessage[]) =>
    toolIds?.size ? rows.filter((row) => toolIds.has(row.id)) : [],
  );
  const raw = message || !includeTool ? selectTools(dbMessages ?? []) : dbMessages;

  const { format, ids, included, projected, snapshot } = useMemo(() => {
    const folded = new Map<string, UIChatMessage>();
    const rows = flattenExportMessages(
      Array.isArray(source) ? source : [source],
      raw,
      (id, group) => folded.set(id, group),
    );
    const included = includeTool ? rows : rows.filter((row) => row.role !== 'tool');
    const format = (messages: UIChatMessage[]): PdfGenerationParams => ({
      content: generateMarkdown({
        includeTool,
        includeUser,
        messages,
        systemRole: systemRole ?? '',
        title,
        withRole,
        withSystemRole,
      }).replaceAll('\n\n\n', '\n'),
      sessionId: context.agentId,
      title,
      topicId: context.topicId || undefined,
    });
    const ids = selectProjectedToolIds(included);
    const omitted = new Set(ids);
    // A synthesized row is new on every flatten. Its owning group is the actual source.
    const projected = included
      .filter((row) => omitted.has(row.id))
      .map((row) => folded.get(row.id) ?? row);
    return { format, ids, included, projected, snapshot: format(included) };
  }, [
    context.agentId,
    context.topicId,
    raw,
    source,
    includeTool,
    includeUser,
    withRole,
    withSystemRole,
    systemRole,
    title,
  ]);

  // Reasoning and excluded rows may stream without changing the PDF. A projected
  // row can change independently of its visible text, so track those rows too.
  const selectInputs = useShallow((params: PdfGenerationParams) => [
    params.sessionId,
    params.topicId,
    params.title,
    params.content,
    ...projected,
  ]);
  const selection = selectInputs(snapshot);
  const hasMessages = messageCount > 0;
  const pending = useRef<typeof selection | null>(null);
  const [prepared, setPrepared] = useState<{
    request?: PdfGenerationParams;
    selection: typeof selection;
  }>();
  const request = prepared?.selection === selection ? prepared.request : undefined;
  const isIncomplete = prepared?.selection === selection && !request;
  const isEmpty = messageCount === 0 || (!!request && !request.content.trim());

  const prepare = useMemoizedFn(async (preview?: PdfGenerationParams) => {
    if (!hasMessages || pending.current === selection) return;
    let next = snapshot;
    if (ids.length) {
      // A folded tool has only the parent's timestamp. Even a complete ID-keyed cache
      // can belong to an earlier edit, so read the payloads for this export.
      pending.current = selection;
      setPrepared(undefined);
      const payloads = await messageService.getToolResultPayloads(ids).catch(() => undefined);
      if (pending.current !== selection) return;
      pending.current = null;
      const restored = mergeStoredToolPayloads(included, payloads);
      if (restored.missing.length) {
        setPrepared({ selection });
        return;
      }
      next = format(restored.messages);
    }

    // An edit can leave the projected row unchanged while the dialog stays open.
    // Save only the preview the user saw, otherwise render the new text first.
    if (preview && preview.content === next.content) {
      setPrepared({ request: preview, selection });
      return true;
    }
    setPrepared({ request: next, selection });
    if (next.content.trim()) void generatePdf(next);
  });

  useEffect(() => {
    if (!hasMessages) return;
    const timer = setTimeout(() => void prepare(), REGENERATE_DELAY);
    return () => {
      clearTimeout(timer);
      pending.current = null;
    };
  }, [hasMessages, prepare, selection]);

  // Invalidate on render, before the debounce fires or an older request settles.
  const current = !!request && !isEmpty && pdf.settledFor === request;
  const error = current && !pdf.loading ? pdf.error : null;
  const isDownloadReady = current && !!pdf.pdfData && !pdf.loading && !error;
  const downloadPdf = async () => {
    if (!isDownloadReady || !request) return false;
    if (ids.length && !(await prepare(request))) return false;
    await pdf.downloadPdf();
    return true;
  };

  // Keep the last preview under the updating overlay only within its own conversation.
  const sameConversation =
    pdf.settledFor?.sessionId === context.agentId &&
    pdf.settledFor?.topicId === (context.topicId || undefined);

  return {
    downloadPdf,
    error,
    isDownloadReady,
    isEmpty,
    isIncomplete,
    messageCount,
    pdfData: sameConversation && !isEmpty ? pdf.pdfData : null,
    regenerate: () => void prepare(),
  };
};
